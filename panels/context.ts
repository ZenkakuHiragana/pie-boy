/**
 * STAT > DETAIL's CONTEXT panel: the size and the breakdown of one of three things, chosen
 * in its title rule. LOADOUT is the current loadout (prompt and tools, as INV shows them),
 * CONTEXT what the session has recorded, LAST INPUT the last model input observed, with
 * the EFFECTS column that says which parts the input's preparation changed.
 *
 * The gauge is the sum of the parts shown, so each of the three reads on its own; STATUS's
 * CTX keeps its own reading (panels/status.ts).
 *
 * Keys in panel mode: pieBoy.context.previous and pieBoy.context.next (left/h, right/l)
 * choose another of the three; the panel keys and the mouse wheel scroll the breakdown.
 * A click on a name in the title rule chooses it.
 *
 * Which is chosen: when its page is entered, LAST INPUT if an input has been observed,
 * else CONTEXT if the session has something in it, else LOADOUT. It then stays while the
 * page is shown (a new input, selecting or maximizing a panel does not move it), unless
 * the chosen one is gone (a compaction drops the last input), when it is chosen again so.
 */
import { visibleWidth } from "@earendil-works/pi-tui";
import { CONTEXT_PANEL, contextData, loadoutData } from "../features/context.ts";
import { panelKeys, type PieBoyAction } from "../keybindings.ts";
import { framed, type Heading } from "../screen/frame.ts";
import { Lines } from "../screen/lines.ts";
import type { ContextPart } from "../state/context.ts";
import type { TextCounter } from "../state/tokenizers.ts";
import { alignedRow, bar, compactNumber } from "./common.ts";
import { type PanelEnv, registerPanel } from "./registry.ts";

type View = "loadout" | "context" | "last";
const VIEWS: readonly { view: View; name: string }[] = [
  { view: "loadout", name: "LOADOUT" },
  { view: "context", name: "CONTEXT" },
  { view: "last", name: "LAST INPUT" },
];
const PREVIOUS: PieBoyAction = "pieBoy.context.previous";
const NEXT: PieBoyAction = "pieBoy.context.next";

/** What one of the three shows. `parts` is empty while `counting`. */
interface Reading {
  parts: readonly ContextPart[];
  window: number;
  counter: TextCounter;
  counting: boolean;
  /** Only for LAST INPUT: the change of each part the preparation of the input changed. */
  deltas?: ReadonlyMap<string, number>;
  warning?: string;
}

registerPanel(CONTEXT_PANEL, (env) => {
  const detail = new Detail(env);
  const panel = framed(
    env.theme,
    () => detail.name(),
    new Lines(
      (width) => detail.lines(width),
      () => detail.key(),
    ),
    "top",
    () => env.focused(CONTEXT_PANEL),
    new Lines((width) => [detail.footer(width)]),
    detail,
  );
  panel.scroll?.setScrollbar("always");
  detail.scroll = panel.scroll;
  return { ...panel, key: (data: string) => detail.keyPressed(data) };
}, { own: [PREVIOUS, NEXT] });

class Detail implements Heading {
  scroll?: { scrollToStart(): void };
  private selected: View = "loadout";
  /** The page entry the selection was made for (PanelEnv.pageEntries); undefined before the first. */
  private entry?: number;
  /** Where each name of the title rule was last drawn, and what a click there does. */
  private hits: { from: number; to: number; act: () => void }[] = [];

  constructor(private readonly env: PanelEnv) {}

  name(): string {
    this.sync();
    return VIEWS.find(({ view }) => view === this.selected)!.name;
  }

  /** Which of the three have something to show: LOADOUT always. */
  private available(view: View): boolean {
    if (view === "loadout") return true;
    const data = contextData(this.env.state);
    return view === "context" ? data.hasContext : data.last !== undefined || data.observing;
  }

  private initial(): View {
    return this.available("last") ? "last" : this.available("context") ? "context" : "loadout";
  }

  /** Choose afresh on a page just entered, and when the chosen one is gone. */
  private sync(): void {
    const entry = this.env.pageEntries?.() ?? 0;
    if (entry !== this.entry || !this.available(this.selected)) {
      this.entry = entry;
      this.choose(this.initial());
    }
  }

  private choose(view: View): void {
    if (view === this.selected) return;
    this.selected = view;
    this.scroll?.scrollToStart();
  }

  /** The nearest one with something to show, `step` (-1 or 1) on from the chosen one. */
  private neighbour(step: -1 | 1): View | undefined {
    const at = VIEWS.findIndex(({ view }) => view === this.selected);
    for (let index = at + step; index >= 0 && index < VIEWS.length; index += step) {
      if (this.available(VIEWS[index]!.view)) return VIEWS[index]!.view;
    }
    return undefined;
  }

  private move(step: -1 | 1): boolean {
    const next = this.neighbour(step);
    if (!next) return false;
    this.choose(next);
    return true;
  }

