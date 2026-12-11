/**
 * A program running in a terminal panel: its pseudo-terminal (node-pty) and the
 * screen it draws, kept by a terminal emulator without a display (@xterm/headless).
 *
 * The emulator's buffer is the screen; the panel draws it (panels/terminal.ts). The
 * program starts the first time the panel has a size (TerminalSession.resize), so a
 * session that is never shown, a subagent's for one, starts nothing. It keeps running
 * while the panel is off screen, and is killed with the pie-boy instance
 * (features/terminals.ts). When it exits, its last screen stays, and Enter in the
 * panel starts it again on a fresh screen; Enter also tries again a program that
 * could not start (node-pty missing, no such command).
 *
 * The emulator keeps SCROLLBACK lines above the screen. The panel scrolls back through
 * them (scrollBack) and returns to the bottom at the next key or paste, while output
 * arriving meanwhile leaves the view where it is, as a terminal does.
 *
 * Mouse events go to the program only while it asked for them (mouse tracking), in
 * the form it asked for; the emulator decides both (TerminalSession.mouse).
 *
 * The program hears whether the panel has the keys while it asked for focus reports
 * (TerminalSession.focus); on Windows ConPTY's console host always asks.
 *
 * What the panel writes to the program (keys, pastes, mouse reports, focus reports,
 * answers to its queries) and what it does with the program's output follow one rule:
 * the panel is the terminal of whatever is on the other end of the pty, the program
 * itself or, on Windows, ConPTY's console host. docs/adr/0001-terminal-panel-io.md
 * has the rule and why.
 */
import { accessSync, constants, lstatSync, statSync } from "node:fs";
import { userInfo } from "node:os";
import { extname, isAbsolute, join } from "node:path";
import { matchesKey } from "@earendil-works/pi-tui";
import { Terminal } from "@xterm/headless";
import type { TerminalConfig } from "../config.ts";
import { encodeKey, type KeyModes } from "./terminal-keys.ts";

/** Lines a terminal panel keeps above its screen, as many as VS Code's terminal keeps by default. */
const SCROLLBACK = 1000;

/** The part of node-pty's IPty a session uses, and release and writeBinary, which features/node-pty.ts adds. */

export interface Pty {
  onData(listener: (data: string) => void): { dispose(): void };
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): { dispose(): void };
  write(data: string): void;
  /**
   * Write bytes as they are, not as UTF-8 text: a mouse report in the legacy form
   * past column or row 95. Missing where such bytes cannot reach the program.
   */
  writeBinary?(data: Uint8Array): void;
  resize(cols: number, rows: number): void;
  pause(): void;
  resume(): void;
  kill(): void;
  /** Free what node-pty keeps of a program that exited on its own; called once, after its exit (features/node-pty.ts). */
  release?(): void;
}

export interface PtyOptions {
  name: string;
  cols: number;
  rows: number;
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Windows: node-pty's own ConPTY rather than the system's (features/node-pty.ts). */
  useConptyDll?: boolean;
}

/** node-pty's spawn, as features/node-pty.ts gives it: a bare command looked up (resolveCommand), on Windows set up as VS Code sets it up, and elsewhere with writeBinary. */
export type PtySpawn = (file: string, args: string[], options: PtyOptions) => Pty;
/** node-pty's spawn, loaded when a program first starts; rejects with why it cannot be loaded. */
export type PtyLoader = () => Promise<PtySpawn>;

export type TerminalStatus =
  | { kind: "idle" }
  | { kind: "starting" }
  | { kind: "running" }
  /** `signal`: the signal that ended the program (not on Windows), its exit code then meaningless. */
  | { kind: "exited"; code: number; signal?: number }
  | { kind: "failed"; message: string };

/**
 * Output the emulator has not parsed yet, in UTF-16 code units, at which the program
 * is paused, and below which it goes on. The emulator throws away output, with an
 * exception, past 50 million units behind.
 */
const PAUSE_AT = 1_000_000;
const RESUME_AT = 100_000;
/** How long a program may hold its screen (synchronized output) before the panel draws it anyway. */
const SYNC_TIMEOUT_MS = 500;

