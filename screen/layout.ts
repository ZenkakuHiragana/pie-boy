/**
 * Page layouts: the types layout.ts is written in, and the builder that turns a
 * layout into rows and columns whose boundaries the mouse can move.
 */
import {
  type Component,
  HStack,
  type StackEntry,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  VStack,
} from "@earendil-works/pi-tui";
import { followEntry } from "../pi-internals.ts";
import { Lines, type ThemeRef } from "./lines.ts";
import { type Arrangement, cellsOf, type LayoutNode, type LayoutPath, layoutPanels, type PageFocus, type Share, shareFraction, shortestShare } from "./layout-rules.ts";

/** The terminal's size in cells. */
export interface TerminalSize {
  width: number;
  height: number;
}

export interface PageDef {
  label: string;
  layout: Arrangement;
  /**
   * Panel that Pi's viewport keys (PageUp / PageDown and the rest) scroll while the
   * editor has the keys (in panel mode they scroll the selected panel). With a list,
   * the first one in the current layout is used. Defaults to the transcript, then to
   * the first panel that scrolls, then to the first panel.
   */
  primary?: string | string[];
  /** Who has the keys when the user switches to the page (PageFocus). */
  focus?: PageFocus;
  /** The built-in layout (layout.ts) that `layout` is, with the sizes moved on it; none when the config's `pages` give the layout. */
  builtIn?: Arrangement;
}

/** The new `size` of the node at `path` in an arrangement. */
export interface PartSize {
  path: LayoutPath;
  size: Share;
}

/** Told the new sizes of the nodes a moved boundary changes, all at once. */
export type Resized = (sizes: readonly PartSize[]) => void;

/** Where the boundaries the mouse moves on a page are kept (layout-sizes.ts); rejects with why one is not. */
export interface SizeStore {
  resized(tab: string, page: PageDef, sizes: readonly PartSize[]): Promise<void>;
}

/** A tab: its inner tabs (`pages`), each showing one layout. */
export interface TabDef {
  label: string;
  pages: PageDef[];
}

/** Vertical rule between the columns of a row. Taller than any screen; the layout clips it. */
class Divider implements Component {
  constructor(
    private readonly theme: ThemeRef,
    private readonly onMouse: (event: TuiMouseEvent) => TuiMouseEventResult | undefined,
  ) {}
  render(): string[] {
    return new Array<string>(400).fill(this.theme().fg("borderMuted", "│"));
  }
  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    return this.onMouse(event);
  }
  invalidate(): void {}
}

/** Smallest size a drag gives a part, and that the part taking the rest keeps. */
const MIN_PART = 3;

/**
 * Where a moved boundary would go: a vertical line (`row`) at column `x` from row
 * `y`, or a horizontal line (`column`) at row `y` from column `x`, `length` cells
 * long. Terminal cells, zero-based.
 */
export interface Guide {
  axis: "row" | "column";
  x: number;
  y: number;
  length: number;
}

/** What the layout needs from the screen it is shown on. */
export interface ScreenHost {
  size(): TerminalSize;
  /** Show or hide the guide. A new drag also gives the host a way to cancel it. */
  preview(guide: Guide | undefined, cancel?: () => void): void;
}

/**
 * A panel's title rule. In a column, the title of every part but the first is
 * the boundary above it, and dragging it moves that boundary.
 */
export class TitleLine extends Lines {
  /** The boundaries this title is the handle of, one per layout tree it is in. */
  private readonly handles: Array<{ split: Split; onMouse: (event: TuiMouseEvent) => TuiMouseEventResult | undefined }> = [];
  private dragging?: (event: TuiMouseEvent) => TuiMouseEventResult | undefined;
  /** A left click at cell `x` of the title (from its left edge); returns whether it changed what the panel shows. */
  onClick?: (x: number) => boolean;

