/**
 * The programs of the terminal panels (panels/terminal.ts): one TerminalSession
 * (state/terminal.ts) per entry of the config's `terminals`, for this pie-boy
 * instance.
 *
 * A session starts its program when its panel is first drawn, and the program keeps
 * running while the panel is off screen. A panel on screen tells its session whether
 * it has the keys as it draws (panels/terminal.ts); one off screen has not. Every
 * program is killed when the instance shuts down (a session switch or /reload makes a
 * new instance, whose panels start their programs afresh) or Pi exits. What a program
 * draws asks Pi to draw the screen again, at most once per frame, while its panel is
 * on screen.
 *
 * node-pty is loaded the first time a program starts (features/node-pty.ts).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type TerminalConfig, terminalPanelId } from "../config.ts";
import type { PieBoyState } from "../state/core.ts";
import { type PtyLoader, TerminalSession } from "../state/terminal.ts";
import { loadPty } from "./node-pty.ts";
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
  env.onShownChange(() => {
    for (const [name, session] of own) if (!env.shows(terminalPanelId(name))) session.focus(false);
  });

  const stop = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    for (const session of own.values()) session.dispose();
    process.off("exit", stop);
  };
  process.on("exit", stop);
  pi.on("session_shutdown", stop);
}
