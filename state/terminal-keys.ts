/**
 * The bytes a key sends to a program in a terminal panel (state/terminal.ts).
 *
 * Pi's terminal reports keys in the form Pi asked it for: Kitty's keyboard protocol
 * (CSI u, with key releases and alternate keys), xterm's modifyOtherKeys, or the
 * legacy bytes. A program in a panel asked its own terminal, the panel's emulator,
 * for something else: usually the legacy bytes, with the cursor keys in application
 * mode (DECCKM) while a full-screen program runs, sometimes bracketed paste or
 * Kitty's protocol. So a key is not passed on as it came: it is parsed back to the
 * key (pi-tui's parseKey), then written the way the program asked for.
 *
 * Kitty's protocol is written for its first flag (disambiguate escape codes) and
 * the eighth (all keys as escape codes); a program that asks for key releases or
 * alternate keys gets presses without them. A key the legacy bytes cannot tell
 * apart (ctrl with most digits, super) sends nothing rather than another key's bytes.
 */
import { decodeKittyPrintable, parseKey } from "@earendil-works/pi-tui";

/** What the program asked its terminal for, as the panel's emulator tracks it. */
export interface KeyModes {
  /** DECCKM: cursor keys as SS3 rather than CSI. */
  applicationCursorKeys: boolean;
  /** A paste is wrapped in ESC[200~ … ESC[201~. */
  bracketedPaste: boolean;
  /** Kitty keyboard protocol flags the program set (0 when it set none). */
  kittyFlags: number;
}

const ESC = "\x1b";
const CSI = "\x1b[";
const SS3 = "\x1bO";
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

const SHIFT = 1;
const ALT = 2;
const CTRL = 4;
const SUPER = 8;
const MODIFIER_BITS: Record<string, number> = { shift: SHIFT, alt: ALT, ctrl: CTRL, super: SUPER };

/** Cursor keys and Home/End: the final byte of CSI X / SS3 X. */
const CURSOR_FINAL: Record<string, string> = { up: "A", down: "B", right: "C", left: "D", home: "H", end: "F" };
/** Keys written CSI n ~. */
const TILDE_NUMBER: Record<string, number> = {
  insert: 2, delete: 3, pageUp: 5, pageDown: 6,
  f5: 15, f6: 17, f7: 18, f8: 19, f9: 20, f10: 21, f11: 23, f12: 24,
};
/** F1–F4: SS3 P–S unmodified, CSI 1;m P–S modified. */
const PF_FINAL: Record<string, string> = { f1: "P", f2: "Q", f3: "R", f4: "S" };
/** Keys with legacy bytes of their own, and their codepoint in Kitty's protocol. */
const NAMED: Record<string, { code: number; legacy: string }> = {
  escape: { code: 27, legacy: ESC },
  enter: { code: 13, legacy: "\r" },
  tab: { code: 9, legacy: "\t" },
  backspace: { code: 127, legacy: "\x7f" },
  space: { code: 32, legacy: " " },
};
/** Ctrl with a symbol or digit: the C0 control the legacy bytes have for it. */
const CTRL_SYMBOL: Record<string, string> = {
  space: "\x00", "@": "\x00", "2": "\x00", "[": ESC, "\\": "\x1c", "]": "\x1d", "^": "\x1e", "6": "\x1e",
  _: "\x1f", "-": "\x1f", "/": "\x1f",
};

/** A parsed key: modifier bits and the key's name (a character or one of pi-tui's names). */
interface Parsed {
  modifiers: number;
  key: string;
}

/** Split pi-tui's key id ("shift+ctrl+a", "ctrl++") into modifiers and key. */
function split(id: string): Parsed | undefined {
  let modifiers = 0;
  let rest = id;
  for (;;) {
    const at = rest.indexOf("+");
    if (at <= 0 || at === rest.length - 1) break;
    const bit = MODIFIER_BITS[rest.slice(0, at)];
    if (bit === undefined) break;
    modifiers |= bit;
    rest = rest.slice(at + 1);
  }
  return rest ? { modifiers, key: rest } : undefined;
}

/**
 * Text the key types: a character (with Shift at most), IME-committed text. The
 * same test as shell/input.ts's typedText, minus the paste, which encodeKey takes first.
 */
