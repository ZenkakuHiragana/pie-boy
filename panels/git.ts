/**
 * DATA's GIT panels: the file list, the diff, both in one panel, and the history.
 *
 * Each is an ItemList, drawn item by item as it comes on screen: a file of the list, a part of a diff
 * (split-diff.ts), a line of the history. A diff is read when one of its parts, or the
 * line saying it is being read, is on screen (wantDiffs); the history reads more
 * commits when its last line is on screen (moreLog).
 */
import { truncateToWidth } from "@earendil-works/pi-tui";
import { ItemList } from "../screen/item-list.ts";
import { type DiffPart, drawDiffPart, parseDiff, readyParts } from "../split-diff.ts";
import { GIT_DIFF_PANEL, GIT_FILES_PANEL, GIT_LOG_PANEL, GIT_PANEL, gitData, moreLog, pickGitFile, wantDiffs, wantParts } from "../features/git.ts";
import type { GitFile } from "../state/git.ts";
import { itemListPanel, Selection, withCursor } from "./common.ts";
import { type PanelEnv, registerPanel } from "./registry.ts";

/** An item of a git panel; ALL and a file carry their index in the selection (gitSelection). */
type GitItem =
  | { kind: "all"; at: 0 }
  | { kind: "file"; file: GitFile; at: number }
  | { kind: "note"; text: string; color: "dim" | "error" }
  | { kind: "gap"; key: string }
  | { kind: "reading"; file: GitFile }
  /** A part of a diff is an item itself: a diff can have millions. */
  | DiffPart;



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
    default:
      return item;
  }
}

/**
 * The items of a git panel and how to draw them: `list` with the file list (ALL, then
 * the changed files, the selection's items in the same order), `diff` with the diff of
 * the picked file or of every file. Made again when the git data or the width changes.
 */
function gitItems(env: PanelEnv, options: { list: boolean; diff: boolean }) {
  /** The parts each file's diff was drawn with last, kept to draw while a new diff of it is made into parts. */
  let shownParts = new Map<string, { width: number; parts: readonly DiffPart[] }>();
  let made: { version: number; width: number; items: GitItem[] } | undefined;
  /** The lines of each part drawn, at the width drawn: highlighting a line costs, and frames come several times a second. */
  let partLines = new WeakMap<DiffPart, { width: number; lines: string[] }>();

  const items = (width: number): GitItem[] => {
    const data = gitData(env.state);
    if (made && made.version === data.version && made.width === width) return made.items;
    const { git, gitPick } = data;
    const out: GitItem[] = [];
    const nextParts = new Map<string, { width: number; parts: readonly DiffPart[] }>();
    if (git.error) out.push({ kind: "note", text: git.error, color: "error" });
    else if (!git.updatedAt) out.push({ kind: "note", text: "-- scanning --", color: "dim" });
    else {
      if (options.list) {
        out.push({ kind: "all", at: 0 });
        for (const [index, file] of git.files.entries()) out.push({ kind: "file", file, at: index + 1 });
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
          // Parsed already (features/git.ts); a long diff's parts for this width may still be
          // in the making, and until then the parts of the diff read before are drawn.
          const diff = parseDiff(entry.file);
          let parts = readyParts(diff, width);
          if (!parts) {
            wantParts(env.state, diff, width);
            const before = shownParts.get(file.gitPath);
            parts = before?.width === width ? before.parts : undefined;
          }
          if (!parts) {
            out.push({ kind: "reading", file });
            continue;
          }
          nextParts.set(file.gitPath, { width, parts });
          // The diff panel showing one file shows just its parts: no copy of what may be millions of items.
          if (!out.length && files.length === 1) {
            shownParts = nextParts;
            made = { version: data.version, width, items: parts as GitItem[] };
            return made.items;
          }
          for (const part of parts) out.push(part);
        }
      }
    }
    shownParts = nextParts;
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
        return [truncateToWidth(` ${t.fg("accent", t.bold(item.file.path))} ${t.fg("dim", "reading…")}`, width)];
      default: {
        const kept = partLines.get(item);
        if (kept?.width === width) return kept.lines;
        const lines = drawDiffPart(item, width, t);
        partLines.set(item, { width, lines });
        return lines;
      }
    }
  };

  return {
    items,
    draw,
    /** Read the diffs on screen that are not read for the current snapshot. */
    seen: (indices: readonly number[]) => {
      const shown = made?.items ?? [];
      const paths = new Set<string>();
      for (const index of indices) {
        const item = shown[index];
        if (item?.kind === "reading") paths.add(item.file.gitPath);
        else if (item && "diff" in item) paths.add(item.diff.gitPath);
      }
      if (paths.size) wantDiffs(env.state, [...paths]);
    },
    // Pi invalidates on a theme change.
    invalidate: () => {
      made = undefined;
      partLines = new WeakMap();
    },
  };
}

/** An item's index in the file list's selection: ALL is 0, a file 1 on; a note has none. */
function selectionIndex(item: GitItem | undefined): number | undefined {
  return item?.kind === "all" || item?.kind === "file" ? item.at : undefined;
}

function registerList(id: string, options: { diff: boolean; besideDiff: boolean }): void {
  registerPanel(id, (env) => {
    const selection = gitSelection(env, options.besideDiff);
    const git = gitItems(env, { list: true, diff: options.diff });
    let width = 1;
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
      },
      // ALL and the files are the selection's items; a note (an error, a scan) is not.
      placed: (index, top, height) => {
        const at = selectionIndex(git.items(width)[index]);
        if (at !== undefined) selection.place(at, top, height);
      },
      seen: git.seen,
      decorate: (rows) => withCursor(env, selection, id, rows),
      click: (index) => {
        const at = selectionIndex(git.items(width)[index]);
        if (at === undefined) return;
        selection.pick(at);
        selection.activate();
      },
      invalidate: git.invalidate,
    });
    return itemListPanel(env, id, () => gitTitle(env), list, selection);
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
      // Another file picked: its diff from its start.
      const picked = gitData(env.state).gitPick;
      if (picked !== pick) list.scrollToStart();
      pick = picked;
    },
    seen: git.seen,
    invalidate: git.invalidate,
  });
  return itemListPanel(env, GIT_DIFF_PANEL, () => {
    const { git: snapshot, gitPick } = gitData(env.state);
    return `DIFF  ${gitPick === undefined ? "ALL" : (snapshot.files.find((file) => file.gitPath === gitPick)?.path ?? "")}`;
  }, list);
});

registerPanel(GIT_LOG_PANEL, (env) => {
  const list = new ItemList<string>({
    items: () => {
      const git = gitData(env.state).git;
      if (git.logError) return [];
      return git.log ?? [];
    },
    draw: (line, _index, width) => [truncateToWidth(logLine(env, line), width)],
    // The last commit read is on screen: read more, when there are.
    seen: (indices) => {
      const last = (gitData(env.state).git.log?.length ?? 0) - 1;
      if (last >= 0 && indices.at(-1) === last) moreLog(env.state);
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
  return itemListPanel(env, GIT_LOG_PANEL, () => "HISTORY", list);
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
