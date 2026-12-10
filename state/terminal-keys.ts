/**
 * The bytes a key or a paste sends to a program in a terminal panel (state/terminal.ts).
 *
 * Pi's terminal reports keys in the form Pi asked it for: Kitty's keyboard protocol
 * (CSI u, with key releases and alternate keys), xterm's modifyOtherKeys, or the
 * legacy bytes. What is on the other end of the panel's pty asked the panel's
 * emulator for something else: a program usually for the legacy bytes, with the
 * cursor keys in application mode (DECCKM) while a full-screen program runs,
 * sometimes for bracketed paste or Kitty's protocol; on Windows, ConPTY's console
 * host for win32-input-mode, keys as Windows key events. So a key is not passed on as
 * it came: it is parsed back to the key (pi-tui's parseKey), then written in Kitty's
 * protocol when the program asked for it, else as a Windows key event when
 * win32-input-mode was asked for, else in the legacy bytes. A key that types text
 * (without Ctrl or Alt) is written as the text, but in Kitty's protocol with every key
 * as an escape code: the console host makes of text the keys that type it on the
 * user's keyboard layout, which the panel does not know.
 *
 * Kitty's protocol is written for its first flag (disambiguate escape codes) and
 * the eighth (all keys as escape codes); a program that asks for key releases or
 * alternate keys gets presses without them. A Windows key event is a press and then
 * a release, Pi not reporting every release, with the scan codes of the US layout,
 * and its virtual key codes for symbols; with Ctrl and Alt both held, a character key
 * types no character, as on Windows. A key a form cannot say (ctrl with most
 * digits in the legacy bytes; super in the legacy bytes and in a Windows key event)
 * sends nothing rather than another key's bytes.
 *
 * A paste is text typed, and written as a terminal writes typed text: every line
 * break as the Enter key's CR, the other control characters but Tab dropped, and
 * wrapped in ESC[200~ … ESC[201~ when the program asked for bracketed paste.
 *
 * The rules this follows, for pastes as for keys, are in
 * docs/adr/0001-terminal-panel-io.md.
 */
import { parseKey } from "@earendil-works/pi-tui";
import { typedText } from "./typed-text.ts";

