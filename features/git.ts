/** STATUS reads git's line counts while shown, after edits and at the end of a run. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { PieBoyState, Versioned } from "../state/core.ts";
import { type GitLines, readLineCounts } from "../state/git.ts";
import type { FeatureEnv } from "./env.ts";
import { VITALS_PANEL } from "./vitals.ts";

interface GitData extends Versioned {
  lines?: GitLines;
}

const EDIT_TOOLS = new Set(["edit", "write", "bash"]);
const GIT_REFRESH_MS = 5000;
const collected = new WeakMap<PieBoyState, GitData>();
const NONE: Readonly<GitData> = Object.freeze({ version: 0 });

export function gitData(state: PieBoyState): Readonly<GitData> {
  return collected.get(state) ?? NONE;
}

export function setupGit(pi: ExtensionAPI, env: FeatureEnv): void {
  const data: GitData = { version: 0 };
  collected.set(env.state, data);
  const abort = new AbortController();
  let timer: ReturnType<typeof setInterval> | undefined;
  let busy = false;
  let again = false;

  const refresh = async () => {
    const ctx = env.context();
    if (!ctx || !env.shows(VITALS_PANEL) || abort.signal.aborted) return;
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    try {
      do {
        again = false;
        const lines = await readLineCounts(pi, ctx.cwd, abort.signal);
        if (abort.signal.aborted) return;
        data.lines = lines;
      } while (again && env.shows(VITALS_PANEL));
    } catch {
      // As before, keep the last counts if the command could not run.
    } finally {
      busy = false;
      env.changed(data);
    }
  };

  env.onShownChange(() => void refresh());

  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui" || !ctx.hasUI || timer) return;
    timer = setInterval(() => void refresh(), GIT_REFRESH_MS);
    timer.unref?.();
  });

  pi.on("agent_end", () => void refresh());

  pi.on("tool_execution_end", (event) => {
    if (EDIT_TOOLS.has(event.toolName)) void refresh();
  });

  pi.on("session_shutdown", () => {
    if (timer) clearInterval(timer);
    timer = undefined;
    abort.abort();
  });
}
