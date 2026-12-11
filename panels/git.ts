/**
 * DATA's GIT panels: the file list, the diff, both in one panel, and the history.
 *
 * Each is an ItemList, drawn item by item as it comes on screen: a file of the list, a part of a diff
 * (split-diff.ts), a line of the history. A diff is read when one of its parts, or the
 * line saying it is being read, is drawn (wantDiffs); the history reads more commits
 * when its last line is drawn (moreLog).
 */
import { truncateToWidth } from "@earendil-works/pi-tui";
import { framed, type SizedView } from "../screen/frame.ts";
import { ItemList } from "../screen/item-list.ts";
import { type DiffPart, diffParts, drawDiffPart, parseDiff } from "../split-diff.ts";
import { GIT_DIFF_PANEL, GIT_FILES_PANEL, GIT_LOG_PANEL, GIT_PANEL, gitData, moreLog, pickGitFile, wantDiffs } from "../features/git.ts";
import type { GitFile } from "../state/git.ts";
import { Selection, withCursor } from "./common.ts";
import { type PanelEnv, registerPanel } from "./registry.ts";

/** An item of a git panel. */
type GitItem =
  | { kind: "all" }
  | { kind: "file"; file: GitFile }
  | { kind: "note"; text: string; color: "dim" | "error" }
  | { kind: "gap"; key: string }
  | { kind: "reading"; file: GitFile }
  | { kind: "part"; file: GitFile; part: DiffPart };

function itemKey(item: GitItem): unknown {
  switch (item.kind) {
    case "all":
      return "all";
    case "file":
      return `file:${item.file.gitPath}`;
    case "note":
      return `note:${item.text}`;
    case "gap":
      return item.key;
    case "reading":
      return `reading:${item.file.gitPath}`;
    case "part":
      return item.part;
  }
}

/**
 * The items of a git panel and how to draw them: `list` with the file list (ALL, then
 * the changed files, the selection's items in the same order), `diff` with the diff of
 * the picked file or of every file. Made again when the git data or the width changes.
 */
function gitItems(env: PanelEnv, options: { list: boolean; diff: boolean }) {
  let made: { version: number; width: number; items: GitItem[] } | undefined;
  /** The files whose diffs this frame drew (or drew as being read). */
  let drawn = new Set<string>();
  /** The lines of each part drawn, at the width drawn: highlighting a line costs, and frames come several times a second. */
  let partLines = new WeakMap<DiffPart, { width: number; lines: string[] }>();

  const items = (width: number): GitItem[] => {
    const data = gitData(env.state);
    if (made && made.version === data.version && made.width === width) return made.items;
    const { git, gitPick } = data;
    const out: GitItem[] = [];
    if (git.error) out.push({ kind: "note", text: git.error, color: "error" });
    else if (!git.updatedAt) out.push({ kind: "note", text: "-- scanning --", color: "dim" });
    else {
      if (options.list) {
        out.push({ kind: "all" });
        for (const file of git.files) out.push({ kind: "file", file });
        if (!git.files.length) out.push({ kind: "note", text: "-- working tree clean --", color: "dim" });
      }
      if (git.diffError) out.push({ kind: "note", text: `diff unavailable: ${git.diffError}`, color: "error" });
      else if (options.diff) {
        const files = gitPick === undefined ? git.files : git.files.filter((file) => file.gitPath === gitPick);
        if (!files.length && !options.list) out.push({ kind: "note", text: "-- no diff --", color: "dim" });
        for (const [index, file] of files.entries()) {
          if (index > 0 || options.list) out.push({ kind: "gap", key: `gap:${file.gitPath}` });
          const entry = data.diffs.get(file.gitPath);
          if (!entry) {
            out.push({ kind: "reading", file });
            continue;
          }
          for (const part of diffParts(parseDiff(entry.file), width)) out.push({ kind: "part", file, part });
        }
      }
    }
    made = { version: data.version, width, items: out };
    return out;
  };

  const draw = (item: GitItem, width: number): readonly string[] => {
    const t = env.theme();
    switch (item.kind) {
      case "all": {
        const git = gitData(env.state).git;
        const all = gitData(env.state).gitPick === undefined ? t.fg("accent", "◆") : " ";
        return [truncateToWidth(`${all}${t.fg("text", t.bold("ALL"))} ${t.fg("muted", `${git.files.length} file(s)`)}`, width)];
      }
      case "file":
        return [truncateToWidth(gitFileLine(env, item.file), width)];
      case "note":
        return [truncateToWidth(t.fg(item.color, ` ${item.text}`), width)];
      case "gap":
        return [""];
      case "reading":
        drawn.add(item.file.gitPath);
        return [truncateToWidth(` ${t.fg("accent", t.bold(item.file.path))} ${t.fg("dim", "reading…")}`, width)];
      case "part": {
        drawn.add(item.file.gitPath);
        const kept = partLines.get(item.part);
        if (kept?.width === width) return kept.lines;
        const lines = drawDiffPart(item.part, width, t);
        partLines.set(item.part, { width, lines });
        return lines;
      }
    }
  };

  return {
    items,
    draw,
    /** A frame begins. */
    begin: () => {
      drawn = new Set();
    },
    /** A frame was drawn: read the diffs it drew that are not read for the current snapshot. */
    end: () => {
      if (drawn.size) wantDiffs(env.state, [...drawn]);
    },
    // Pi invalidates on a theme change.
    invalidate: () => {
      made = undefined;
      partLines = new WeakMap();
    },
  };
}