  addHandle(split: Split, boundary: number): void {
    this.handles.push({ split, onMouse: split.dividerMouse(boundary) });
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type === "press" && event.button === "left") {
      // A panel can sit in several layout trees (a page's wide and narrow layouts);
      // the one on screen is the one Pi laid out last.
      const shown = this.handles.reduce<(typeof this.handles)[number] | undefined>(
        (best, handle) => (!best || handle.split.laidOutAt > best.split.laidOutAt ? handle : best),
        undefined,
      );
      this.dragging = shown?.onMouse;
    }
    const result = this.dragging?.(event);
    if (event.type === "release") this.dragging = undefined;
    if (event.type === "click" && event.button === "left" && this.onClick?.(event.x)) return { handled: true, render: true };
    return result;
  }
}

/** The title rules at the top edge of a component: of a panel, of each part of a row, of a column's first part. */
const topTitles = new WeakMap<Component, TitleLine[]>();

/** Record `title` as the title rule at the top edge of `component` (a framed panel). */
export function setTopTitle(component: Component, title: TitleLine): void {
  topTitles.set(component, [title]);
}

/**
 * The sizes of the parts of one row or column. A part with a share gets that share of
 * the terminal's width (row) or height (column); the parts without one share what the
 * others leave equally, and the last of them takes what rounding leaves. With a share
 * for every part, the last part takes the rest. Pi's stacks hand spare space to several
 * growing entries unevenly, earlier entries first (pi-tui 1.4.0 components/stack.js
 * `distribute`, earendil-works/pi#10138), so only that last part grows, and the
 * others get a basis that follows their size whenever Pi lays the stack out.
 */
class Split {
  private readonly shares: Array<number | undefined>;
  /** When Pi last laid this stack out (performance.now()); the stack on screen has the latest. */
  laidOutAt = 0;

  /** `at`: where the row or column is in its arrangement. */
  constructor(
    private readonly axis: "row" | "column",
    shares: ReadonlyArray<number | undefined>,
    private readonly host: ScreenHost,
    private readonly at: LayoutPath,
    private readonly resized?: Resized,
  ) {
    this.shares = [...shares];
    if (!this.shares.includes(undefined)) this.shares[this.shares.length - 1] = undefined;
  }

  /** Whether a part has no share: it shares what the others leave. */
  rest(part: number): boolean {
    return this.shares[part] === undefined;
  }

  /** Whether a part is the one that grows: the last without a share. */
  grows(part: number): boolean {
    return this.shares.lastIndexOf(undefined) === part;
  }

  /** Cells of a part. */
  size(part: number): number {
    const share = this.shares[part];
    if (share !== undefined) return cellsOf(share, this.dimension());
    const space = this.dimension() - (this.axis === "row" ? this.shares.length - 1 : 0);
    if (this.grows(part)) return this.shares.reduce<number>((left, _, other) => (other === part ? left : left - this.size(other)), space);
    const sized = this.shares.reduce<number>((sum, other, index) => (other === undefined ? sum : sum + this.size(index)), 0);
    return Math.max(MIN_PART, Math.floor((space - sized) / this.shares.filter((other) => other === undefined).length));
  }

  /**
   * Make each part's entry read how it is sized now: the one that grows has no basis
   * and grows, the others have their size. `entries` are the stack's entries: the parts
   * in order, with a divider between two parts of a row. Getters, because Pi reads them
   * on every layout, the terminal may have been resized since the last one, and a drag
   * may have given the part that grew a share.
   */
  follow(entries: ReadonlyArray<object>): void {
    this.shares.forEach((_, part) => {
      const entry = entries[this.axis === "row" ? part * 2 : part];
      if (!entry) return;
      const basis = () => {
        this.laidOutAt = performance.now();
        return this.grows(part) ? 0 : this.size(part);
      };
      followEntry(entry, {
        basis,
        grow: () => (this.grows(part) ? 1 : 0),
        minSize: () => (this.rest(part) ? MIN_PART : 1),
      });
    });
  }