/**
 * The file to start for a command: a name with a directory as it is, a bare name
 * looked up on PATH, so that a program that is not there fails to start with
 * "command not found" on every platform (node-pty on Linux and macOS would start a
 * child that fails and exits). On Windows a name is looked up as cmd.exe looks it
 * up: in each directory of PATH, the name as it is when its extension is one of
 * PATHEXT, then the name with each extension of PATHEXT added; node-pty itself
 * looks a bare name up without PATHEXT, so "lazygit" would not be found where
 * "lazygit.exe" is, and a file without such an extension (an npm shell script next
 * to its .cmd, for one) is not a program to start. Elsewhere, the first file on PATH
 * that may be executed.
 */
export function resolveCommand(command: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (isAbsolute(command) || /[\\/]/.test(command)) return command;
  const windows = platform === "win32";
  // Windows names environment variables in any case (Path, PATH).
  const variable = (name: string) => env[Object.keys(env).find((key) => (windows ? key.toUpperCase() : key) === name) ?? name] ?? "";
  /** What to add to the name: on Windows nothing when its extension is one of PATHEXT, then each of PATHEXT. */
  const suffixes = (): string[] => {
    if (!windows) return [""];
    const extensions = variable("PATHEXT").split(";").filter(Boolean);
    const own = extname(command).toUpperCase();
    const runnable = own !== "" && extensions.some((extension) => extension.toUpperCase() === own);
    return runnable ? ["", ...extensions] : extensions;
  };
  /**
   * Whether `file` is a file this platform starts: any file on Windows (its extension
   * decides), an executable one elsewhere. On Windows an app execution alias (the
   * programs of the Store in WindowsApps, PowerShell 7 among them) cannot be followed,
   * and Node sees a link; Windows starts it.
   */
  const startable = (file: string): boolean => {
    try {
      if (!statSync(file).isFile()) return false;
      if (!windows) accessSync(file, constants.X_OK);
      return true;
    } catch {
      // Not there, or not to be executed. A directory that cannot be read is skipped too.
      if (!windows) return false;
      try {
        return lstatSync(file).isSymbolicLink();
      } catch {
        return false;
      }
    }
  };
  for (const dir of variable("PATH").split(windows ? ";" : ":").filter(Boolean)) {
    for (const suffix of suffixes()) {
      const file = join(dir, command + suffix);
      if (startable(file)) return file;
    }
  }
  throw new Error(`command not found: ${command}`);
}

/**
 * The shell a terminal without `command` starts: SHELL when it is set (tmux does so too,
 * and on Windows it is the only place a user names a shell); else on Windows PowerShell 7
 * (pwsh), then Windows PowerShell, found on PATH as resolveCommand finds a command (not in
 * the working folder, where `where` looks first), and elsewhere the user's login shell
 * (the password database), then /bin/sh. cmd.exe (COMSPEC) is not taken: Windows Terminal
 * and VS Code open PowerShell by default too. Throws when Windows has no PowerShell on PATH.
 */
export function defaultShell(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  loginShell: () => string | null = () => userInfo().shell,
): string {
  if (env.SHELL) return env.SHELL;
  if (platform === "win32") {
    try {
      return resolveCommand("pwsh", env, platform);
    } catch {
      return resolveCommand("powershell", env, platform);
    }
  }
  let shell: string | null = null;
  try {
    shell = loginShell();
  } catch {
    // A user without an entry in the password database has no login shell.
  }
  return shell || "/bin/sh";
}

/**
 * Kitty keyboard flags the program set. @xterm/headless tracks them but does not
 * expose them; this reads the field of the pinned version, and finds none (so the
 * keys go in the legacy form) in a version that moved it (tests/terminal.mjs checks
 * the field).
 */
function kittyFlags(term: Terminal): number {
  const flags = (term as unknown as { _core?: { coreService?: { kittyKeyboard?: { flags?: unknown } } } })._core?.coreService?.kittyKeyboard?.flags;
  return typeof flags === "number" ? flags : 0;
}

/**
 * A mouse event in the panel, at a zero-based cell: a click of the left button (a
 * press and a release there), the pointer moving with no button held, or the wheel.
 */
