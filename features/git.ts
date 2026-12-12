/**
 * DATA › GIT: the working tree's changes, their diff and the recent history, read
 * from git while a git panel is on screen; and the line counts of STATUS's DIFF
 * card, read alone while STATUS is on screen.
 *
 * A shown git panel or STATUS re-reads git every GIT_REFRESH_MS, so that edits made
 * outside Pi show up, and right away when the agent finishes, after a tool that may
 * edit files, and when a page with one of them is opened. Opening a git page also
 * reads the history again; the other reads keep it.
 *
 * A re-read takes the changed files and their line counts, not their diffs: a panel
 * asks for the diffs of the files on screen (wantDiffs), and those are read, at most
 * once for each re-read and only when what they depend on changed. A diff read is parsed in turns before
 * it is shown, and a long one is made into parts for the panel's width when asked
 * (wantParts), so that Pi does not stop on a diff of a million lines. Until then the
 * panel draws the diff read before. The history reads LOG_PAGE commits, and LOG_PAGE
 * more each time its end is on screen (moreLog).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type PieBoyState, sanitize } from "../state/core.ts";
import { type GitData, type GitDiffFile, LOG_PAGE, pickGitFile as pick, readDiffs, readGit, readLineCounts, setGit } from "../state/git.ts";
import { type ParsedDiff, prepareDiff, prepareParts, splitAt } from "../split-diff.ts";
import type { FeatureEnv } from "./env.ts";
import { VITALS_PANEL } from "./vitals.ts";

/** The ids of the panels that show git. */
export const GIT_PANEL = "git";
export const GIT_FILES_PANEL = "gitfiles";
export const GIT_DIFF_PANEL = "gitdiff";
export const GIT_LOG_PANEL = "gitlog";
const GIT_PANELS = [GIT_PANEL, GIT_FILES_PANEL, GIT_DIFF_PANEL, GIT_LOG_PANEL];
/** Tools that may change the working tree. */
const EDIT_TOOLS = new Set(["edit", "write", "bash"]);
/** How often a shown git panel re-reads git, so that edits made outside Pi show up. */
const GIT_REFRESH_MS = 5000;

/** Each pie-boy instance's git data, by its PieBoyState (see FeatureEnv). */
const collected = new WeakMap<PieBoyState, GitData>();

/** Before setupGit: nothing read. Never changed. */
const NONE: Readonly<GitData> = Object.freeze({ git: { files: [] }, diffs: new Map(), logCommits: LOG_PAGE, version: 0 });

/** The last snapshot, the picked file and the line counts. */
export function gitData(state: PieBoyState): Readonly<GitData> {
  return collected.get(state) ?? NONE;
}

/** Show the diff of one file (by its gitPath), or of every file (`undefined`). */
export function pickGitFile(state: PieBoyState, gitPath: string | undefined): void {
  const data = collected.get(state);
  if (data) pick(data, gitPath);
}

/** What each instance needs to read diffs when a panel asks. */
const readers = new WeakMap<
  PieBoyState,
  { want: (paths: readonly string[]) => void; parts: (diff: ParsedDiff, width: number) => void; moreLog: () => void }
>();

/** Read the diffs of these files (gitPaths), those not read for the current snapshot; a panel asks for the files on screen. */
export function wantDiffs(state: PieBoyState, paths: readonly string[]): void {
  readers.get(state)?.want(paths);
}

/** Make the parts of a long diff for a panel width (split-diff.ts readyParts gives none until then). */
export function wantParts(state: PieBoyState, diff: ParsedDiff, width: number): void {
  readers.get(state)?.parts(diff, width);
}

/** Read LOG_PAGE more commits of the history, when there are more; HISTORY asks when it is drawn to its end. */
export function moreLog(state: PieBoyState): void {
  readers.get(state)?.moreLog();
}