  /**
   * Mouse handling of the boundary after part `boundary` (a row's divider, or the
   * title of a column's next part). Dragging shows where the boundary would go and
   * leaves the layout alone; the release moves it, to a share that gives the part the
   * cells it was dragged to (shortestShare), and tells `resized`. Changing a part's
   * width makes Pi wrap the transcript's messages again, which takes time in
   * proportion to the conversation, so the panels are laid out again once, not on
   * every step.
   *
   * The part that moves is a neighbour of the boundary. The parts without a share on the
   * other side take what it gives or takes, and those on its own side get the share of
   * the cells they have, so that the boundary lands where it is dropped; a part without a
   * share gets one so. Of the neighbours with such a part on the other side, the one with
   * fewer on its own side moves (the one before the boundary when even).
   */
  dividerMouse(boundary: number): (event: TuiMouseEvent) => TuiMouseEventResult | undefined {
    let drag: { part: number; keep: number[]; sign: 1 | -1; from: number; start: number; size: number; guide: Guide } | undefined;
    return (event) => {
      const at = this.axis === "row" ? event.screenX : event.screenY;
      if (event.type === "press" && event.button === "left") {
        const rests = this.shares.flatMap((share, index) => (share === undefined ? [index] : []));
        const choices = [boundary, boundary + 1].flatMap((part) => {
          const others = rests.filter((index) => index !== part);
          const keep = others.filter((index) => (index <= boundary) === (part <= boundary));
          return keep.length < others.length ? [{ part, keep }] : [];
        });
        // A Split always has a part without a share, so one of the neighbours has one on its other side.
        const { part, keep } = choices.reduce((best, choice) => (choice.keep.length < best.keep.length ? choice : best));
        const start = this.size(part);
        const guide: Guide =
          this.axis === "row"
            ? { axis: "row", x: event.screenX, y: event.screenY - event.y, length: event.height }
            : { axis: "column", x: event.screenX - event.x, y: event.screenY, length: event.width };
        drag = { part, keep, sign: part === boundary ? 1 : -1, from: at, start, size: start, guide };
        this.host.preview(guide, () => {
          drag = undefined;
          this.host.preview(undefined);
        });
        return { capture: true };
      }
      if (!drag) return undefined;
      if (event.type === "drag") {
        // Each other part without a share keeps MIN_PART cells besides the parts with one, those that keep theirs, and a row's rules.
        const { part, keep } = drag;
        const fixed = (index: number) => index !== part && (this.shares[index] !== undefined || keep.includes(index));
        const others = this.shares.reduce<number>((sum, _, index) => (fixed(index) ? sum + this.size(index) : sum), 0);
        const rests = this.shares.filter((_, index) => index !== part && !fixed(index)).length;
        const largest = this.dimension() - others - (this.axis === "row" ? this.shares.length - 1 : 0) - MIN_PART * rests;
        if (largest >= MIN_PART) {
          drag.size = Math.max(MIN_PART, Math.min(largest, drag.start + drag.sign * (at - drag.from)));
          const moved = drag.sign * (drag.size - drag.start);
          const { guide } = drag;
          this.host.preview(this.axis === "row" ? { ...guide, x: guide.x + moved } : { ...guide, y: guide.y + moved });
        }
        return { handled: true };
      }
      if (event.type === "release") {
        const dimension = this.dimension();
        // A terminal made smaller during the drag may leave no room for the size.
        if (drag.size !== drag.start && drag.size < dimension) {
          // Those that keep their size are measured before any share changes.
          const sizes = [...drag.keep.map((part) => ({ part, size: shortestShare(this.size(part), dimension) })), { part: drag.part, size: shortestShare(drag.size, dimension) }];
          for (const { part, size } of sizes) this.shares[part] = shareFraction(size);
          this.resized?.(sizes.map(({ part, size }) => ({ path: [...this.at, this.axis, part], size })));
        }
        drag = undefined;
        this.host.preview(undefined);
        return { handled: true, render: true };
      }
      return undefined;
    };
  }

  private dimension(): number {
    const terminal = this.host.size();
    return this.axis === "row" ? terminal.width : terminal.height;
  }
}

/** A row whose sized parts follow a Split. */
class SplitRow extends HStack {
  constructor(children: StackEntry[], split: Split) {
    super(children);
    split.follow(this.entries);
    topTitles.set(
      this,
      children.flatMap((child) => (child.component instanceof Divider ? [] : (topTitles.get(child.component) ?? []))),
    );
  }
}

