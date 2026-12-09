/**
 * A program running in a terminal panel: its pseudo-terminal (node-pty) and the
 * screen it draws, kept by a terminal emulator without a display (@xterm/headless).
 *
 * The emulator's buffer is the screen; the panel draws it (panels/terminal.ts). The
 * program starts the first time the panel has a size (TerminalSession.resize), so a
 * session that is never shown, a subagent's for one, starts nothing. It keeps running
 * while the panel is off screen, and is killed with the pie-boy instance
 * (features/terminals.ts). When it exits, its last screen stays, and Enter in the
 * panel starts it again; Enter also tries again a program that could not start
 * (node-pty missing, no such command).
 *
 * The emulator keeps no lines above the screen: nothing scrolls the panel back.
 */
import { existsSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { matchesKey } from "@earendil-works/pi-tui";
import { Terminal } from "@xterm/headless";
import type { TerminalConfig } from "../config.ts";
import { encodeKey, type KeyModes } from "./terminal-keys.ts";

/** The part of node-pty's IPty a session uses. */
export interface Pty {
  onData(listener: (data: string) => void): { dispose(): void };
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): { dispose(): void };
  write(data: string): void;
  resize(cols: number, rows: number): void;
  pause(): void;
  resume(): void;
  kill(): void;
}

export interface PtyOptions {
  name: string;
  cols: number;
  rows: number;
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Windows: ConPTY from node-pty's own conpty.dll rather than the system's (features/terminals.ts). */
  useConptyDll?: boolean;
}

/** node-pty's spawn. */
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
 * The file to start for a command. On Windows, node-pty looks a bare name up on
 * PATH without PATHEXT, so "lazygit" would not be found where "lazygit.exe" is; a
 * name without a directory is looked up here as cmd.exe looks it up: as it is, then
 * with each extension of PATHEXT. A name with a directory, and every name on other
 * platforms, goes to node-pty as it is.
 */
export function resolveCommand(command: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (platform !== "win32" || isAbsolute(command) || /[\\/]/.test(command)) return command;
  const variable = (name: string) => env[Object.keys(env).find((key) => key.toUpperCase() === name) ?? name] ?? "";
  const extensions = ["", ...variable("PATHEXT").split(";").filter(Boolean)];
  for (const dir of variable("PATH").split(delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      const file = join(dir, command + extension);
      try {
        if (existsSync(file) && statSync(file).isFile()) return file;
      } catch {
        // A directory on PATH that cannot be read is skipped, as cmd.exe skips it.
      }
    }
  }
  throw new Error(`command not found: ${command}`);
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

export class TerminalSession {
  readonly term: Terminal;
  status: TerminalStatus = { kind: "idle" };
  /** The window title the running program set (OSC 0 / 2), "" for none. */
  title = "";
  /** The running program; undefined in every other status. */
  private pty?: Pty;
  /** The running program's listeners. */
  private listeners: Array<{ dispose(): void }> = [];
  /** Output written to the emulator and not parsed yet (see PAUSE_AT), and whether the program is paused for it. */
  private unparsed = 0;
  private paused = false;
  /** When the program started holding its screen (synchronized output), while it holds it. */
  private holdingSince?: number;
  private holdTimer?: ReturnType<typeof setTimeout>;
  private cols = 0;
  private rows = 0;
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
    this.term = new Terminal({ cols: 80, rows: 24, scrollback: 0, allowProposedApi: true, vtExtensions: { kittyKeyboard: true } });
    // Answers the program asks its terminal for (cursor position, device attributes).
    this.term.onData((data) => this.pty?.write(data));
    this.term.onWriteParsed(() => {
      if (this.term.modes.synchronizedOutputMode) {
        // A program updating its screen in one piece is drawn when it is done, or
        // after SYNC_TIMEOUT_MS if it never says so.
        this.holdingSince ??= Date.now();
        this.holdTimer ??= setTimeout(() => {
          this.holdTimer = undefined;
          this.changed();
        }, SYNC_TIMEOUT_MS);
        return;
      }
      this.release();
      this.changed();
    });
    this.term.onTitleChange((title) => {
      this.title = title;
      this.changed();
    });
  }

  /** The panel's size in cells. The first size starts the program. */
  resize(cols: number, rows: number): void {
    if (cols < 2 || rows < 1 || this.disposed) return;
    if (cols !== this.cols || rows !== this.rows) {
      this.cols = cols;
      this.rows = rows;
      this.term.resize(cols, rows);
      try {
        this.pty?.resize(cols, rows);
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
    return this.status.kind === "running" && this.holdingSince !== undefined && Date.now() - this.holdingSince < SYNC_TIMEOUT_MS;
  }

  /** What the program asked its terminal for, which decides the bytes of a key. */
  keyModes(): KeyModes {
    const modes = this.term.modes;
    return { applicationCursorKeys: modes.applicationCursorKeysMode, bracketedPaste: modes.bracketedPasteMode, kittyFlags: kittyFlags(this.term) };
  }

  /** A key or a paste, as Pi's terminal reported it. Enter starts a program that exited or failed; other keys do nothing then. */
  input(data: string): void {
    if (this.status.kind === "running") {
      const bytes = encodeKey(data, this.keyModes());
      if (bytes) this.pty?.write(bytes);
      return;
    }
    if ((this.status.kind === "exited" || this.status.kind === "failed") && matchesKey(data, "enter")) {
      this.term.reset();
      this.title = "";
      void this.start();
    }
  }

  /** Kill the program if it runs, and let the screen go. Nothing starts afterwards. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.generation++;
    this.stop();
    this.release();
    this.term.dispose();
  }

  private async start(): Promise<void> {
    if (this.disposed || this.cols < 2) return;
    const generation = ++this.generation;
    this.status = { kind: "starting" };
    this.changed();
    let pty: Pty;
    try {
      const spawn = await this.loadPty();
      if (generation !== this.generation) return;
      pty = spawn(this.config.command, this.config.args, {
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
      pty.kill();
      return;
    }
    this.pty = pty;
    this.unparsed = 0;
    this.paused = false;
    this.status = { kind: "running" };
    this.listeners = [
      pty.onData((chunk) => {
        this.unparsed += chunk.length;
        this.term.write(chunk, () => {
          this.unparsed -= chunk.length;
          if (this.paused && this.unparsed < RESUME_AT && this.pty === pty) {
            this.paused = false;
            pty.resume();
          }
        });
        if (!this.paused && this.unparsed > PAUSE_AT) {
          this.paused = true;
          pty.pause();
        }
      }),
      pty.onExit(({ exitCode, signal }) => {
        if (this.pty !== pty) return;
        this.pty = undefined;
        this.unlisten();
        this.status = signal ? { kind: "exited", code: exitCode, signal } : { kind: "exited", code: exitCode };
        this.changed();
      }),
    ];
    this.changed();
  }

  /** Kill the running program; its exit is not reported. */
  private stop(): void {
    const pty = this.pty;
    this.pty = undefined;
    this.unlisten();
    if (!pty) return;
    try {
      pty.kill();
    } catch {
      // It may have exited in between.
    }
  }

  /** The program no longer holds its screen. */
  private release(): void {
    this.holdingSince = undefined;
    if (this.holdTimer) clearTimeout(this.holdTimer);
    this.holdTimer = undefined;
  }

  private unlisten(): void {
    for (const listener of this.listeners) listener.dispose();
    this.listeners = [];
  }
}
