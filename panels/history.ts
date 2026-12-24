/**
 * STAT › DETAIL's HISTORY panel: one column per response on the branch, newest at the
 * right. A column's height is the tokens of the response (its prompt and its output),
 * stacked from the bottom as cache read, cache write, uncached input and output; a
 * mark at the top shows where the branch was compacted.
 *
 * The panel shows the newest responses that fit and follows new ones. The wheel and
 * the panel keys scroll it back through older responses (up: older, down: newer, the
 * ends: the oldest and the newest); while it shows older ones, it stays on them as new
 * ones come, and the title tells which it shows.
 *
 * The scale is taken from the columns shown, each column counting less the nearer it
 * is to the left edge, so that a tall column scrolling out there (the context before a
 * compaction) does not change the scale all at once: it is the tallest column, then the
 * tallest once the leftmost is set aside, and so on for the TRANSITION leftmost
 * columns, averaged (geometrically), plus 15%. The newest column shown always counts in
 * full. The headroom keeps a context that grows response after response from clipping
 * its newest columns. A column above the scale is cut at the top and marked ▲, and the
 * row above the chart gives its real size where the size fits there without touching
 * another one (the larger sizes are placed first).
 *
 * Each cell takes the colour of the part that fills most of it, so a boundary between
 * parts is drawn to the nearest half cell. The chart only reads the responses that
 * fit the width, and is drawn again only when the history, the size, the position or
 * the theme changes.
 */
import type { Component, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { type ResponseUsage, vitals } from "../features/vitals.ts";
import { framed, type SizedView } from "../screen/frame.ts";
import type { ThemeRef } from "../screen/lines.ts";
import { compactNumber } from "./common.ts";
import { type PanelEnv, registerPanel, type Scroller } from "./registry.ts";

/** Parts of a column, bottom to top. */
const PARTS = [
  { key: "cacheRead", label: "cache read", color: "muted" },
  { key: "cacheWrite", label: "cache write", color: "warning" },
  { key: "input", label: "input", color: "accent" },
  { key: "output", label: "output", color: "success" },
] as const;
/** A part's colour, or a mark's: ▲ on a cut column, ▼ after a compaction. */
type Color = (typeof PARTS)[number]["color"] | "error";

/** A cell filled from the bottom by 1 to 7 eighths. */
const EIGHTHS = ["", "▁", "▂", "▃", "▄", "▅", "▆", "▇"];
/** Rows drawn around the chart: the row for the sizes of cut columns above it, the axis and the legend below. */
const EXTRA_ROWS = 3;
/** Columns from the left edge over which a column comes to count in full for the scale. */
const TRANSITION = 8;
/** Room above the tallest column the scale is taken from. */
const HEADROOM = 1.15;
/** Height used before the panel has been laid out once. */
const FALLBACK_HEIGHT = 12;
/**
 * Cells before the columns: the scale's label, then " ┤". Labels are in compactNumber's
 * form, at most five cells ("1000k", "9.9M") below a hundred million tokens.
 */
const GUTTER = 7;

registerPanel("history", (env) => {
  const view = new HistoryView(env);
  const panel = framed(
    env.theme,
    () => {
      const count = vitals(env.state).history.length;
      if (!count) return "HISTORY";
      const [start, end] = view.range(count);
      return end < count ? `HISTORY  ${start + 1}–${end} / ${count} responses` : `HISTORY  ${count} responses`;
    },
    view,
    "sized",
    () => env.focused("history"),
  );
  view.sized = panel.scroll as SizedView;
  view.sized.tui = env.tui;
  return { ...panel, scroll: view };
});

/** The chart, and how it scrolls: by responses, as a list scrolls by lines. */
class HistoryView implements Component, Scroller {
  sized?: SizedView;
  private cache?: { key: unknown[]; lines: string[] };
  /** Columns the chart was last drawn with; none before it is drawn. */
  private columns = Infinity;
  /** One past the newest response shown while older ones are shown; none while it follows the newest. */
  private end?: number;

  constructor(private readonly env: PanelEnv) {}

  /** Responses the panel keys scroll a page by: the columns, as a list's page is the lines it shows. */
  get viewportHeight(): number {
    return Number.isFinite(this.columns) ? this.columns : 0;
  }

  /** The responses shown out of `count`, from `start` to before `end`. */
  range(count: number): [number, number] {
    const end = Math.max(Math.min(this.columns, count), Math.min(this.end ?? count, count));
    return [Math.max(0, end - this.columns), end];
  }

  scrollBy(lines: number): number {
    const count = vitals(this.env.state).history.length;
    const [, from] = this.range(count);
    const to = Math.max(Math.min(this.columns, count), Math.min(count, from + lines));
    this.end = to < count ? to : undefined;
    return lines - (to - from);
  }

  scrollToStart(): void {
    const count = vitals(this.env.state).history.length;
    const end = Math.min(this.columns, count);
    this.end = end < count ? end : undefined;
  }

  scrollToEnd(): void {
    this.end = undefined;
  }

  /** The wheel scrolls through the responses: up to older ones. */
  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== "wheel") return undefined;
    const lines = Math.trunc(event.wheelDelta ?? 0);
    if (lines) this.scrollBy(lines);
    return { handled: true };
  }

  invalidate(): void {
    this.cache = undefined;
  }

  render(width: number): string[] {
    const height = this.sized && this.sized.viewportHeight > 0 ? this.sized.viewportHeight : FALLBACK_HEIGHT;
    if (this.sized) this.sized.drawnFor = this.sized.viewportHeight;
    const v = vitals(this.env.state);
    this.columns = Math.max(1, width - GUTTER);
    const [start, end] = this.range(v.history.length);
    if (end >= v.history.length) this.end = undefined;
    const key = [v.version, width, height, start, end];
    if (this.cache && this.cache.key.every((value, index) => value === key[index])) return this.cache.lines;
    const lines = chartLines(this.env.theme, v.history.slice(start, end), width, height, summary(this.env));
    this.cache = { key, lines };
    return lines;
  }
}