export interface TerminalMouse {
  action: "click" | "move" | "wheelUp" | "wheelDown";
  col: number;
  row: number;
  shift: boolean;
  alt: boolean;
  ctrl: boolean;
}

/** A mouse event as the emulator's mouse service takes it: one-based cells, xterm's button and action codes. */
interface XtermMouseEvent {
  col: number;
  row: number;
  /** Pixels, read by the pixel encoding (SGR_PIXELS) only, which the session does not report in: 0. */
  x: number;
  y: number;
  /** 0 left, 3 none, 4 wheel. */
  button: number;
  /** 0 up (a release, or the wheel up), 1 down (a press, or the wheel down), 32 a move. */
  action: number;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
}

/** What the session uses of the emulator's mouse service. */
interface MouseStateService {
  /** Whether the program's mouse tracking reports the event (it may clear the modifiers, as X10 does). */
  restrictMouseEvent(event: XtermMouseEvent): boolean;
  /** The event in the encoding the program asked for, a character for each byte; "" where that encoding has none. */
  encodeMouseEvent(event: XtermMouseEvent): string;
  readonly isPixelEncoding: boolean;
}

/**
 * The emulator's mouse service, which follows the program's mouse tracking and
 * encoding. @xterm/headless keeps it but does not expose it (nor any way to send a
 * mouse event); this reads the field of the pinned version, and finds none (so the
 * mouse is not passed on) in a version that moved it (tests/terminal.mjs checks the
 * field).
 */
function mouseService(term: Terminal): MouseStateService | undefined {
  const service = (term as unknown as { _core?: { mouseStateService?: Partial<MouseStateService> } })._core?.mouseStateService;
  return typeof service?.restrictMouseEvent === "function" && typeof service.encodeMouseEvent === "function" && typeof service.isPixelEncoding === "boolean"
    ? (service as MouseStateService)
    : undefined;
}

/** xterm's button and action codes of the reports of each TerminalMouse action: a click is a press and a release. */
const MOUSE_REPORTS: Record<TerminalMouse["action"], ReadonlyArray<{ button: number; action: number }>> = {
  click: [{ button: 0, action: 1 }, { button: 0, action: 0 }],
  move: [{ button: 3, action: 32 }],
  wheelUp: [{ button: 4, action: 0 }],
  wheelDown: [{ button: 4, action: 1 }],
};

/** One run of the program: what it draws on, and what follows its output. */
interface Run {
  term: Terminal;
  pty?: Pty;
  /** Output written to the emulator and not parsed yet (see PAUSE_AT), and whether the program is paused for it. */
  unparsed: number;
  paused: boolean;
  /** When the program started holding its screen (synchronized output), while it holds it. */
  holdingSince?: number;
  holdTimer?: ReturnType<typeof setTimeout>;
  /** Whether the program asked for focus reports, as last parsed. */
  focusReports: boolean;
  listeners: Array<{ dispose(): void }>;
}

export class TerminalSession {
  status: TerminalStatus = { kind: "idle" };
  /** The window title the running program set (OSC 0 / 2), "" for none. */
  title = "";
  /** The current run; a restart makes a new one, so that nothing of the last run reaches it. */
  private run: Run;
  private cols = 80;
  private rows = 24;
  private sized = false;
  /** Whether the panel has the keys (see focus). */
  private focused = false;
  private disposed = false;
  /** Starts of this session, so that a spawn finishing after a newer start or dispose is dropped. */
  private generation = 0;

  constructor(
    readonly config: TerminalConfig,
    private readonly loadPty: PtyLoader,
    private readonly cwd: () => string,
    /** The screen, the title or the status changed. */
    private readonly changed: () => void,
  ) {
    this.run = this.newRun();
  }

  /** The screen of the current run. */
  get term(): Terminal {
    return this.run.term;
  }

  /** The panel's size in cells. The first size starts the program. */
  resize(cols: number, rows: number): void {
    if (cols < 2 || rows < 1 || this.disposed) return;
    if (!this.sized || cols !== this.cols || rows !== this.rows) {
      this.sized = true;
      this.cols = cols;
      this.rows = rows;
      this.run.term.resize(cols, rows);
      try {
        this.run.pty?.resize(cols, rows);
      } catch {
        // The program exited and its exit is not reported yet (node-pty throws then,
        // for about a second on Windows); the exit comes next.
      }
    }
    if (this.status.kind === "idle") void this.start();
  }

