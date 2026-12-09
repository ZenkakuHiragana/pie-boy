/**
 * A terminal panel's screen as lines: the cells of the panel's emulator
 * (@xterm/headless) written with SGR, in the colours the panel's theme setting asks for.
 *
 * "native" writes the colours the program asked for. "pie-boy" puts each colour in
 * the place of what it means in the theme: a 256-colour or RGB colour goes to the
 * nearest of the 16 ANSI colours first (xterm's default palette), and each of those
 * to a theme token (TERMINAL_FG and TERMINAL_BG). Neither writes the default colours:
 * the default foreground is the theme's text colour anyway (shell/foreground.ts), and
 * the default background is left to the terminal, so that a translucent window stays
 * translucent.
 */
import type { Theme, ThemeBg, ThemeColor } from "@earendil-works/pi-coding-agent";
import { CURSOR_MARKER, visibleWidth } from "@earendil-works/pi-tui";

export type TerminalTheme = "pie-boy" | "native";

/** The cell methods of @xterm/headless's IBufferCell that drawing reads. */
export interface Cell {
  getChars(): string;
  getWidth(): number;
  getFgColor(): number;
  getBgColor(): number;
  isFgDefault(): boolean;
  isFgPalette(): boolean;
  isFgRGB(): boolean;
  isBgDefault(): boolean;
  isBgPalette(): boolean;
  isBgRGB(): boolean;
  isBold(): number;
  isDim(): number;
  isItalic(): number;
  isUnderline(): number;
  isInverse(): number;
  isInvisible(): number;
  isStrikethrough(): number;
}

/** The line methods of @xterm/headless's IBufferLine that drawing reads. */
export interface Row {
  getCell(x: number, cell?: Cell): Cell | undefined;
}

/** Theme tokens for the 16 ANSI colours as foreground, by colour mod 8 (normal and bright alike). */
const TERMINAL_FG: readonly ThemeColor[] = ["dim", "error", "success", "warning", "accent", "accent", "accent", "text"];
/** Theme tokens for the 16 ANSI colours as background, by colour mod 8; black is no background. */
const TERMINAL_BG: readonly (ThemeBg | undefined)[] = [undefined, "toolErrorBg", "toolSuccessBg", "selectedBg", "selectedBg", "selectedBg", "selectedBg", "selectedBg"];

/** xterm's default 16 colours. */
const ANSI_RGB: readonly (readonly [number, number, number])[] = [
  [0, 0, 0], [205, 0, 0], [0, 205, 0], [205, 205, 0], [0, 0, 238], [205, 0, 205], [0, 205, 205], [229, 229, 229],
  [127, 127, 127], [255, 0, 0], [0, 255, 0], [255, 255, 0], [92, 92, 255], [255, 0, 255], [0, 255, 255], [255, 255, 255],
];
const CUBE = [0, 95, 135, 175, 215, 255];

/** The RGB of a 256-colour palette index, as xterm's default palette has it. */
function paletteRgb(index: number): readonly [number, number, number] {
  if (index < 16) return ANSI_RGB[index]!;
  if (index < 232) {
    const i = index - 16;
    return [CUBE[Math.floor(i / 36)]!, CUBE[Math.floor(i / 6) % 6]!, CUBE[i % 6]!];
  }
  const gray = 8 + (index - 232) * 10;
  return [gray, gray, gray];
}

/** Nearest colours worked out, by RGB; emptied when it holds NEAREST_CACHE_SIZE, since a program can use any of 2^24. */
const nearestCache = new Map<number, number>();
const NEAREST_CACHE_SIZE = 4096;

/** The nearest of the 16 ANSI colours to an RGB colour (0xRRGGBB), by distance in RGB. */
export function nearestAnsi(rgb: number): number {
  const cached = nearestCache.get(rgb);
  if (cached !== undefined) return cached;
  if (nearestCache.size >= NEAREST_CACHE_SIZE) nearestCache.clear();
  const r = (rgb >> 16) & 0xff;
  const g = (rgb >> 8) & 0xff;
  const b = rgb & 0xff;
  let best = 0;
  let bestDistance = Infinity;
  ANSI_RGB.forEach(([cr, cg, cb], index) => {
    const distance = (r - cr) ** 2 + (g - cg) ** 2 + (b - cb) ** 2;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = index;
    }
  });
  nearestCache.set(rgb, best);
  return best;
}

