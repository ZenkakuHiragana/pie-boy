# 1. A terminal panel is a terminal to the other end of its pty

- Status: accepted
- Date: 2026-12-11
- Code: `state/terminal.ts`, `state/terminal-keys.ts`, `panels/terminal.ts`,
  `features/terminals.ts`

A terminal panel sits between two terminals: Pi's own terminal above it, and a
program below it. This record sets the rule for what the panel writes to the
program and what it does with the program's output, on Windows and Linux alike.

## Context

### A paste that broke

On Windows, text with a line break pasted into Neovim in a panel did not arrive as
text. The panel wrote, with Neovim in bracketed paste mode:

    ESC[200~ abc CR LF def ESC[201~

and Neovim's buffer got two lines:

    abc
    ESC[13;5u ESC[57442;1:3u def

The CR made the line break. The LF had become two key events in Kitty's keyboard
protocol, which Neovim had asked the panel for: Ctrl+Enter pressed, and the left
Ctrl key released. Inside a bracketed paste Neovim takes them as text. The same
paste with CR alone arrived clean, and so did each paste tried while the panel's
emulator did not offer Kitty's protocol. The panel did not write those events;
something between the panel and Neovim did.

### What is on the other end of the pty

On Linux (and macOS) the other end is the program itself, through the kernel's
line discipline. A program in raw mode, as full-screen programs are, reads the
bytes the panel wrote.

On Windows the other end is ConPTY's console host (conhost, or the
OpenConsole.exe that node-pty ships), and it is a terminal emulator of its own
(microsoft/terminal):

- It reads what the panel writes as a keyboard. A control character (a byte from
  0x00 to 0x1F) becomes the key that types it: CR the Enter key, ESC the Esc key,
  Tab the Tab key, and most others Ctrl with a key, so LF is Ctrl+Enter
  (`InputStateMachineEngine::_DoControlCharacter`). Conhost then writes that key
  to the program in the form conhost tracked the program asking for. That is
  where the Kitty events above came from: the conhost node-pty 1.2.0-beta.19
  ships tracked Neovim's Kitty flags itself.
- Most escape sequences (`CSI …`) reach a program that reads VT input as they
  came. A key in win32-input-mode (`CSI Vk;Sc;Uc;Kd;Cs;Rc _`) becomes the exact
  Windows key event.
- When it starts, it asks the panel for three things: an answer to the device
  attributes query (`ESC[c`), focus reports (`ESC[?1004h`), and win32-input-mode
  (`ESC[?9001h`), so that it gets keys exactly rather than guessing them from
  bytes (`VtIo.cpp`; the spec "#4999 - Improved keyboard handling in Conpty").
  node-pty's conhost starts with `ESC[1t ESC[c ESC[?1004h ESC[?9001h`.
- It passes the program's output on to the panel while tracking the modes in it,
  so what the program asks for (bracketed paste, cursor key mode, mouse tracking,
  Kitty flags) reaches the panel as well.

So on both systems, everything the panel has to honor reaches it in the output,
where the panel's emulator (@xterm/headless) tracks it. On Windows some of it
comes from conhost rather than from the program.

## Decision

**The panel is a real terminal to whatever is on the other end of its pty. What
the user does (a key, pasted text, a mouse action, the panel gaining or losing the
keys) is taken back to what it means, then written the way the other end asked
for, as the panel's emulator tracked it. Bytes from Pi's terminal are not passed
on as they came.**

From this:

1. **Keys** are parsed back to keys (pi-tui's `parseKey`) and written in the
   protocol the other end asked for: Kitty's keyboard protocol if the program
   asked for it, else win32-input-mode if it was asked for (conhost always asks),
   else the legacy bytes, with the cursor keys as the cursor key mode says. There
   is no branch on the operating system: on Linux nothing asks for
   win32-input-mode. In win32-input-mode a key is sent pressed and then released,
   as conhost does when it turns a control character into a key, since Pi does
   not always report releases. A key that types text (without Ctrl or Alt) is
   written as the text, but in Kitty's protocol with every key as an escape code:
   conhost makes of text the keys that type it on the user's keyboard layout,
   which the panel does not know.
2. **A paste is text the user typed**, not keys and not bytes, and is written as a
   terminal writes typed text:
   - every line break (CR LF, LF or CR) is the Enter key, so CR;
   - other control characters (C0, DEL and C1) but Tab are dropped: written, each
     would be a key, and an ESC could end a bracketed paste early;
   - the text is wrapped in `ESC[200~` … `ESC[201~` when the other end asked for
     bracketed paste.
3. **Mouse** reports are written in the mouse tracking mode and encoding the other
   end asked for.
4. **Focus**: when the panel gains or loses the keys, `ESC[I` or `ESC[O` is
   written if the other end asked for focus reports. Pi's own terminal gaining or
   losing the focus on the desktop is not told: pi-tui takes those reports before
   an extension sees them.
5. **Queries** (device attributes, cursor position and the like) are answered by
   the panel's emulator, not by Pi's terminal.
6. **Output** is parsed by the panel's emulator and drawn from its screen. Nothing
   the program writes goes to Pi's terminal as it is, unless that is decided for
   one feature at a time.

## Why

### CR for a line break

The Enter key sends CR on every terminal, and terminals paste a line break as CR:
xterm, urxvt, mintty, iTerm2 and vte ([JetBrains/jediterm#136]), xterm.js
(`prepareTextForTerminal`, since [xtermjs/xterm.js#1296]: "translate newlines to \r
which is what terminal programs expect"), Windows Terminal (`FilterStringForPaste`,
which also drops control characters but Tab, LF and CR), and tmux's `paste-buffer`,
whose separator is CR by default. VS Code sends text to a terminal with line breaks
as CR ("Normalize line endings to 'enter' press"). To conhost LF is Ctrl+Enter, as
it was to winpty before it ([JetBrains/jediterm#136]), so CR is the one form that is
Enter on both systems. A program that reads lines on Linux still gets a newline: the
line discipline turns CR into NL by default (ICRNL).

### Not passing on what came from Pi's terminal

tmux and zellij write the bytes of a paste from their terminal to the pane as they
came (tmux `window_pane_paste`, zellij `adjust_input_to_terminal`). That relays
what the outer terminal already wrote for typed text. Pie-Boy cannot count on
that. The terminal above Pi varies: WezTerm, for one, leaves line breaks as they
are in the clipboard when the program asked for bracketed paste (`send_paste`),
and otherwise defaults to CR LF on Windows. And on Windows the other end of the
panel's pty reads control characters as keys. Passing bytes on makes the result
depend on two things the panel does not control.

### Kitty before win32-input-mode

Conhost in ConPTY has stopped tracking Kitty flags ([microsoft/terminal#19995]):
"Otherwise, we'd be translating W32IM to KKP, even when KKP is not supported by
the hosting terminal". A program's request for Kitty's protocol goes on to the
panel, and only the panel can write it; a Kitty sequence passes conhost as it
came. Windows Terminal says why it does the same in `TerminalInput::HandleKey`:
"ConPTY assumes that W32IM always remains enabled. We have to prefer the kitty
keyboard protocol, because otherwise it would never be used." WezTerm also puts a
pushed Kitty mode before win32-input-mode. xterm.js puts win32-input-mode first.

### win32-input-mode at all

Conhost asks for it because bytes cannot say every key: the #4999 spec names
Ctrl+Space, Shift+Enter, Ctrl+Break and modifier keys alone, among others.
Without it conhost guesses keys from bytes, LF as Ctrl+Enter among them. Windows
Terminal answers it, and so does WezTerm (`allow_win32_input_mode`, on by
default). Tried with node-pty's conhost: keys sent in win32-input-mode typed a
command in cmd.exe and ran it, and reached Neovim (with Kitty flags 3) as text,
Enter, Esc and `:w`; a paste with CR line breaks arrived clean among them.

## Not chosen

- **Turning line breaks into CR as a fix for this case.** It is a consequence of
  rule 2, not a rule; the next case (a key bytes cannot say, for one) would need
  a fix of its own.
- **Passing a paste on as it came**, as tmux and zellij do: see above.
- **Branching on the operating system.** Not needed: what differs arrives as
  modes.
- **Not offering Kitty's protocol in the panel.** It hides this case only: LF is
  still Ctrl+Enter to conhost, and programs lose Kitty's protocol.
- **win32-input-mode before Kitty**, as xterm.js does: see above.

## Consequences

Following the rules took three changes on 2026-12-11:

- Keys on Windows: conhost's `ESC[?9001h` was ignored, so conhost guessed keys
  from bytes. The panel's emulator now tracks win32-input-mode
  (`vtExtensions.win32InputMode`), and `state/terminal-keys.ts` writes keys in it;
  @xterm/headless tracks the mode but has no encoder.
- Paste: the text went as it came, with paste markers taken out until none was
  left. It is now written as rule 2 says; with ESC dropped no marker can form.
- Focus: none was written. `TerminalSession.focus` hears whether the panel has the
  keys from the panel as it draws (`panels/terminal.ts`), and from
  `features/terminals.ts` when the panel leaves the screen.

Tried after them with node-pty's conhost: a paste with CR LF and LF line breaks
reached Neovim (started from bash, with Kitty flags 3) as clean lines; in
PowerShell, Backspace, Ctrl+Backspace, Ctrl+C and Enter did what PSReadLine does
with them; and Neovim got FocusGained and FocusLost as the panel gained and lost
the keys. `tests/live/terminal-live.mjs` checks that keys, a paste and focus reports
reach a program as the same bytes on Windows, through conhost, as on Linux.

To watch:

- win32-input-mode is new in xterm.js ([xtermjs/xterm.js#5603], January 2026)
  and needed a fix for Enter and Backspace in PowerShell ([xtermjs/xterm.js#5611],
  fixed by [xtermjs/xterm.js#5613]). In VS Code it is an experimental setting,
  `terminal.integrated.enableWin32InputMode`, off by default but open to VS Code's
  experiments. Try PowerShell (PSReadLine) when adding it.
- The conhost node-pty 1.2.0-beta.19 ships (OpenConsole 1.25.2603.03002) tracks
  Kitty flags itself; current conhost does not. Updating node-pty may change what
  conhost does with Kitty's protocol. The rules hold for both.

Not decided here: character widths as the panel's emulator, Pi and Pi's terminal
each count them; and Pi's own terminal, which may itself be a ConPTY (in herdr,
for one): that is the business of the terminal above Pi.

## Sources

Tried on 2026-12-11 with node-pty 1.2.0-beta.19 (`useConptyDll`; OpenConsole
1.25.2603.03002), @xterm/headless 6.1.0-beta.338, Neovim 0.12.2 (run directly and
from Git for Windows' bash) and cmd.exe, on Windows build 26300. Source read at:

- microsoft/terminal 5f3c142df1: `src/terminal/parser/InputStateMachineEngine.cpp`,
  `src/host/VtIo.cpp`, `src/terminal/adapter/adaptDispatch.cpp`,
  `src/terminal/input/terminalInput.cpp`, `src/types/utils.cpp`,
  `src/cascadia/TerminalControl/ControlCore.cpp`,
  `doc/specs/#4999 - Improved keyboard handling in Conpty.md`
- xterm.js 196f7bca6f: `src/browser/Clipboard.ts`,
  `src/browser/services/KeyboardService.ts`; [xtermjs/xterm.js#1296],
  [xtermjs/xterm.js#5603], [xtermjs/xterm.js#5611], [xtermjs/xterm.js#5613]
- wezterm 0182152697: `term/src/terminalstate/mod.rs` (`send_paste`,
  `get_keyboard_encoding`), `term/src/config.rs` (`NewlineCanon`),
  `config/src/config.rs` (`allow_win32_input_mode`)
- tmux b2e969c486: `window.c` (`window_pane_paste`), `cmd-paste-buffer.c`
- zellij 34193e2753: `zellij-server/src/panes/terminal_pane.rs`
- VS Code e99a5a6e78: `src/vs/workbench/contrib/terminal/browser/terminalInstance.ts`
  (`sendText`), `src/vs/workbench/contrib/terminal/common/terminalConfiguration.ts`
  (`terminal.integrated.enableWin32InputMode`)
- [JetBrains/jediterm#136]

[JetBrains/jediterm#136]: https://github.com/JetBrains/jediterm/issues/136
[microsoft/terminal#19995]: https://github.com/microsoft/terminal/pull/19995
[xtermjs/xterm.js#1296]: https://github.com/xtermjs/xterm.js/pull/1296
[xtermjs/xterm.js#5603]: https://github.com/xtermjs/xterm.js/pull/5603
[xtermjs/xterm.js#5611]: https://github.com/xtermjs/xterm.js/issues/5611
[xtermjs/xterm.js#5613]: https://github.com/xtermjs/xterm.js/pull/5613