  /**
   * Whether the panel should keep the screen it drew last: the program is holding
   * its screen while it updates it (synchronized output), for at most SYNC_TIMEOUT_MS.
   */
  holding(): boolean {
    const since = this.run.holdingSince;
    return this.status.kind === "running" && since !== undefined && Date.now() - since < SYNC_TIMEOUT_MS;
  }

  /** What the other end of the pty asked its terminal for, which decides the bytes of a key. */
  keyModes(): KeyModes {
    const term = this.run.term;
    const modes = term.modes;
    return { applicationCursorKeys: modes.applicationCursorKeysMode, bracketedPaste: modes.bracketedPasteMode, kittyFlags: kittyFlags(term), win32InputMode: modes.win32InputMode };
  }

  /**
   * Whether the panel has the keys. A program that asked for focus reports hears of
   * each change, and where the panel stands when it asks, as a terminal tells it of
   * its window.
   */
  focus(focused: boolean): void {
    if (focused === this.focused) return;
    this.focused = focused;
    this.reportFocus(this.run);
  }

  /**
   * A mouse event in the panel, sent to the running program as it asked for it, and
   * whether it was: not if the program did not ask for the mouse (or asked for it in
   * pixels, which the panel does not know), nor for this kind of event, nor if the
   * reports cannot reach it.
   */
  mouse(event: TerminalMouse): boolean {
    // The run has a pty while its program runs.
    const pty = this.run.pty;
    const service = mouseService(this.run.term);
    if (!pty || !service || service.isPixelEncoding) return false;
    let sent = false;
    for (const codes of MOUSE_REPORTS[event.action]) {
      const xterm: XtermMouseEvent = {
        ...codes,
        col: event.col + 1, row: event.row + 1, x: 0, y: 0,
        ctrl: event.ctrl, alt: event.alt, shift: event.shift,
      };
      // Not reported in the program's mouse tracking (none, when it asked for no mouse).
      if (!service.restrictMouseEvent(xterm)) continue;
      const report = service.encodeMouseEvent(xterm);
      // The legacy encoding has no report past column or row 223, and past 95 has
      // characters past 0x7f, each a byte that is not UTF-8 text.
      if (!report) continue;
      if (!/[^\x00-\x7f]/.test(report)) pty.write(report);
      else if (pty.writeBinary) pty.writeBinary(Buffer.from(report, "latin1"));
      else continue;
      sent = true;
    }
    return sent;
  }

  /** Lines above the screen the panel shows, while it is scrolled back. */
  scrolledBack(): number {
    const buffer = this.run.term.buffer.active;
    return buffer.baseY - buffer.viewportY;
  }

  /**
   * Scroll back (`lines` below 0) or forward through the lines above the screen, and
   * whether there are such lines: none on the alternate screen of a full-screen program.
   */
  scrollBack(lines: number): boolean {
    const term = this.run.term;
    if (term.buffer.active.type !== "normal") return false;
    term.scrollLines(lines);
    return true;
  }

  /** A key or a paste, as Pi's terminal reported it. Enter starts a program that exited or failed; other keys do nothing then. */
  input(data: string): void {
    this.run.term.scrollToBottom();
    if (this.status.kind === "running") {
      const bytes = encodeKey(data, this.keyModes());
      if (bytes) this.run.pty?.write(bytes);
      return;
    }
    if ((this.status.kind === "exited" || this.status.kind === "failed") && matchesKey(data, "enter")) {
      this.endRun();
      this.run = this.newRun();
      this.title = "";
      void this.start();
    }
  }

