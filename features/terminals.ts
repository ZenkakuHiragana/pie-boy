/**
 * The programs of the terminal panels (panels/terminal.ts): one TerminalSession
 * (state/terminal.ts) per entry of the config's `terminals`, for this pie-boy
 * instance.
 *
 * A session starts its program when its panel is first drawn, and the program keeps
 * running while the panel is off screen. Every program is killed when the instance
 * shuts down (a session switch or /reload makes a new instance, whose panels start
 * their programs afresh) or Pi exits. What a program draws asks Pi to draw the screen
 * again, at most once per frame, while its panel is on screen.
 *
 * node-pty is an optional native dependency, loaded the first time a program starts;
 * when it cannot be loaded, each panel says why, and pie-boy goes on without it.
 */
import childProcess from "node:child_process";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type TerminalConfig, terminalPanelId } from "../config.ts";
import type { PieBoyState } from "../state/core.ts";
import { type PtyLoader, type PtySpawn, resolveCommand, TerminalSession } from "../state/terminal.ts";
import type { FeatureEnv } from "./env.ts";

/** Each pie-boy instance's sessions by terminal name, by its PieBoyState (see FeatureEnv). */
const sessions = new WeakMap<PieBoyState, ReadonlyMap<string, TerminalSession>>();

export function terminalSession(state: PieBoyState, name: string): TerminalSession | undefined {
  return sessions.get(state)?.get(name);
}

/**
 * Time between two draws the programs ask for: a frame at 60 Hz, the rate the
 * shell's redrawAt keeps, which features do not get (FeatureEnv has requestRender only).
 */
const FRAME_MS = 1000 / 60;

/**
 * Call node-pty's kill with the helper it forks on Windows kept off Pi's terminal.
 * To kill the program's whole console, node-pty 1.1.0 forks a helper
 * (conpty_console_list_agent) with child_process.fork and Pi's stdio, then closes the
 * console at once; the helper then fails to attach to it and writes an error and a
 * stack trace over Pi's screen. fork is looked up on the module when kill calls it,
 * so for the length of the call it forks with its own pipes (silent). node-pty's
 * own ConPTY (useConptyDll) has no helper, but a write after the program exits
 * fails there with an error nothing listens to, which ends Pi.
 */
function quietKill(kill: () => void): void {
  const fork = childProcess.fork;
  childProcess.fork = ((modulePath: string, args?: readonly string[], options?: childProcess.ForkOptions) =>
    fork(modulePath, args ?? [], { ...options, silent: true })) as typeof childProcess.fork;
  try {
    kill();
  } finally {
    childProcess.fork = fork;
  }
}

/** node-pty's spawn as the sessions use it: a bare command found on PATH as resolveCommand finds it, and on Windows quietKill for kill. */
export function sessionSpawn(spawn: PtySpawn, platform: NodeJS.Platform = process.platform): PtySpawn {
  return (file, args, options) => {
    const pty = spawn(resolveCommand(file, process.env, platform), args, options);
    if (platform !== "win32") return pty;
    const kill = pty.kill.bind(pty);
    return Object.assign(pty, { kill: () => quietKill(kill) });
  };
}

let spawnPromise: Promise<PtySpawn> | undefined;

/** node-pty's spawn (see sessionSpawn). A failed load is tried again by the next start. */
function loadPty(): Promise<PtySpawn> {
  spawnPromise ??= import("node-pty").then(
    (module) => {
      const pty = module as { spawn?: PtySpawn; default?: { spawn?: PtySpawn } };
      const spawn = pty.spawn ?? pty.default?.spawn;
      if (!spawn) throw new Error("node-pty has no spawn");
      return sessionSpawn(spawn);
    },
    (error: unknown) => {
      spawnPromise = undefined;
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`node-pty is not available (${reason.split("\n")[0]})`);
    },
  );
  return spawnPromise;
}

/** `load`: node-pty's spawn; tests give another. */
export function setupTerminals(pi: ExtensionAPI, env: FeatureEnv, terminals: Readonly<Record<string, TerminalConfig>>, load: PtyLoader = loadPty): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const drawSoon = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      env.requestRender();
    }, FRAME_MS);
    timer.unref?.();
  };
  const cwd = () => env.context()?.cwd ?? process.cwd();
  const own = new Map<string, TerminalSession>();
  for (const [name, config] of Object.entries(terminals)) {
    const id = terminalPanelId(name);
    own.set(name, new TerminalSession(config, load, cwd, () => {
      if (env.shows(id)) drawSoon();
    }));
  }
  sessions.set(env.state, own);

  const stop = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    for (const session of own.values()) session.dispose();
    process.off("exit", stop);
  };
  process.on("exit", stop);
  pi.on("session_shutdown", stop);
}