/** `$12.40 · hit 87% · 38 t/s`, from what STATUS shows too. */
function summary(env: PanelEnv): string {
  const v = vitals(env.state);
  const parts = [
    v.cost > 0 ? `$${v.cost.toFixed(2)}` : undefined,
    v.cacheRatio === undefined ? undefined : `hit ${Math.round(v.cacheRatio * 100)}%`,
    v.outputTokensPerSecond === undefined ? undefined : `${Math.round(v.outputTokensPerSecond)} t/s`,
  ];
  return parts.filter((part) => part !== undefined).join(" · ");
}

/** The chart of the responses `shown`, the newest that fit the width or fewer. */
function chartLines(theme: ThemeRef, shown: readonly ResponseUsage[], width: number, height: number, tail: string): string[] {
  const t = theme();
  if (!shown.length) return [t.fg("dim", " -- no responses yet --")];
  const rows = Math.max(2, height - EXTRA_ROWS);
  const columns = Math.max(1, width - GUTTER);
  const totals = shown.map(total);
  const top = scaleFor(totals);
  const label = compactNumber(top);
  const eighthsPerToken = (rows * 8) / top;

  // Cell colours and glyphs, row 0 at the bottom.
  const grid: Array<Array<{ glyph: string; color?: Color }>> = Array.from({ length: rows }, () => []);
  shown.forEach((response, column) => {
    const bounds: number[] = [];
    let sum = 0;
    for (const part of PARTS) {
      sum += response[part.key];
      bounds.push(Math.round(sum * eighthsPerToken));
    }
    const cut = totals[column]! > top;
    const height8 = Math.min(rows * 8, bounds[bounds.length - 1]!);
    for (let row = 0; row < rows; row++) {
      const low = row * 8;
      const filled = Math.max(0, Math.min(8, height8 - low));
      if (cut && row === rows - 1) {
        grid[row]!.push({ glyph: "▲", color: "error" });
      } else if (response.afterCompaction && row === rows - 1) {
        // On short charts the 15% headroom can be less than a cell.
        grid[row]!.push({ glyph: "▼", color: "warning" });
      } else if (filled === 0) {
        grid[row]!.push({ glyph: " " });
      } else {
        grid[row]!.push({ glyph: filled === 8 ? "█" : EIGHTHS[filled]!, color: majorityPart(bounds, low, low + filled) });
      }
    }
  });

  const lines: string[] = [" ".repeat(GUTTER) + t.fg("error", cutSizes(totals, top, columns))];
  for (let row = rows - 1; row >= 0; row--) {
    const axis = row === rows - 1 ? `${label.padStart(GUTTER - 2)} ┤` : `${" ".repeat(GUTTER - 2)} │`;
    lines.push(t.fg("dim", axis) + paintRuns(theme, grid[row]!));
  }
  lines.push(t.fg("dim", `${"0".padStart(GUTTER - 2)} └${"─".repeat(columns)}`));
  const legend = PARTS.map((part) => `${t.fg(part.color, "■")} ${t.fg("muted", part.label)}`).join("  ");
  const gap = width - visibleWidth(legend) - visibleWidth(tail) - 1;
  const footer = gap >= 2 ? ` ${legend}${" ".repeat(gap)}${t.fg("text", tail)}` : ` ${legend}`;
  lines.push(truncateToWidth(footer, width));
  return lines;
}