  /** Kill the program if it runs, and let the screen go. Nothing starts afterwards. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.generation++;
    this.endRun();
  }

  /** A fresh emulator at the panel's size, listened to for this run only. */
  private newRun(): Run {
    const term = new Terminal({
      cols: this.cols, rows: this.rows, scrollback: SCROLLBACK, allowProposedApi: true, vtExtensions: { kittyKeyboard: true, win32InputMode: true },
      // The ConPTY node-pty ships (features/node-pty.ts) is newer than the Windows
      // build from which xterm reflows lines as other terminals do.
      ...(process.platform === "win32" ? { windowsPty: { backend: "conpty" as const, buildNumber: 21376 } } : {}),
    });
    const run: Run = { term, unparsed: 0, paused: false, focusReports: false, listeners: [] };
    run.listeners.push(
      // Answers the program asks its terminal for (cursor position, device attributes).
      term.onData((data) => run.pty?.write(data)),
      term.onWriteParsed(() => {
        const asked = term.modes.sendFocusMode && !run.focusReports;
        run.focusReports = term.modes.sendFocusMode;
        if (asked) this.reportFocus(run);
        if (term.modes.synchronizedOutputMode) {
          // A program updating its screen in one piece is drawn when it is done, or
          // after SYNC_TIMEOUT_MS if it never says so.
          run.holdingSince ??= Date.now();
          run.holdTimer ??= setTimeout(() => {
            run.holdTimer = undefined;
            if (this.run === run) this.changed();
          }, SYNC_TIMEOUT_MS);
          return;
        }
        run.holdingSince = undefined;
        if (run.holdTimer) clearTimeout(run.holdTimer);
        run.holdTimer = undefined;
        if (this.run === run) this.changed();
      }),
      term.onTitleChange((title) => {
        if (this.run !== run) return;
        this.title = title;
        this.changed();
      }),
    );
    return run;
  }

  /** Tell the run's program whether the panel has the keys, if it is the current run and its program asked for focus reports. */
  private reportFocus(run: Run): void {
    if (run === this.run && this.status.kind === "running" && run.term.modes.sendFocusMode) run.pty?.write(this.focused ? "\x1b[I" : "\x1b[O");
  }

  /** Kill the run's program if it runs (its exit is not reported), and let its screen go. */
  private endRun(): void {
    const run = this.run;
    const pty = run.pty;
    run.pty = undefined;
    for (const listener of run.listeners) listener.dispose();
    run.listeners = [];
    if (run.holdTimer) clearTimeout(run.holdTimer);
    run.holdTimer = undefined;
    if (pty) {
      try {
        pty.kill();
      } catch {
        // It may have exited in between.
      }
    }
    run.term.dispose();
  }

  private async start(): Promise<void> {
    if (this.disposed || !this.sized) return;
    const generation = ++this.generation;
    const run = this.run;
    this.status = { kind: "starting" };
    this.changed();
    let pty: Pty;
    try {
      const spawn = await this.loadPty();
      if (generation !== this.generation) return;
      pty = spawn(this.config.command ?? defaultShell(), this.config.args, {
        name: "xterm-256color",
        cols: this.cols,
        rows: this.rows,
        cwd: this.cwd(),
        env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor" },
      });
    } catch (error) {
      if (generation !== this.generation) return;
      this.status = { kind: "failed", message: error instanceof Error ? error.message : String(error) };
      this.changed();
      return;
    }
    if (generation !== this.generation) {
      try {
        pty.kill();
      } catch {
        // It may have exited already.
      }
      return;
    }
    run.pty = pty;
    this.status = { kind: "running" };
    run.listeners.push(
      pty.onData((chunk) => {
        run.unparsed += chunk.length;
        run.term.write(chunk, () => {
          run.unparsed -= chunk.length;
          if (run.paused && run.unparsed < RESUME_AT && run.pty === pty) {
            run.paused = false;
            pty.resume();
          }
        });
        if (!run.paused && run.unparsed > PAUSE_AT) {
          run.paused = true;
          pty.pause();
        }
      }),
      pty.onExit(({ exitCode, signal }) => {
        if (run.pty !== pty) return;
        run.pty = undefined;
        try {
          pty.release?.();
        } catch {
          // What is left is node-pty's; the session goes on without it.
        }
        this.status = signal ? { kind: "exited", code: exitCode, signal } : { kind: "exited", code: exitCode };
        this.changed();
      }),
    );
    this.changed();
  }
}
