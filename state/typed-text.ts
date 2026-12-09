/**
 * Telling typed text from shortcuts, for the panels' text fields and the editor's
 * guard (shell/input.ts) and for the keys of terminal panels (state/terminal-keys.ts).
 */
import { decodeKittyPrintable } from "@earendil-works/pi-tui";

/**
 * The text a key types, when it types any: a character, IME-committed text, or a
 * paste. Keys with Ctrl or Alt type nothing; they are Pi's shortcuts. A character
 * comes as itself, or in the form of the keyboard protocol Pi turned on: Kitty's
 * (CSI u), or xterm's modifyOtherKeys (`CSI 27 ; modifier ; code ~`), which Pi uses
 * when the terminal has no Kitty protocol.
 */
export function typedText(data: string): string | undefined {
  const kitty = decodeKittyPrintable(data);
  if (kitty !== undefined) return kitty;
  const other = /^\x1b\[27;(\d+);(\d+)~$/.exec(data);
  if (other) {
    // The modifier is 1 + a bit mask: shift 1, alt 2, ctrl 4, …, caps lock 64, num lock 128.
    const modifiers = (Number(other[1]) - 1) & ~(64 | 128);
    const code = Number(other[2]);
    return (modifiers & ~1) === 0 && code >= 32 && code <= 0x10ffff ? String.fromCodePoint(code) : undefined;
  }
  if (data.startsWith("\x1b[200~")) return data;
  return [...data].every((ch) => {
    const code = ch.charCodeAt(0);
    return code >= 32 && code !== 0x7f && (code < 0x80 || code > 0x9f);
  })
    ? data
    : undefined;
}
