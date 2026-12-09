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
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { TerminalConfig } from "../config.ts";
import type { PieBoyState } from "../state/core.ts";
import { type PtySpawn, resolveCommand, TerminalSession } from "../state/terminal.ts";
import type { FeatureEnv } from "./env.ts";

/** The panel id of the terminal named `name` in the config. */
export function terminalPanelId(name: string): string {
  return "term:" + name;
}

/** Each pie-boy instance's sessions by terminal name, by its PieBoyState (see FeatureEnv). */
const sessions = new WeakMap<PieBoyState, ReadonlyMap<string, TerminalSession>>();

export function terminalSession(state: PieBoyState, name: string): TerminalSession | undefined {
  return sessions.get(state)?.get(name);
}

/** Time between two draws a program asks for: a frame at 60 Hz. */
const FRAME_MS = 1000 / 60;

let spawnPromise: Promise<PtySpawn> | undefined;

/** node-pty's spawn, finding a bare command on PATH as resolveCommand does. A failed load is tried again by the next start. */
function loadPty(): Promise<PtySpawn> {
  spawnPromise ??= import("node-pty").then(
    (module) => {
      const pty = (module as { spawn?: PtySpawn; default?: { spawn?: PtySpawn } });
      const spawn = pty.spawn ?? pty.default?.spawn;
      if (!spawn) throw new Error("node-pty has no spawn");
      return (file, args, options) => spawn(resolveCommand(file), args, options);
    },
    (error: unknown) => {
      spawnPromise = undefined;
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`node-pty is not available (${reason.split("\n")[0]})`);
    },
  );
  return spawnPromise;
}

export function setupTerminals(pi: ExtensionAPI, env: FeatureEnv, terminals: Readonly<Record<string, TerminalConfig>>): void {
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
    own.set(name, new TerminalSession(config, loadPty, cwd, () => {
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