/** A column whose sized parts follow a Split; the title of each part but the first moves the boundary above it. */
class SplitColumn extends VStack {
  constructor(children: StackEntry[], split: Split) {
    super(children);
    split.follow(this.entries);
    topTitles.set(this, topTitles.get(children[0]!.component) ?? []);
    children.forEach((child, index) => {
      if (index > 0) for (const title of topTitles.get(child.component) ?? []) title.addHandle(split, index - 1);
    });
  }
}

/** The share a `size` asks for, as a fraction; undefined without `size` (config.ts drops one that is not a share). */
function shareOf(node: LayoutNode): number | undefined {
  if (typeof node === "string" || node.size === undefined) return undefined;
  return shareFraction(node.size);
}

/** What a part that cannot be shown shows instead: its LayoutError's text. */
export type Placeholder = (text: string) => Component;

/**
 * Build the component tree for one layout and list its panels in order.
 * `resolve` returns the component of a panel id, and `placeholder` the one of a part
 * that cannot be shown; `at` is where the layout is in its arrangement. Throws when
 * `resolve` does.
 */
function buildLayout(
  node: LayoutNode,
  resolve: (id: string) => Component,
  theme: ThemeRef,
  host: ScreenHost,
  at: LayoutPath,
  resized: Resized | undefined,
  placeholder: Placeholder,
): { component: Component; ids: string[] } {
  const ids = layoutPanels(node);
  const build = (n: LayoutNode, path: LayoutPath): Component => {
    if (typeof n === "string" || "panel" in n) return resolve(typeof n === "string" ? n : n.panel);
    if ("error" in n) return placeholder(n.error);
    if ("row" in n) return split("row", n.row, path);
    if ("column" in n) return split("column", n.column, path);
    throw new Error(`unknown layout node ${JSON.stringify(n)}`);
  };
  const split = (axis: "row" | "column", parts: LayoutNode[], path: LayoutPath): Component => {
    const sizes = new Split(axis, parts.map(shareOf), host, path, resized);
    const entries: StackEntry[] = [];
    parts.forEach((part, index) => {
      if (axis === "row" && index > 0) {
        entries.push({ component: new Divider(theme, sizes.dividerMouse(index - 1)), basis: 1, grow: 0, shrink: 0, minSize: 1 });
      }
      const component = build(part, [...path, axis, index]);
      // Basis, grow and minSize follow the Split (Split.follow).
      entries.push({ component, shrink: 1 });
    });
    return axis === "row" ? new SplitRow(entries, sizes) : new SplitColumn(entries, sizes);
  };
  return { component: build(node, at), ids };
}

export interface BuiltArrangement {
  component: Component;
  /** Panels shown at a terminal width, in layout order. */
  panelsAt(width: number): string[];
}

/**
 * Build a page body. A width-dependent arrangement holds both layouts and lets
 * the stack's `visible` test pick one from the terminal width each frame; the
 * hidden one takes no part in layout, so both may name the same panels. `resized`
 * is told each boundary the mouse moves.
 */
export function buildArrangement(
  arrangement: Arrangement,
  resolve: (id: string) => Component,
  placeholder: Placeholder,
  theme: ThemeRef,
  host: ScreenHost,
  resized?: Resized,
): BuiltArrangement {
  if (typeof arrangement === "object" && "minWidth" in arrangement) {
    const { minWidth } = arrangement;
    const wide = buildLayout(arrangement.wide, resolve, theme, host, ["wide"], resized, placeholder);
    const narrow = buildLayout(arrangement.narrow, resolve, theme, host, ["narrow"], resized, placeholder);
    return {
      component: new VStack([
        { component: wide.component, basis: 0, grow: 1, shrink: 1, minSize: 1, visible: (viewport) => viewport.width >= minWidth },
        { component: narrow.component, basis: 0, grow: 1, shrink: 1, minSize: 1, visible: (viewport) => viewport.width < minWidth },
      ]),
      panelsAt: (width) => (width >= minWidth ? wide.ids : narrow.ids),
    };
  }
  const single = buildLayout(arrangement, resolve, theme, host, [], resized, placeholder);
  return { component: single.component, panelsAt: () => single.ids };
}
