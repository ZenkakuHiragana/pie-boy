/**
 * A terminal panel's screen as lines: the cells of the panel's emulator
 * (@xterm/headless) written with SGR, in the colours the panel's theme setting asks for.
 *
 * "native" writes the colours the program asked for. "pie-boy" puts each colour in
 * the place of what it means in the theme, by the 16 ANSI colours (TERMINAL_FG and
 * TERMINAL_BG).
 *
 * A text colour means the nearest of the 16 ANSI colours (xterm's default palette), by
 * RGB, lightness and all: dark text is the theme's dim text. By hue alone, text would
 * lose that, and the pink syntax themes give keywords would be the theme's error colour.
 *
 * A background colour means its hue alone: one of the 16 ANSI colours means itself, and
 * a 256-colour or RGB colour means the ANSI colour of its hue (OKLCH), or, for a gray,
 * black or white by its lightness. Its lightness is not kept. A program picks it for
 * the screen it assumes (delta paints removed lines dark red, for a dark screen, which
 * by RGB is nearest black), while the theme has a background of each meaning made to
 * have text on it, so a dark red background is the theme's red background, never its
 * red text colour. A background that stands out from a dark and a light screen alike
 * (delta's changed words, against its changed lines) is drawn a step from the theme's
 * background toward the theme's text colour of the meaning.
 *
 * Neither writes the default colours: the default foreground is the theme's text
 * colour anyway (shell/foreground.ts), and the default background is left to the
 * terminal, so that a translucent window stays translucent. A black or dark gray
 * background, which is what an editor's colour scheme paints under all of its text,
 * is not written either.
 */
import type { Theme, ThemeBg, ThemeColor } from "@earendil-works/pi-coding-agent";
import { backgroundAnsi, colorToOklch, CURSOR_MARKER, type OklchChannels, oklchColor, rgbColor, visibleWidth } from "@earendil-works/pi-tui";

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
/**
 * Theme tokens for the 16 ANSI colours as background, by colour mod 8; black is no
 * background. Yellow is the theme's search match (less and Vim show matches on yellow),
 * blue the theme's selection (lazygit selects on blue).
 */
const TERMINAL_BG: readonly (ThemeBg | undefined)[] = [undefined, "toolErrorBg", "toolSuccessBg", "searchMatchBg", "selectedBg", "customMessageBg", "selectedBg", "selectedBg"];

/** xterm's default 16 colours. */
const ANSI_RGB: readonly (readonly [number, number, number])[] = [
  [0, 0, 0], [205, 0, 0], [0, 205, 0], [205, 205, 0], [0, 0, 238], [205, 0, 205], [0, 205, 205], [229, 229, 229],
  [127, 127, 127], [255, 0, 0], [0, 255, 0], [255, 255, 0], [92, 92, 255], [255, 0, 255], [0, 255, 255], [255, 255, 255],
];
const CUBE = [0, 95, 135, 175, 215, 255];