/** The ANSI colour (0–15) of a cell's foreground or background; undefined for the default colour. */
function ansiOf(isDefault: boolean, isPalette: boolean, color: number): number | undefined {
  if (isDefault) return undefined;
  if (isPalette) {
    if (color < 16) return color;
    const [r, g, b] = paletteRgb(color);
    return nearestAnsi((r << 16) | (g << 8) | b);
  }
  return nearestAnsi(color);
}

/** SGR parameters of a colour as the program asked for it; `base` 30 for foreground, 40 for background. */
function nativeColor(isDefault: boolean, isPalette: boolean, isRgb: boolean, color: number, base: 30 | 40): string {
  if (isDefault) return "";
  if (isPalette) {
    if (color < 8) return "\x1b[" + (base + color) + "m";
    if (color < 16) return "\x1b[" + (base + 60 + color - 8) + "m";
    return "\x1b[" + (base + 8) + ";5;" + color + "m";
  }
  if (isRgb) return "\x1b[" + (base + 8) + ";2;" + ((color >> 16) & 0xff) + ";" + ((color >> 8) & 0xff) + ";" + (color & 0xff) + "m";
  return "";
}

/** The SGR that starts a run of cells drawn alike, after a reset. */
function cellStyle(cell: Cell, mode: TerminalTheme, theme: Theme, cursor: boolean): string {
  let sgr = "";
  if (cell.isBold()) sgr += "\x1b[1m";
  if (cell.isDim()) sgr += "\x1b[2m";
  if (cell.isItalic()) sgr += "\x1b[3m";
  if (cell.isUnderline()) sgr += "\x1b[4m";
  if (!cell.isInverse() !== !cursor) sgr += "\x1b[7m";
  if (cell.isStrikethrough()) sgr += "\x1b[9m";
  if (mode === "native") {
    sgr += nativeColor(cell.isFgDefault(), cell.isFgPalette(), cell.isFgRGB(), cell.getFgColor(), 30);
    sgr += nativeColor(cell.isBgDefault(), cell.isBgPalette(), cell.isBgRGB(), cell.getBgColor(), 40);
    return sgr;
  }
  const fg = ansiOf(cell.isFgDefault(), cell.isFgPalette(), cell.getFgColor());
  if (fg !== undefined) sgr += theme.getFgAnsi(TERMINAL_FG[fg % 8]!);
  const bg = ansiOf(cell.isBgDefault(), cell.isBgPalette(), cell.getBgColor());
  const bgToken = bg === undefined ? undefined : TERMINAL_BG[bg % 8];
  if (bgToken) sgr += theme.getBgAnsi(bgToken);
  return sgr;
}

/**
 * A cell's text, taking the cells the emulator gave it as Pi measures it. The two
 * can differ (the emulator gives most emoji one cell, Pi two), and the row would
 * then be wider or narrower than the panel, cut at its edge and its columns shifted;
 * such a character is drawn as U+FFFD, or padded.
 */
function fit(chars: string, cells: number): string {
  if (chars.length === 1 && chars.charCodeAt(0) < 0x7f) return chars;
  const shown = visibleWidth(chars);
  if (shown === cells) return chars;
  return shown < cells ? chars + " ".repeat(cells - shown) : "\ufffd" + " ".repeat(cells - 1);
}

/**
 * One row of the screen, `cols` cells wide. `cursor` is the column of the cursor
 * to draw (inverted, with pi-tui's cursor marker before it so that the terminal's
 * cursor, and an IME's candidates, go there), or undefined.
 */
export function renderRow(row: Row | undefined, cols: number, mode: TerminalTheme, theme: Theme, cursor?: number, scratch?: Cell): string {
  let out = "";
  let style: string | undefined;
  let x = 0;
  while (x < cols) {
    const cell = row?.getCell(x, scratch);
    const width = cell ? cell.getWidth() : 1;
    if (cell && width === 0) {
      // The second half of a wide character, drawn with its first half.
      x++;
      continue;
    }
    const atCursor = cursor === x;
    const next = cell ? cellStyle(cell, mode, theme, atCursor) : atCursor ? "\x1b[7m" : "";
    if (next !== style) {
      out += (style ? "\x1b[0m" : "") + next;
      style = next;
    }
    if (atCursor) out += CURSOR_MARKER;
    const cells = Math.max(1, width);
    const chars = cell?.getChars() ?? "";
    out += chars === "" || (cell && cell.isInvisible()) ? " ".repeat(cells) : fit(chars, cells);
    x += cells;
  }
  return style ? out + "\x1b[0m" : out;
}