  keyPressed(data: string): boolean {
    const keys = panelKeys(this.env);
    const step = keys.matches(data, PREVIOUS) ? -1 : keys.matches(data, NEXT) ? 1 : 0;
    if (!step) return false;
    this.sync();
    this.move(step);
    return true;
  }

  /* ------------------------------------------------------------ title rule */

  /** The three names with the chosen one marked, or only the chosen one when they do not fit. */
  render(width: number): string {
    this.sync();
    const t = this.env.theme();
    const left = this.neighbour(-1) !== undefined;
    const right = this.neighbour(1) !== undefined;
    const arrow = (on: boolean, text: string) => (on ? t.fg("accent", t.bold(text)) : " ");
    const names = VIEWS.map(({ view, name }) => {
      const chosen = view === this.selected;
      const text = chosen ? t.fg("accent", t.bold(name)) : t.fg(this.available(view) ? "muted" : "dim", name);
      return { view, name, chosen, text };
    });
    // The names keep their places: the first has no room for ◂, the last none for ▸.
    const full = names.map(({ name }, index) => (index > 0 ? 2 : 0) + name.length + (index < names.length - 1 ? 2 : 0))
      .reduce((sum, cells) => sum + cells, names.length - 1);
    this.hits = [];
    if (full <= width) {
      let at = 0;
      const pieces = names.map(({ view, name, chosen, text }, index) => {
        const before = index > 0 ? `${arrow(chosen && left, "◂")} ` : "";
        const after = index < names.length - 1 ? ` ${arrow(chosen && right, "▸")}` : "";
        const cells = (index > 0 ? 2 : 0) + name.length + (index < names.length - 1 ? 2 : 0);
        this.hits.push({ from: at, to: at + cells, act: () => this.available(view) && this.choose(view) });
        at += cells + 1;
        return before + text + after;
      });
      return pieces.join(" ");
    }
    const chosen = names.find(({ chosen }) => chosen)!;
    let line = "";
    let at = 0;
    if (left) {
      this.hits.push({ from: 0, to: 2, act: () => this.move(-1) });
      line += `${arrow(true, "◂")} `;
      at = 2;
    }
    line += chosen.text;
    at += chosen.name.length;
    if (right) {
      this.hits.push({ from: at, to: at + 2, act: () => this.move(1) });
      line += ` ${arrow(true, "▸")}`;
    }
    if (visibleWidth(line) <= width) return line;
    this.hits = [];
    return chosen.text;
  }

  click(x: number): boolean {
    const hit = this.hits.find(({ from, to }) => x >= from && x < to);
    if (!hit) return false;
    const before = this.selected;
    hit.act();
    return this.selected !== before;
  }

  /* ------------------------------------------------------------ body */

  private reading(): Reading {
    if (this.selected === "loadout") {
      const loadout = loadoutData(this.env.state);
      return { parts: loadout.contextParts, window: loadout.window, counter: loadout.counter, counting: false };
    }
    const data = contextData(this.env.state);
    if (this.selected === "context") {
      return { parts: data.contextParts, window: data.window, counter: data.counter, counting: data.counting, warning: data.captureWarning };
    }
    const last = data.last;
    if (!last) return { parts: [], window: data.window, counter: data.counter, counting: true, warning: data.captureWarning };
    return { parts: last.contextParts, window: last.window, counter: last.counter, counting: false, deltas: last.deltas, warning: data.captureWarning };
  }

  /** What the body's lines are drawn from: they are drawn again when it changes. */
  key(): unknown[] {
    this.sync();
    const data = contextData(this.env.state);
    return [this.selected, data.version, this.selected === "loadout" ? loadoutData(this.env.state).version : undefined];
  }