/** The RGB of a 256-colour palette index past the 16 ANSI colours, as xterm's default palette has it. */
function paletteRgb(index: number): readonly [number, number, number] {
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

/** The ANSI colour (0–15) a cell's text colour means; undefined for the default colour. */
function textAnsi(isDefault: boolean, isPalette: boolean, color: number): number | undefined {
  if (isDefault) return undefined;
  if (isPalette) {
    if (color < 16) return color;
    const [r, g, b] = paletteRgb(color);
    return nearestAnsi((r << 16) | (g << 8) | b);
  }
  return nearestAnsi(color);
}

/**
 * Below this chroma (OKLCH) a colour is a gray. Editors' colour schemes paint their
 * background below it (Solarized's, among the most colourful, is 0.05); delta's
 * removed and added lines are 0.09 and 0.08.
 */
const GRAY_CHROMA = 0.06;
/** A gray this light (OKLCH) or lighter means white, else black: halfway between xterm's bright black and white. */
const GRAY_WHITE = 0.76;
/**
 * The ANSI colour of a hue (OKLCH, degrees): the first whose bound the hue is below.
 * The bounds are halfway between xterm's hues, but red ends at 50, halfway to the
 * oranges themes give warnings, so that orange is yellow.
 */
const HUES: readonly (readonly [bound: number, ansi: number])[] = [[50, 1], [126, 3], [168, 2], [230, 6], [296, 4], [359, 5], [360, 1]];
/**
 * A colour this far (OKLab) from black and from white stands out on either screen.
 * delta's changed words are 0.44 from black, its changed lines 0.25; a light pastel is near white.
 */
const STRONG = 0.4;
/** How much lighter (on a light theme darker) a background that stands out is than the theme's, in OKLCH lightness. */
const EMPHASIS_STEP = 0.05;

/** What a background colour means: an ANSI colour (0–15), and whether it stands out. Only a colour with an RGB value can stand out. */
interface Meaning {
  readonly ansi: number;
  readonly strong: boolean;
}
const PLAIN: readonly Meaning[] = Array.from({ length: 16 }, (_, ansi) => ({ ansi, strong: false }));
const STANDING_OUT: readonly Meaning[] = Array.from({ length: 16 }, (_, ansi) => ({ ansi, strong: true }));

/** Meanings worked out, by RGB; emptied when it holds MEANING_CACHE_SIZE, since a program can use any of 2^24. */
const meaningCache = new Map<number, Meaning>();
const MEANING_CACHE_SIZE = 4096;

/** What an RGB background colour (0xRRGGBB) means. */
export function meaningOfRgb(rgb: number): Meaning {
  const cached = meaningCache.get(rgb);
  if (cached) return cached;
  if (meaningCache.size >= MEANING_CACHE_SIZE) meaningCache.clear();
  const { l, c, h } = colorToOklch(rgbColor((rgb >> 16) & 0xff, (rgb >> 8) & 0xff, rgb & 0xff));
  let meaning: Meaning;
  if (c < GRAY_CHROMA) meaning = PLAIN[l >= GRAY_WHITE ? 7 : 0]!;
  else {
    const ansi = HUES.find(([bound]) => h < bound)?.[1] ?? 1;
    meaning = (Math.min(Math.hypot(l, c), Math.hypot(1 - l, c)) >= STRONG ? STANDING_OUT : PLAIN)[ansi]!;
  }
  meaningCache.set(rgb, meaning);
  return meaning;
}

/** What a cell's background colour means; undefined for the default colour. */
function backgroundMeaning(isDefault: boolean, isPalette: boolean, color: number): Meaning | undefined {
  if (isDefault) return undefined;
  if (isPalette) {
    if (color < 16) return PLAIN[color];
    const [r, g, b] = paletteRgb(color);
    return meaningOfRgb((r << 16) | (g << 8) | b);
  }
  return meaningOfRgb(color);
}

/** Backgrounds that stand out, by theme and ANSI colour mod 8. */
const emphasisCache = new WeakMap<Theme, string[]>();

/**
 * The background of an ANSI colour (mod 8) that stands out: the theme's background of
 * it, moved EMPHASIS_STEP of lightness toward the theme's foreground of it. The two are
 * mixed in OKLab, so the hue stays between theirs.
 */
function emphasisBg(theme: Theme, ansi: number): string {
  let cache = emphasisCache.get(theme);
  if (!cache) emphasisCache.set(theme, (cache = []));
  const cached = cache[ansi];
  if (cached !== undefined) return cached;
  const token = TERMINAL_BG[ansi];
  if (!token) return (cache[ansi] = "");
  const lab = ({ l, c, h }: OklchChannels) => [l, c * Math.cos((h * Math.PI) / 180), c * Math.sin((h * Math.PI) / 180)] as const;
  const from = lab(colorToOklch(theme.colors[token]));
  const to = lab(colorToOklch(theme.colors[TERMINAL_FG[ansi]!]));
  const t = Math.min(0.5, EMPHASIS_STEP / Math.abs(to[0] - from[0]));
  const [l, a, b] = from.map((value, i) => value + (to[i]! - value) * t) as [number, number, number];
  const hue = (Math.atan2(b, a) * 180) / Math.PI;
  return (cache[ansi] = backgroundAnsi(oklchColor(l, Math.hypot(a, b), hue < 0 ? hue + 360 : hue), theme.getColorMode()));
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
  const fg = textAnsi(cell.isFgDefault(), cell.isFgPalette(), cell.getFgColor());
  if (fg !== undefined) sgr += theme.getFgAnsi(TERMINAL_FG[fg % 8]!);
  const bg = backgroundMeaning(cell.isBgDefault(), cell.isBgPalette(), cell.getBgColor());
  const bgToken = bg && TERMINAL_BG[bg.ansi % 8];
  if (bgToken) sgr += bg.strong ? emphasisBg(theme, bg.ansi % 8) : theme.getBgAnsi(bgToken);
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