function registerList(id: string, options: { diff: boolean; besideDiff: boolean }): void {
  registerPanel(id, (env) => {
    const selection = gitSelection(env, options.besideDiff);
    const git = gitItems(env, { list: true, diff: options.diff });
    let width = 1;
    const fileCount = () => gitData(env.state).git.files.length;
    const list = new ItemList<GitItem>({
      items: () => git.items(width),
      // One column for the cursor.
      draw: (item) => git.draw(item, width),
      follow: "start",
      theme: env.theme,
      key: itemKey,
      begin: (frameWidth) => {
        width = Math.max(1, frameWidth - 1);
        selection.reset();
        git.begin();
      },
      // ALL and the files are the selection's items, in its order.
      placed: (index, top, height) => {
        if (index <= fileCount()) selection.place(index, top, height);
      },
      decorate: (rows) => {
        git.end();
        return withCursor(env, selection, id, rows);
      },
      click: (index) => {
        if (index > fileCount()) return;
        selection.pick(index);
        selection.activate();
      },
      invalidate: git.invalidate,
    });
    const panel = framed(env.theme, () => gitTitle(env), list, "sized", () => env.focused(id));
    list.sized = panel.scroll as SizedView;
    selection.items = list as ItemList<unknown>;
    return { ...panel, list: selection };
  });
}

registerList(GIT_PANEL, { diff: true, besideDiff: false });
registerList(GIT_FILES_PANEL, { diff: false, besideDiff: true });

registerPanel(GIT_DIFF_PANEL, (env) => {
  const git = gitItems(env, { list: false, diff: true });
  let width = 1;
  let pick: string | undefined;
  const list: ItemList<GitItem> = new ItemList<GitItem>({
    items: () => git.items(width),
    draw: (item) => git.draw(item, width),
    follow: "start",
    theme: env.theme,
    key: itemKey,
    begin: (frameWidth) => {
      width = frameWidth;
      git.begin();
      // Another file picked: its diff from its start.
      const picked = gitData(env.state).gitPick;
      if (picked !== pick) list.scrollToStart();
      pick = picked;
    },
    decorate: (rows) => {
      git.end();
      return rows;
    },
    invalidate: git.invalidate,
  });
  const panel = framed(
    env.theme,
    () => {
      const { git: snapshot, gitPick } = gitData(env.state);
      return `DIFF  ${gitPick === undefined ? "ALL" : (snapshot.files.find((file) => file.gitPath === gitPick)?.path ?? "")}`;
    },
    list,
    "sized",
    () => env.focused(GIT_DIFF_PANEL),
  );
  list.sized = panel.scroll as SizedView;
  return { ...panel, scroll: list };
});

