/**
 * Pieces the panels share, and the NO SIGNAL panel.
 */
import { backgroundAnsi, colorToRgb, type Component, truncateToWidth, visibleWidth, type ScrollView, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import type { Origin } from "../features/inv.ts";
import { framed, type SizedView } from "../screen/frame.ts";
import { ItemList, type ItemListOptions } from "../screen/item-list.ts";
import { Lines, type ThemeRef } from "../screen/lines.ts";
import { noSignal } from "../screen/nosignal.ts";
import { type ListControl, type PanelEnv, type PanelHandle, registerPanel, type Scroller } from "./registry.ts";

export const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export function spinner(tick: number): string {
  return SPINNER[tick % SPINNER.length] ?? "⠋";
}

/** Time since `startedAt`, as `MM:SS`. */
export function elapsedText(startedAt: number | undefined, now = Date.now()): string {
  const seconds = Math.floor((now - (startedAt ?? now)) / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * A horizontal bar to one eighth of a cell: whole cells `█`, then a cell filled from
 * the left `▏▎▍▌▋▊▉`, then empty cells. The empty part is a background colour, so the
 * part cell's right side, drawn in the background, joins it.
 */
function barParts(ratio: number, width: number): { filled: string; part: string; empty: number } {
  const clamped = Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0;
  const eighths = Math.round(clamped * width * 8);
  const full = Math.floor(eighths / 8);
  const part = eighths % 8 ? "▏▎▍▌▋▊▉"[(eighths % 8) - 1]! : "";
  return { filled: "█".repeat(full), part, empty: width - full - (part ? 1 : 0) };
}

export function bar(theme: ReturnType<ThemeRef>, ratio: number, width: number, color: "accent" | "warning" | "error" | "text" | "muted" = "accent"): string {
  const { filled, part, empty } = barParts(ratio, width);
  const rgb = colorToRgb(theme.colors.borderMuted);
  const track = backgroundAnsi({ kind: "rgb", r: rgb.r, g: rgb.g, b: rgb.b }, theme.getColorMode());
  return `${theme.fg(color, filled)}${track}${theme.fg(color, part)}${" ".repeat(empty)}[49m`;
}

export function compactNumber(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 10_000) return `${Math.round(value / 1000)}k`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return String(Math.round(value));
}

/**
 * How a panel says where its figures came from, the same words everywhere so that a panel
 * using recorded or live fallback content can retain those existing notes.
 * Observed request content is the normal case and needs no internal hook label.
 * `unmeasured` for Pi's build: it is not a record of anything sent, and it may match it.
 */
export function originNote(origin: Origin): string {
  return origin === "observed" ? "" : `  · ${origin === "built" ? "unmeasured" : origin}`;
}

/** Fit a single row, preserving the right-hand cells whenever they fit. */
export function alignedRow(left: string, right: string, width: number): string {
  width = Math.max(0, width);
  left = left.replace(/[\t\r\n\f\v]+/g, " ");
  right = right.replace(/[\t\r\n\f\v]+/g, " ");
  if (!width) return "";
  const rightWidth = visibleWidth(right);
  if (rightWidth >= width) return truncateToWidth(right, width);
  const leftWidth = Math.max(0, width - rightWidth - 1);
  const shown = leftWidth ? truncateToWidth(left, leftWidth) : "";
  return shown + " ".repeat(width - visibleWidth(shown) - rightWidth) + right;
}

/** Local text-counting method, not a claim about the full payload. */
export function textCounterRows(id: string, width: number, theme: ReturnType<ThemeRef>, heading = ""): string[] {
  const method = id === "chars4" ? "chars/4" : id;
  const value = theme.fg("dim", width >= 24 ? `TOKENIZER: ${method}` : method);
  const label = heading ? theme.fg("muted", ` ${heading}`) : "";
  if (heading && visibleWidth(label) + visibleWidth(value) + 1 > width) {
    return [alignedRow(label, "", width), alignedRow("", value, width)];
  }
  return [alignedRow(label, value, width)];
}

/** The key before an item was selected. */
const NONE = Symbol("none");

/**
 * The selected item of a list panel (a logged call, a changed file). The arrow keys
 * or j/k move it one item and scroll to show it; Pi's viewport keys (PageUp/PageDown and
 * the rest, shell/input.ts) scroll and select the item at the top (those to the ends,
 * and any once the list cannot scroll further that way, the first or the last item),
 * so a long expanded item can be read page by page; Enter acts on the item.
 *
 * The selection is an item, not a row: `keys` gives the key of each item of the list
 * as it is now, in its order (items with the same key are one item to the selection:
 * the first of them). When the list changes under it, the selection stays on its item
 * wherever that item goes. Before an item is selected, and while the selected item is
 * not in the list, the list's default item is selected: the first, or what
 * `unselected` gives. It is found as the list is now, so it follows the list (a list
 * still being read, the newest call), and Enter works before an arrow key or j/k.
 *
 * A list whose item is shown in a panel beside it passes `picked`, the key of the
 * item that panel shows (the pick the feature keeps, or a default the panels derive
 * from the list when there is none). The selection
 * is then that item, so the selected row and the shown item are always the same
 * item, and selecting an item acts on it (`onActivate` picks it).
 */
export class Selection implements ListControl {
  /**
   * Where each item was drawn, as rows of the lines the list draws: a ScrollView's
   * content, or the view of an ItemList (negative above it). Recorded by `place`.
   */
  offsets: number[] = [];
  heights: number[] = [];
  /** How the list scrolls (scrollIn, drawnBy). */
  private view?: ListView;
  /** The key of the selected item, without `picked`. */
  private selected: unknown = NONE;

  constructor(
    /** The key of each item, in the list's order. */
    protected readonly keys: () => readonly unknown[],
    private readonly onActivate: (index: number) => void,
    private readonly picked?: () => unknown,
  ) {}

  /** The list is drawn whole as the content of `view`. */
  scrollIn(view: ScrollView | undefined): void {
    this.view = view && {
      get viewportHeight() {
        return view.viewportHeight;
      },
      scrollBy: (lines) => view.scrollBy(lines),
      scrollToStart: () => view.scrollToStart(),
      scrollToEnd: () => view.scrollToEnd(),
      itemAt: (edge) => this.contentItemAt(view, edge),
      reveal: () => this.revealInContent(view),
    };
  }

  /** The list is drawn item by item for its view (screen/item-list.ts). */
  drawnBy(list: ListView): void {
    this.view = list;
  }

  /** The key of the selected item, for cache keys. */
  get selectedKey(): unknown {
    return this.picked ? this.picked() : this.keys()[this.index];
  }

  /** Where the selected item is in the list now; -1 only in an empty list (or without the picked item). */
  get index(): number {
    if (this.picked) return this.keys().indexOf(this.picked());
    const index = this.selected === NONE ? -1 : this.keys().indexOf(this.selected);
    return index >= 0 ? index : this.unselected();
  }

  /** The default item, while no item in the list is selected: the first. */
  protected unselected(): number {
    return this.keys().length ? 0 : -1;
  }

  /** Record where an item was drawn (see `offsets`); call while the list draws. */
  place(index: number, offset: number, height: number): void {
    this.offsets[index] = offset;
    this.heights[index] = height;
  }

  /** Start recording a new rendering of the content. */
  reset(): void {
    this.offsets = [];
    this.heights = [];
  }

  /** The item drawn at a row of what the list draws, or -1 (mouse clicks). */
  itemAtLine(line: number): number {
    for (let index = 0; index < this.offsets.length; index++) {
      const top = this.offsets[index];
      if (top !== undefined && line >= top && line < top + (this.heights[index] ?? 0)) return index;
    }
    return -1;
  }

  /** Select an item (mouse clicks). */
  pick(index: number): void {
    this.select(index);
  }

  /** Rows of the selected item in what the list draws, as [first, end). */
  get span(): [number, number] | undefined {
    const index = this.index;
    const top = this.offsets[index];
    return top === undefined ? undefined : [top, top + (this.heights[index] ?? 0)];
  }

  move(delta: number): void {
    const n = this.keys().length;
    if (!n) return;
    const index = this.index;
    // Without its item in the list (a pick the list does not show), a move starts from what is on screen.
    if (index < 0) this.select(this.view?.itemAt(delta > 0 ? "top" : "bottom") ?? 0);
    else this.select(Math.max(0, Math.min(n - 1, index + delta)));
    this.view?.reveal(this.index);
  }

  scroll(by: (height: number) => number): void {
    if (!this.keys().length) return;
    const view = this.view;
    const lines = by(Math.max(1, view?.viewportHeight ?? 1));
    // At the end already, the view does not move (scrollBy returns the lines it could not
    // scroll): the key goes on to the item at that end.
    if ((view?.scrollBy(lines) ?? lines) === lines) lines > 0 ? this.toEnd() : this.toStart();
    else this.select(view?.itemAt("top") ?? 0);
  }

  toStart(): void {
    if (!this.keys().length) return;
    this.select(0);
    this.view?.scrollToStart();
  }

  toEnd(): void {
    const n = this.keys().length;
    if (!n) return;
    this.select(n - 1);
    this.view?.scrollToEnd();
  }

  activate(): void {
    const index = this.index;
    if (index >= 0 && index < this.keys().length) this.onActivate(index);
  }

  /** Select the item at an index of the list as it is now; with `picked`, pick it. */
  protected select(index: number): void {
    const keys = this.keys();
    if (index < 0 || index >= keys.length) return;
    if (this.picked) this.onActivate(index);
    else this.selected = keys[index];
  }

  /** The item at the top or bottom edge of a ScrollView whose content is the whole list. */
  private contentItemAt(view: ScrollView, edge: "top" | "bottom"): number {
    const top = view.scrollTop;
    const line = edge === "top" ? top : top + Math.max(1, view.viewportHeight) - 1;
    let found = edge === "top" ? this.keys().length - 1 : 0;
    for (let index = 0; index < this.offsets.length; index++) {
      const start = this.offsets[index];
      if (start === undefined) continue;
      if (line < start + (this.heights[index] ?? 0)) return edge === "top" || line >= start ? index : Math.max(0, index - 1);
      found = index;
    }
    return found;
  }

  /** Scroll a ScrollView so the selected item is in view; an item taller than the view shows its top. */
  private revealInContent(view: ScrollView): void {
    const span = this.span;
    if (!span) return;
    const [top, end] = span;
    const height = Math.max(1, view.viewportHeight);
    if (top < view.scrollTop || end - top > height) view.scrollTo(top, { disableFollow: true });
    else if (end > view.scrollTop + height) view.scrollTo(end - height, { disableFollow: true });
  }
}

/** How a selection's list scrolls: what an ItemList offers, or a ScrollView seen the same way. */
interface ListView extends Scroller {
  /** The item at the top or bottom row of the view. */
  itemAt(edge: "top" | "bottom"): number;
  /** Scroll so that the item at `index` is in view. */
  reveal(index: number): void;
}

/**
 * A panel of a list drawn item by item (screen/item-list.ts), in a "sized" frame whose
 * height the list draws for. Keys scroll the list, or move `selection` over its items.
 */
export function itemListPanel(
  env: PanelEnv,
  id: string,
  title: () => string,
  list: Component & ListView & { sized?: SizedView },
  selection?: Selection,
): PanelHandle {
  const panel = framed(env.theme, title, list, "sized", () => env.focused(id));
  list.sized = panel.scroll as SizedView;
  if (!selection) return { ...panel, scroll: list };
  selection.drawnBy(list);
  return { ...panel, list: selection };
}

/**
 * A panel of a list drawn item by item, with a selection over its items: each item drawn
 * is placed for the selection, the selected one gets the cursor, and a click selects an
 * item and acts on it, as Enter does. `at` gives an item's index in the selection;
 * none for an item that is not one of its items (a note). The cursor takes the list's
 * first column.
 */
export function selectionListPanel<T>(
  env: PanelEnv,
  id: string,
  title: () => string,
  selection: Selection,
  options: ItemListOptions<T>,
  at: (index: number) => number | undefined = (index) => index,
): PanelHandle {
  const list = new ItemList<T>({
    ...options,
    begin: (width) => {
      selection.reset();
      options.begin?.(width);
    },
    placed: (index, top, height) => {
      const selected = at(index);
      if (selected !== undefined) selection.place(selected, top, height);
      options.placed?.(index, top, height);
    },
    decorate: (rows) => withCursor(env, selection, id, options.decorate ? options.decorate(rows) : rows),
    click: (index) => {
      const selected = at(index);
      if (selected === undefined) return;
      selection.pick(selected);
      selection.activate();
    },
  });
  return itemListPanel(env, id, title, list, selection);
}

/** Lines of a list panel: a click on an item selects it and acts on it, as Enter does. */
export class ListLines extends Lines {
  constructor(
    private readonly selection: Selection,
    produce: (width: number) => string[],
    key: () => unknown[],
    fitted = false,
  ) {
    super(produce, key, fitted);
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== "click" || event.button !== "left") return undefined;
    const index = this.selection.itemAtLine(event.y);
    if (index < 0) return undefined;
    this.selection.pick(index);
    this.selection.activate();
    return { handled: true };
  }
}

/** Add a one-column gutter to a list panel's lines, marking the selected item while the panel has the keys. */
export function withCursor(env: PanelEnv, selection: Selection, id: string, lines: string[]): string[] {
  const [from, to] = (env.focused(id) && selection.span) || [-1, -1];
  const mark = env.theme().fg("accent", "▌");
  return lines.map((line, index) => (index >= from && index < to ? mark : " ") + line);
}

registerPanel("nosignal", (env) => ({ component: noSignal(env.theme, () => "NO SIGNAL", env.every), title: () => "NO SIGNAL" }));