  lines(width: number): string[] {
    const t = this.env.theme();
    const { parts, window, counting, deltas, warning } = this.reading();
    const lines: string[] = [];
    // The gauge: the sum of the parts against the model's context window.
    const sum = parts.reduce((total, part) => total + part.tokens, 0);
    const ratio = !counting && window > 0 ? sum / window : undefined;
    const percent = ratio === undefined ? "--" : `${Math.round(ratio * 100)}%`;
    const right = `${counting ? "≈--" : `≈${compactNumber(sum)}`}/${window > 0 ? compactNumber(window) : "?"} ${percent}`;
    const shown = Math.min(1, Math.round((ratio ?? 0) * 100) / 100);
    const gaugeWidth = Math.max(0, Math.min(40, width - visibleWidth(right) - 2));
    const gauge = gaugeWidth ? ` ${bar(t, shown, gaugeWidth, shown > 0.85 ? "error" : shown > 0.6 ? "warning" : "accent")}` : "";
    lines.push(alignedRow(gauge, t.fg("accent", t.bold(right)), width));
    if (warning) lines.push(t.fg("warning", ` ${warning}`));

    // Rows for the parts, and for the parts the input's preparation changed that it left with nothing.
    const rows = [...parts];
    for (const label of deltas?.keys() ?? []) if (!rows.some((part) => part.label === label)) rows.push({ label, tokens: 0 });
    const values = rows.map((part) => ({ part, count: compactNumber(part.tokens), effect: effectText(deltas?.get(part.label)) }));
    const countWidth = Math.max(4, ...values.map((value) => value.count.length));
    const effectWidth = deltas ? Math.max("EFFECTS".length, ...values.map((value) => value.effect.length)) : 0;
    const columns = (count: string, effect: string) => count.padStart(countWidth) + (deltas ? ` ${effect.padStart(effectWidth)}` : "");
    const rightWidth = countWidth + (deltas ? 1 + effectWidth : 0);
    const stacked = width < rightWidth + 15;
    const maximum = rows.reduce((max, part) => Math.max(max, part.tokens), 0);
    const limit = barLimit(maximum);
    const limitText = compactNumber(limit);
    const available = Math.min(20, Math.max(0, width - rightWidth - 15));
    const barWidth = maximum > 0 && available >= visibleWidth(limitText) + 2 ? available : 0;
    const label = (name: string) => ` ${name.padEnd(13)}`;
    const axis = barWidth ? `0${" ".repeat(barWidth - 1 - visibleWidth(limitText))}${limitText}` : "";
    lines.push(alignedRow(t.fg("muted", barWidth ? label("BREAKDOWN") + axis : " BREAKDOWN"), t.fg("dim", columns("≈tok", "EFFECTS")), width));
    if (!rows.length) {
      lines.push(t.fg("dim", counting ? " -- counting --" : " -- no estimated parts --"));
      return lines;
    }
    for (const { part, count, effect } of values) {
      const numbers = t.fg("muted", count.padStart(countWidth)) + (deltas ? ` ${t.fg("accent", effect.padStart(effectWidth))}` : "");
      if (stacked) {
        lines.push(alignedRow(t.fg("text", ` ${part.label}`), "", width), alignedRow("", numbers, width));
      } else {
        const left = t.fg("text", label(part.label)) + (barWidth ? bar(t, part.tokens / limit, barWidth, "muted") : "");
        lines.push(alignedRow(left, numbers, width));
      }
    }
    return lines;
  }

  /* ------------------------------------------------------------ last row */

  /**
   * The keys that choose another of the three on the left, the counting method on the
   * right. A key whose way has nothing to choose is dimmed. What does not fit goes:
   * the words and the rule first, then the method's name.
   */
  footer(width: number): string {
    this.sync();
    const t = this.env.theme();
    const keys = panelKeys(this.env);
    const key = (action: PieBoyAction, on: boolean) => {
      const text = keys.getKeys(action).join("/");
      return text ? { text, shown: t.fg(on ? "text" : "dim", text) } : undefined;
    };
    const hints = [key(PREVIOUS, this.neighbour(-1) !== undefined), key(NEXT, this.neighbour(1) !== undefined)].filter((hint) => hint !== undefined);
    const hintText = hints.map((hint) => hint.shown).join(" ");
    const hintCells = hints.reduce((sum, hint) => sum + hint.text.length, Math.max(0, hints.length - 1));
    const id = this.reading().counter.id;
    const method = id === "chars4" ? "chars/4" : id;
    const tokenizer = `TOKENIZER: ${method}`;
    const rule = (cells: number) => t.fg("borderMuted", "─".repeat(cells));
    const words = hints.length ? ` ${t.fg("muted", "switch view")}` : "";
    const wordsCells = hints.length ? " switch view".length : 0;
    // With the rule: ─ keys switch view ─── TOKENIZER: method
    const head = hints.length ? `${rule(1)} ${hintText}${words} ` : "";
    const headCells = hints.length ? 3 + hintCells + wordsCells : 0;
    const fill = width - headCells - 1 - tokenizer.length;
    if (fill >= 2) return head + rule(fill) + " " + t.fg("dim", tokenizer);
    for (const right of [tokenizer, method]) {
      const cells = (hints.length ? 1 + hintCells + 2 : 0) + right.length;
      if (cells <= width) return alignedRow(hints.length ? ` ${hintText}` : "", t.fg("dim", right), width);
    }
    return alignedRow("", t.fg("dim", method), width);
  }
}

/** `+79k`, `−862` or `±0`; empty for a part the preparation left as it was. */
function effectText(delta: number | undefined): string {
  if (delta === undefined) return "";
  if (Math.round(delta) === 0) return "±0";
  return `${delta > 0 ? "+" : "−"}${compactNumber(Math.abs(delta))}`;
}

/** Derived per reading: keep the axis stable until a 1-2-5 threshold is crossed. */
function barLimit(maximum: number): number {
  if (maximum <= 0) return 1;
  const unit = 10 ** Math.floor(Math.log10(maximum));
  for (const factor of [1, 2, 5, 10]) {
    const limit = factor * unit;
    if (Number.isFinite(limit) && limit >= maximum) return limit;
  }
  return maximum;
}