registerPanel(GIT_LOG_PANEL, (env) => {
  const list = new ItemList<string>({
    items: () => {
      const git = gitData(env.state).git;
      if (git.logError) return [];
      return git.log ?? [];
    },
    draw: (line, index, width) => {
      // The last commit read is on screen: read more, when there are.
      if (index === (gitData(env.state).git.log?.length ?? 0) - 1) moreLog(env.state);
      return [truncateToWidth(logLine(env, line), width)];
    },
    empty: (width) => {
      const t = env.theme();
      const git = gitData(env.state).git;
      if (git.logError) return [truncateToWidth(t.fg("error", ` ${git.logError}`), width)];
      return [t.fg("dim", git.updatedAt ? " -- no commits --" : " -- scanning --")];
    },
    follow: "start",
    theme: env.theme,
  });
  const panel = framed(env.theme, () => "HISTORY", list, "sized", () => env.focused(GIT_LOG_PANEL));
  list.sized = panel.scroll as SizedView;
  return { ...panel, scroll: list };
});

/**
 * Selection over the file list: ALL, then the changed files, keyed as the diff panel
 * picks them (a file by its gitPath, ALL by undefined). Enter shows the diff of the
 * selected file, or of every file on ALL. `besideDiff`: the file list beside the diff
 * panel, whose selection is the file the diff panel shows.
 */
function gitSelection(env: PanelEnv, besideDiff = false): Selection {
  return new Selection(
    () => [undefined, ...gitData(env.state).git.files.map((file) => file.gitPath)],
    (index) => pickGitFile(env.state, index === 0 ? undefined : gitData(env.state).git.files[index - 1]?.gitPath),
    besideDiff ? () => gitData(env.state).gitPick : undefined,
  );
}

function gitTitle(env: PanelEnv): string {
  const git = gitData(env.state).git;
  const branch = git.branch?.split("...")[0];
  return branch ? `GIT  ${branch}  ±${git.files.length}` : "GIT";
}

function gitFileLine(env: PanelEnv, file: GitFile): string {
  const t = env.theme();
  const code = file.status;
  const color = code.includes("D") ? "error" : code === "??" || code.includes("A") ? "success" : "warning";
  // An untracked file's lines are counted once its contents are read.
  const added = file.added ?? gitData(env.state).diffs.get(file.gitPath)?.file.added;
  const counts =
    added === undefined && file.removed === undefined
      ? ""
      : ` ${t.fg("success", `+${added ?? "-"}`)} ${t.fg("error", `-${file.removed ?? "-"}`)}`;
  const picked = gitData(env.state).gitPick === file.gitPath ? t.fg("accent", "◆") : " ";
  return `${picked}${t.fg(color, code.replace(/ /g, "·"))} ${t.fg("text", file.path)}${counts}`;
}

/** One line of `git log --graph --oneline --decorate`: the graph, the hash, the refs, the subject. */
const LOG_LINE = /^([^0-9a-f]*?)([0-9a-f]{7,40})( \([^)]*\))?(.*)$/;

/** A line of `git log --graph` with the graph dim and the hash and the refs coloured. */
function logLine(env: PanelEnv, line: string): string {
  const t = env.theme();
  const match = LOG_LINE.exec(line);
  if (!match) return ` ${t.fg("borderMuted", line)}`;
  const [, graph, hash, refs, subject] = match;
  return ` ${t.fg("borderMuted", graph ?? "")}${t.fg("warning", hash!)}${refs ? t.fg("success", refs) : ""}${t.fg("text", subject ?? "")}`;
}