function typed(data: string): string | undefined {
  const kitty = decodeKittyPrintable(data);
  if (kitty !== undefined) return kitty;
  const other = /^\x1b\[27;(\d+);(\d+)~$/.exec(data);
  if (other) {
    // The modifier is 1 + a bit mask: shift 1, alt 2, ctrl 4, …, caps lock 64, num lock 128.
    const modifiers = (Number(other[1]) - 1) & ~(64 | 128);
    const code = Number(other[2]);
    return (modifiers & ~SHIFT) === 0 && code >= 32 && code <= 0x10ffff ? String.fromCodePoint(code) : undefined;
  }
  return [...data].every((ch) => {
    const code = ch.codePointAt(0)!;
    return code >= 32 && code !== 0x7f && (code < 0x80 || code > 0x9f);
  })
    ? data
    : undefined;
}

/** The character a shifted letter types; pi-tui names a letter by its lower case. */
function shifted(key: string): string {
  return key.length === 1 && key >= "a" && key <= "z" ? key.toUpperCase() : key;
}

/** Cursor, editing and function keys, written alike in both forms; undefined for other keys. */
function functional(key: string, modifiers: number, cursorPrefix: string): string | undefined {
  const m = modifiers + 1;
  const cursor = CURSOR_FINAL[key];
  if (cursor) return modifiers ? CSI + "1;" + m + cursor : cursorPrefix + cursor;
  const tilde = TILDE_NUMBER[key];
  if (tilde !== undefined) return CSI + tilde + (modifiers ? ";" + m : "") + "~";
  const pf = PF_FINAL[key];
  if (pf) return modifiers ? CSI + "1;" + m + pf : SS3 + pf;
  return undefined;
}

/** Legacy bytes; undefined when they cannot tell the key apart. */
function legacy({ key, modifiers }: Parsed, modes: KeyModes): string | undefined {
  if (modifiers & SUPER) return undefined;
  const fn = functional(key, modifiers, modes.applicationCursorKeys ? SS3 : CSI);
  if (fn !== undefined) return fn;
  // Alt is ESC before the key's bytes without it.
  const alt = modifiers & ALT ? ESC : "";
  const rest = modifiers & ~ALT;
  if (key === "tab") return rest === SHIFT && !alt ? CSI + "Z" : rest === 0 ? alt + "\t" : undefined;
  if (key === "backspace") return rest === CTRL ? alt + "\b" : rest === 0 ? alt + "\x7f" : undefined;
  if (key === "escape" || key === "enter") return rest === 0 ? alt + NAMED[key]!.legacy : undefined;
  if (rest & CTRL) {
    // Shift adds nothing to a control character.
    if (key.length === 1 && key >= "a" && key <= "z") return alt + String.fromCharCode(key.charCodeAt(0) - 96);
    const control = CTRL_SYMBOL[key];
    return control === undefined ? undefined : alt + control;
  }
  if (key === "space") return alt + " ";
  if ([...key].length !== 1) return undefined;
  return alt + (rest & SHIFT ? shifted(key) : key);
}

/** Kitty's protocol with its disambiguate flag; `all`: with its flag that reports every key as an escape code. */
function kitty({ key, modifiers }: Parsed, modes: KeyModes, all: boolean): string | undefined {
  const fn = functional(key, modifiers, modes.applicationCursorKeys && !all ? SS3 : CSI);
  if (fn !== undefined) return fn;
  const named = NAMED[key];
  const chars = [...key];
  const code = named ? named.code : chars.length === 1 ? chars[0]!.codePointAt(0)! : undefined;
  if (code === undefined) return undefined;
  if (!all) {
    // Unmodified Enter, Tab, Backspace and text keys keep their legacy bytes; so does Shift with a letter.
    if (modifiers === 0 && key !== "escape") return named ? named.legacy : key;
    if (modifiers === SHIFT && !named && key.length === 1 && key >= "a" && key <= "z") return shifted(key);
  }
  return CSI + code + (modifiers ? ";" + (modifiers + 1) : "") + "u";
}

/**
 * The bytes to write to the program for `data`, one key or paste as Pi's terminal
 * reported it; undefined when nothing should be written. Key releases are dropped
 * before this (shell/input.ts); a repeat is written as a press.
 */
export function encodeKey(data: string, modes: KeyModes): string | undefined {
  if (data.startsWith(PASTE_START)) {
    const body = data.endsWith(PASTE_END) ? data.slice(PASTE_START.length, -PASTE_END.length) : data.slice(PASTE_START.length);
    return modes.bracketedPaste ? PASTE_START + body + PASTE_END : body;
  }
  const all = (modes.kittyFlags & 8) !== 0;
  const text = typed(data);
  if (text !== undefined) {
    const chars = [...text];
    return all && chars.length === 1 ? CSI + chars[0]!.codePointAt(0) + "u" : text;
  }
  const id = parseKey(data);
  const parsed = id === undefined ? undefined : split(id);
  if (!parsed) return undefined;
  return modes.kittyFlags & 1 || all ? kitty(parsed, modes, all) : legacy(parsed, modes);
}