export function setupGit(pi: ExtensionAPI, env: FeatureEnv): void {
  const data: GitData = { git: { files: [] }, diffs: new Map(), logCommits: LOG_PAGE, version: 0 };
  collected.set(env.state, data);
  /** The paths asked for and not read yet for the current snapshot. */
  const wanted = new Set<string>();
  /** The ways (two panes or not) each long diff is being made into parts, or was. */
  const making = new WeakMap<ParsedDiff, Set<boolean>>();
  let reading = false;
  const readWanted = async () => {
    if (reading) return;
    reading = true;
    try {
      while (wanted.size) {
        const ctx = env.context();
        const snapshot = data.git;
        if (!ctx || abort.signal.aborted) return;
        const files = snapshot.files.filter((file) => wanted.has(file.gitPath));
        wanted.clear();
        if (!files.length) continue;
        const kept = new Map<string, GitDiffFile>();
        for (const [path, entry] of data.diffs) kept.set(path, entry.file);
        const read = await readDiffs(pi, ctx.cwd, abort.signal, snapshot, files, kept);
        for (const file of read) await prepareDiff(file);
        if (abort.signal.aborted) return;
        // A diff read for a snapshot replaced meanwhile is kept, to draw until it is read again.
        for (const file of read) data.diffs.set(file.gitPath, { file, at: snapshot.updatedAt });
        env.changed(data);
      }
    } catch {
      // Git could not be run; the next re-read tells why.
    } finally {
      reading = false;
    }
  };
  readers.set(env.state, {
    want: (paths) => {
      for (const path of paths) {
        const entry = data.diffs.get(path);
        if (!entry || entry.at !== data.git.updatedAt) wanted.add(path);
      }
      if (wanted.size) setImmediate(() => void readWanted());
    },
    parts: (diff, width) => {
      const key = splitAt(diff, width);
      let ways = making.get(diff);
      if (ways?.has(key)) return;
      if (!ways) making.set(diff, (ways = new Set()));
      ways.add(key);
      void prepareParts(diff, width).then(() => env.changed(data));
    },
    moreLog: () => {
      if (!data.git.logMore || data.git.logCommits !== data.logCommits) return;
      data.logCommits += LOG_PAGE;
      void refresh();
    },
  });
  const abort = new AbortController();
  let timer: ReturnType<typeof setInterval> | undefined;
  let busy = false;
  let again = false;
  /** The next read also reads the history (a git page was just opened). */
  let freshLog = true;

  const showsGit = () => GIT_PANELS.some((id) => env.shows(id));
  // STATUS: its DIFF card shows the line counts.
  const showsCounts = () => env.shows(VITALS_PANEL);

  /** Re-read git while a git panel or STATUS is shown: what each of them shows. */
  const refresh = async () => {
    const ctx = env.context();
    if (!ctx || !(showsGit() || showsCounts())) return;
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    try {
      do {
        again = false;
        if (showsGit()) {
          const fresh = freshLog;
          freshLog = false;
          const snapshot = await readGit(pi, ctx.cwd, abort.signal, data.git, fresh, data.logCommits);
          if (abort.signal.aborted) return;
          setGit(data, snapshot);
        }
        if (showsCounts()) {
          const lines = await readLineCounts(pi, ctx.cwd, abort.signal);
          if (abort.signal.aborted) return;
          data.lines = lines;
        }
        // A refresh asked for while this one ran is dropped once neither is shown.
      } while (again && (showsGit() || showsCounts()));
    } catch (error) {
      if (abort.signal.aborted) return;
      const message = sanitize(error instanceof Error ? error.message : String(error));
      setGit(data, { files: [], error: message, updatedAt: Date.now() });
    } finally {
      busy = false;
      env.changed(data);
    }
  };

  env.onShownChange(() => {
    // Opening a git page reads the history again.
    freshLog = true;
    void refresh();
  });

  pi.on("session_start", (_event, ctx) => {
    // The timer runs only for a session on screen; it reads git only while a git
    // panel or STATUS is shown at the current width, which the width alone can change.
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