/** What the other end of the pty asked its terminal for, as the panel's emulator tracks it. */
export interface KeyModes {
  /** DECCKM: cursor keys as SS3 rather than CSI. */
  applicationCursorKeys: boolean;
  /** A paste is wrapped in ESC[200~ … ESC[201~. */
  bracketedPaste: boolean;
  /** Kitty keyboard protocol flags the program set (0 when it set none). */
  kittyFlags: number;
  /** Keys as Windows key events (CSI Vk;Sc;Uc;Kd;Cs;Rc _), which ConPTY's console host asks for. */
  win32InputMode: boolean;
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

/** The control key state bits of a Windows key event. */
const WIN_LEFT_ALT = 0x02;
const WIN_LEFT_CTRL = 0x08;
const WIN_SHIFT = 0x10;
const WIN_ENHANCED = 0x100;

/** A key as a Windows key event has it: virtual key code, scan code, the character it types (0 for none), and whether it is an enhanced key. */
interface WinKey {
  vk: number;
  sc: number;
  char: number;
  enhanced?: boolean;
}

/** Keys that type no character, or only their own control character. */
const WIN_NAMED: Record<string, WinKey> = {
  escape: { vk: 0x1b, sc: 0x01, char: 0x1b },
  enter: { vk: 0x0d, sc: 0x1c, char: 0x0d },
  tab: { vk: 0x09, sc: 0x0f, char: 0x09 },
  backspace: { vk: 0x08, sc: 0x0e, char: 0x08 },
  space: { vk: 0x20, sc: 0x39, char: 0x20 },
  up: { vk: 0x26, sc: 0x48, char: 0, enhanced: true },
  down: { vk: 0x28, sc: 0x50, char: 0, enhanced: true },
  left: { vk: 0x25, sc: 0x4b, char: 0, enhanced: true },
  right: { vk: 0x27, sc: 0x4d, char: 0, enhanced: true },
  home: { vk: 0x24, sc: 0x47, char: 0, enhanced: true },
  end: { vk: 0x23, sc: 0x4f, char: 0, enhanced: true },
  pageUp: { vk: 0x21, sc: 0x49, char: 0, enhanced: true },
  pageDown: { vk: 0x22, sc: 0x51, char: 0, enhanced: true },
  insert: { vk: 0x2d, sc: 0x52, char: 0, enhanced: true },
  delete: { vk: 0x2e, sc: 0x53, char: 0, enhanced: true },
  clear: { vk: 0x0c, sc: 0x4c, char: 0 },
};
for (let n = 1; n <= 12; n++) WIN_NAMED["f" + n] = { vk: 0x6f + n, sc: n <= 10 ? 0x3a + n : 0x4c + n, char: 0 };

/** The character keys of the US layout, by the character each types: virtual key code, scan code, and whether Shift types it. */
const US_LAYOUT = new Map<string, { vk: number; sc: number; shift: boolean }>();
const usKey = (plain: string, shifted: string, vk: number, sc: number) => {
  US_LAYOUT.set(plain, { vk, sc, shift: false });
  US_LAYOUT.set(shifted, { vk, sc, shift: true });
};
for (const [row, first] of [["qwertyuiop", 0x10], ["asdfghjkl", 0x1e], ["zxcvbnm", 0x2c]] as const) {
  [...row].forEach((letter, i) => usKey(letter, letter.toUpperCase(), letter.toUpperCase().charCodeAt(0), first + i));
}
[..."1234567890"].forEach((digit, i) => usKey(digit, "!@#$%^&*()"[i]!, digit.charCodeAt(0), 0x02 + i));
for (const [plain, shifted, vk, sc] of [
  ["`", "~", 0xc0, 0x29], ["-", "_", 0xbd, 0x0c], ["=", "+", 0xbb, 0x0d], ["[", "{", 0xdb, 0x1a], ["]", "}", 0xdd, 0x1b], ["\\", "|", 0xdc, 0x2b],
  [";", ":", 0xba, 0x27], ["'", '"', 0xde, 0x28], [",", "<", 0xbc, 0x33], [".", ">", 0xbe, 0x34], ["/", "?", 0xbf, 0x35],
] as const) usKey(plain, shifted, vk, sc);

/** A Windows key event's press and release; undefined for a key it cannot say. */
function win32({ key, modifiers }: Parsed): string | undefined {
  if (modifiers & SUPER) return undefined;
  let state = (modifiers & SHIFT ? WIN_SHIFT : 0) | (modifiers & ALT ? WIN_LEFT_ALT : 0) | (modifiers & CTRL ? WIN_LEFT_CTRL : 0);
  const ctrlOnly = (modifiers & (CTRL | ALT)) === CTRL;
  let vk: number;
  let sc: number;
  let char: number;
  const named = WIN_NAMED[key];
  if (named) {
    ({ vk, sc, char } = named);
    if (named.enhanced) state |= WIN_ENHANCED;
    // Windows types LF with Ctrl+Enter and DEL with Ctrl+Backspace.
    if (ctrlOnly && key === "enter") char = 0x0a;
    if (ctrlOnly && key === "backspace") char = 0x7f;
  } else {
    // pi-tui names the character keys of the US layout (a letter by its lower case).
    const typed = modifiers & SHIFT ? shifted(key) : key;
    const us = US_LAYOUT.get(typed);
    if (!us) return undefined;
    ({ vk, sc } = us);
    if (us.shift) state |= WIN_SHIFT;
    // Ctrl with a letter types the letter's control character. Ctrl and Alt together
    // type none: the console host reads a character with both as AltGr's, and drops them.
    const code = typed.charCodeAt(0);
    char = modifiers & CTRL && modifiers & ALT ? 0 : ctrlOnly && key >= "a" && key <= "z" ? code & 0x1f : code;
  }
  const event = (down: number) => CSI + [vk, sc, char, down, state, 1].join(";") + "_";
  return event(1) + event(0);
}

/**
 * A paste, written as typed text: every line break (CR LF, LF or CR) is the Enter
 * key's CR. Written, any other control character (C0, DEL, C1) would be a key, and an
 * ESC could end a bracketed paste early; Tab stays, as typed text has it.
 */
function paste(data: string, modes: KeyModes): string {
  const text = data.endsWith(PASTE_END) ? data.slice(PASTE_START.length, -PASTE_END.length) : data.slice(PASTE_START.length);
  const typed = text.replace(/\r\n|\n/g, "\r").replace(/[\x00-\x08\x0a-\x0c\x0e-\x1f\x7f-\x9f]/g, "");
  return modes.bracketedPaste ? PASTE_START + typed + PASTE_END : typed;
}

/**
 * The bytes to write to the program for `data`, one key or paste as Pi's terminal
 * reported it; undefined when nothing should be written. Key releases are dropped
 * before this (shell/input.ts); a repeat is written as a press.
 */
export function encodeKey(data: string, modes: KeyModes): string | undefined {
  if (data.startsWith(PASTE_START)) return paste(data, modes);
  const all = (modes.kittyFlags & 8) !== 0;
  const text = typedText(data);
  if (text !== undefined) {
    const chars = [...text];
    return all && chars.length === 1 ? CSI + chars[0]!.codePointAt(0) + "u" : text;
  }
  const id = parseKey(data);
  const parsed = id === undefined ? undefined : split(id);
  if (!parsed) return undefined;
  if (modes.kittyFlags & 1 || all) return kitty(parsed, modes, all);
  return modes.win32InputMode ? win32(parsed) : legacy(parsed, modes);
}