/** Tokens of a response: its prompt and its output. */
function total(response: ResponseUsage): number {
  return response.cacheRead + response.cacheWrite + response.input + response.output;
}

/**
 * The scale: the geometric mean of the tallest column from each of the TRANSITION + 1
 * leftmost columns on (the newest always among them), plus HEADROOM. Fewer columns
 * than that count the newest for the ones missing.
 */
function scaleFor(totals: readonly number[]): number {
  // The tallest from each column to the right edge, from the right.
  const tallest: number[] = [];
  let max = 1;
  for (let index = totals.length - 1; index >= 0; index--) tallest[index] = max = Math.max(max, totals[index]!);
  let sum = 0;
  for (let skip = 0; skip <= TRANSITION; skip++) sum += Math.log(tallest[Math.min(skip, totals.length - 1)]!);
  return Math.exp(sum / (TRANSITION + 1)) * HEADROOM;
}

/**
 * The row above the chart: the real size of each cut column, starting over it (or
 * ending over it near the right edge). Larger sizes are placed first; a size that would
 * touch one already placed is left out, and its column keeps only the ▲.
 */
function cutSizes(totals: readonly number[], top: number, columns: number): string {
  const row = Array.from({ length: columns }, () => " ");
  const taken = Array.from({ length: columns }, () => false);
  const cut = totals.map((value, column) => ({ value, column })).filter(({ value }) => value > top);
  for (const { value, column } of cut.sort((a, b) => b.value - a.value)) {
    const text = compactNumber(value);
    const start = Math.max(0, Math.min(column, columns - text.length));
    const end = start + text.length;
    // One blank cell on each side, so neighbouring sizes do not run together.
    if (end > columns || taken.slice(Math.max(0, start - 1), Math.min(columns, end + 1)).some(Boolean)) continue;
    for (let index = start; index < end; index++) {
      row[index] = text[index - start]!;
      taken[index] = true;
    }
  }
  return row.join("").trimEnd();
}

/** The part that covers most of the eighths from `low` to `high`; `bounds` are the parts' tops. */
function majorityPart(bounds: readonly number[], low: number, high: number): Color {
  let best = 0;
  let bestCover = -1;
  let start = 0;
  bounds.forEach((end, index) => {
    const cover = Math.min(end, high) - Math.max(start, low);
    if (cover > bestCover) {
      bestCover = cover;
      best = index;
    }
    start = end;
  });
  return PARTS[best]!.color;
}

/** Cells as text, one colour code per run of cells with the same colour. */
function paintRuns(theme: ThemeRef, cells: ReadonlyArray<{ glyph: string; color?: Color }>): string {
  const t = theme();
  let out = "";
  let run = "";
  let color: Color | undefined;
  const flush = () => {
    if (run) out += color ? t.fg(color, run) : run;
    run = "";
  };
  for (const cell of cells) {
    if (cell.color !== color) {
      flush();
      color = cell.color;
    }
    run += cell.glyph;
  }
  flush();
  return out;
}
