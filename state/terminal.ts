/**
 * A program running in a terminal panel: its pseudo-terminal (node-pty) and the
 * screen it draws, kept by a terminal emulator without a display (@xterm/headless).
 *
 * The emulator's buffer is the screen; the panel draws it (panels/terminal.ts). The
 * program starts the first time the panel has a size (TerminalSession.resize), so a
 * session that is never shown, a subagent's for one, starts nothing. It keeps running
 * while the panel is off screen, and is killed with the pie-boy instance
 * (features/terminals.ts). When it exits, its last screen stays and Enter starts it
 * again; when it cannot start (node-pty missing, no such command), Enter tries again.
 */
import { existsSync, statSync } from "node:fs";
import { delimiter, extname, isAbsolute, join } from "node:path";
import { Terminal } from "@xterm/headless";
import type { TerminalConfig } from "../config.ts";
import { encodeKey, type KeyModes } from "./terminal-keys.ts";

/** The part of node-pty's IPty a session uses. */
export interface Pty {
  readonly pid: number;
  onData(listener: (data: string) => void): { dispose(): void };
  onExit(listener: (event: { exitCode: number }) => void): { dispose(): void };
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

/** node-pty's spawn, or why it could not be loaded. */
export type PtySpawn = (file: string, args: string[], options: { name: string; cols: number; rows: number; cwd: string; env: NodeJS.ProcessEnv }) => Pty;
export type PtyLoader = () => Promise<PtySpawn>;

export type TerminalStatus =
  | { kind: "idle" }
  | { kind: "starting" }
  | { kind: "running" }
  | { kind: "exited"; code: number }
  | { kind: "failed"; message: string };

/**
 * The file to start for a command. On Windows, node-pty looks a bare name up on
 * PATH without PATHEXT, so "lazygit" would not be found where "lazygit.exe" is; a
 * name without a directory is looked up here as cmd.exe would, extensions from
 * PATHEXT included. A name with a directory, and every name elsewhere, goes to
 * node-pty as it is.
 */
export function resolveCommand(command: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (platform !== "win32" || isAbsolute(command) || /[\\/]/.test(command)) return command;
  const variable = (name: string) => env[Object.keys(env).find((key) => key.toUpperCase() === name) ?? name] ?? "";
  const extensions = extname(command) ? [""] : ["", ...variable("PATHEXT").split(";").filter(Boolean)];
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

/** Lines a session keeps above the screen; a full-screen program draws on the alternate screen, which has none. */
const SCROLLBACK = 1000;

/**
 * Kitty keyboard flags the program set. @xterm/headless tracks them but does not
 * expose them; this reads the field of the pinned version, and finds none (so the
 * keys go in the legacy form) in a version that moved it.
 */
function kittyFlags(term: Terminal): number {
  const flags = (term as unknown as { _core?: { coreService?: { kittyKeyboard?: { flags?: unknown } } } })._core?.coreService?.kittyKeyboard?.flags;
  return typeof flags === "number" ? flags : 0;
}

/** Whether a process is still there. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export class TerminalSession {
  readonly term: Terminal;
  status: TerminalStatus = { kind: "idle" };
  /** The window title the program set (OSC 0 / 2), "" for none. */
  title = "";
  private pty?: Pty;
  /** The running program's listeners. */
  private listeners: Array<{ dispose(): void }> = [];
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
    this.term = new Terminal({ cols: 80, rows: 24, scrollback: SCROLLBACK, allowProposedApi: true, vtExtensions: { kittyKeyboard: true } });
    // Answers the program asks its terminal for (cursor position, device attributes).
    this.term.onData((data) => this.pty?.write(data));
    this.term.onWriteParsed(() => {
      // A program updating the screen in one piece (synchronized output) is drawn when it is done.
      if (!this.term.modes.synchronizedOutputMode) this.changed();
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
      this.pty?.resize(cols, rows);
    }
    if (this.status.kind === "idle") void this.start();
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
    if ((this.status.kind === "exited" || this.status.kind === "failed") && (data === "\r" || encodeKey(data, { applicationCursorKeys: false, bracketedPaste: false, kittyFlags: 0 }) === "\r")) {
      this.term.reset();
      void this.start();
    }
  }

  /** Kill the program if it runs, and let the screen go. Nothing starts afterwards. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.generation++;
    this.stop();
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
    this.status = { kind: "running" };
    this.listeners = [
      pty.onData((chunk) => this.term.write(chunk)),
      pty.onExit(({ exitCode }) => {
        if (this.pty !== pty) return;
        this.pty = undefined;
        this.unlisten();
        this.status = { kind: "exited", code: exitCode };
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
    // On Windows node-pty's kill forks a helper that lists the processes of the
    // program's console, with Pi's stdio; when the program has exited already (its
    // exit not yet reported), the helper fails and writes over Pi's screen.
    if (process.platform === "win32" && !alive(pty.pid)) return;
    try {
      pty.kill();
    } catch {
      // It may have exited in between.
    }
  }

  private unlisten(): void {
    for (const listener of this.listeners) listener.dispose();
    this.listeners = [];
  }
}




