/**
 * The git snapshot the git panels show, read through Pi's exec.
 *
 * readGit reads the changed files (`git status`), their line counts (`git diff
 * --numstat`) and the history. It runs while a git panel is shown, every few seconds
 * and after edits. readDiffs reads the diffs of some files, those a panel draws, so
 * that a refresh costs what is on screen rather than the size of every change: `git diff` limited to their paths,
 * and the contents of untracked files. A diff is read again only when what it depends on
 * changed (its stamp: the base, the index, and the file's size and times). Long output is
 * split into lines in turns (state/turns.ts).
 *
 * readLineCounts reads only the line counts, for STATUS's DIFF card.
 */
import { lstat, open, readlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { sanitize, type Versioned } from "./core.ts";
import { inTurns, STEP } from "./turns.ts";

export interface GitFile {
  /** Two-letter porcelain status, e.g. " M", "A ", "??". */
  status: string;
  /** The path as a panel shows it (see pathText). */
  path: string;
  /** The path as git gave it, which tells files apart; never drawn. */
  gitPath: string;
  /** The path a renamed or copied file had, as git gave it. */
  origGitPath?: string;
  added?: number;
  removed?: number;
}

/**
 * The part of a unified diff that belongs to one file, header included. An
 * untracked file gets one made from its contents, every line added.
 */
export interface GitDiffFile {
  /** The path as a panel shows it. */
  path: string;
  /** The path as git gave it, as GitFile.gitPath; never drawn. */
  gitPath: string;
  lines: string[];
  /** What the diff was read from (see readDiffs); the same stamp, the same diff. */
  stamp?: string;
  /** Lines of an untracked text file. */
  added?: number;
}

export interface GitSnapshot {
  branch?: string;
  files: GitFile[];
  /** What the diffs are taken against: HEAD, or the empty tree before the first commit. */
  base?: string;
  /** The root of the working tree, where files are looked at. */
  root?: string;
  /** Git's index file. */
  index?: string;
  /** Commit of HEAD; none before the first commit. */
  head?: string;
  /** `git log --graph` of the latest commits, as many as were asked for. */
  log?: string[];
  /** The number of commits `log` was read for. */
  logCommits?: number;
  /** There are older commits than those in `log`. */
  logMore?: boolean;
  logError?: string;
  /** Why line counts or the diff could not be read, when `git status` itself worked. */
  diffError?: string;
  error?: string;
  updatedAt?: number;
}

/** Commits the history reads at first, and more each time it is scrolled to its end. */
export const LOG_PAGE = 200;
const GIT_TIMEOUT_MS = 5000;

/** Lines added and removed. */
export interface GitLines {
  added: number;
  removed: number;
}

/** What the git panels show: the last snapshot and the file picked in the list; and STATUS's line counts. */
export interface GitData extends Versioned {
  git: GitSnapshot;
  /** The diffs read so far, by gitPath, with the snapshot (its updatedAt) they were read for. */
  diffs: Map<string, { file: GitDiffFile; at: number | undefined }>;
  /** Commits the history is to show. */
  logCommits: number;
  /** The gitPath of the file whose diff the git panels show; none shows every file. */
  gitPick?: string;
  /** The last readLineCounts; none before it, or when git could not tell. */
  lines?: GitLines;
}

/**
 * Store a git snapshot. A picked file that is no longer changed is unpicked, since
 * the list no longer offers it; the diffs of files no longer changed are dropped.
 */
export function setGit(data: GitData, snapshot: GitSnapshot): void {
  data.git = snapshot;
  if (snapshot.error) return;
  const changed = new Set(snapshot.files.map((file) => file.gitPath));
  for (const path of data.diffs.keys()) if (!changed.has(path)) data.diffs.delete(path);
  if (data.gitPick !== undefined && !changed.has(data.gitPick)) pickGitFile(data, undefined);
}

/** Show the diff of one file (by its gitPath), or of every file (`undefined`). */
export function pickGitFile(data: GitData, gitPath: string | undefined): void {
  if (data.gitPick === gitPath) return;
  data.gitPick = gitPath;
  data.version++;
}

type ExecResult = Awaited<ReturnType<ExtensionAPI["exec"]>>;

/** Pi's exec reports a timed-out or aborted command as killed, possibly with code 0. */
function failed(result: ExecResult): boolean {
  return result.killed || result.code !== 0;
}

function failure(result: ExecResult, what: string): string {
  if (result.truncated) return `${what} gave more output than Pi takes from a command`;
  if (result.killed) return `${what} did not finish within ${GIT_TIMEOUT_MS / 1000}s`;
  return sanitize(result.stderr.trim().split(/\r?\n/, 1)[0] || `${what} exited with ${result.code}`);
}

/**
 * Read the changed files, their line counts and the history (`logCommits` commits; the
 * history of `previous` is kept unless HEAD, the branch or the count changed, or
 * `freshLog`). Git runs without optional locks, so that it does not take the index lock
 * that the user's own git commands may need.
 */
export async function readGit(
  pi: ExtensionAPI,
  cwd: string,
  signal: AbortSignal,
  previous: GitSnapshot | undefined,
  freshLog: boolean,
  logCommits: number,
): Promise<GitSnapshot> {
  const git = gitIn(pi, cwd, signal);
  // -z gives paths without C-style quoting (a path with a space is quoted otherwise).
  const status = await git(["status", "--porcelain=v1", "-b", "-z"]);
  if (failed(status)) return { files: [], error: failure(status, "git status"), updatedAt: Date.now() };
  const records = status.stdout.split("\0");
  const files: GitFile[] = [];
  let branch: string | undefined;
  for (let index = 0; index < records.length; index++) {
    const record = records[index]!;
    if (!record) continue;
    if (record.startsWith("## ")) {
      branch = sanitize(record.slice(3));
      continue;
    }
    const code = record.slice(0, 2);
    const gitPath = record.slice(3);
    const file: GitFile = { status: code, path: pathText(gitPath), gitPath };
    // A rename or copy is followed by a record holding the original path.
    if (code[0] === "R" || code[0] === "C") file.origGitPath = records[++index] || undefined;
    files.push(file);
  }
  const snapshot: GitSnapshot = { branch, files, updatedAt: Date.now() };

  const found = await diffBase(git);
  if ("error" in found) {
    snapshot.diffError = found.error;
    return snapshot;
  }
  snapshot.base = found.base;
  if (found.head) snapshot.head = found.head;
  await readLog(snapshot, git, previous, freshLog, logCommits);

  const numstat = await git(["diff", "--numstat", "-z", found.base]);
  if (failed(numstat)) {
    snapshot.diffError = failure(numstat, "git diff --numstat");
    return snapshot;
  }
  const counts = parseNumstat(numstat.stdout);
  for (const file of files) {
    const count = counts.get(file.gitPath);
    if (count) [file.added, file.removed] = count;
  }
  const where = await git(["rev-parse", "--show-toplevel", "--git-path", "index"]);
  if (!failed(where)) {
    const [root, index] = where.stdout.split("\n").map((line) => line.trim());
    if (root) snapshot.root = root;
    // --git-path gives a path from the directory git ran in, unless it is absolute.
    if (index) snapshot.index = resolve(cwd, index);
  }
  return snapshot;
}

/** Paths given to one `git diff`, so that its command line stays short (Windows takes 32K characters). */
const DIFF_PATHS = 200;

/**
 * The diffs of some changed files of `snapshot`, against its base: tracked files from
 * `git diff` limited to their paths, untracked ones made from their contents, every line
 * added. A file whose stamp is that of its diff in `kept` keeps that diff, without
 * running git; so does one whose diff came out the same, so that its rendering can be
 * reused. A file without a diff (a change of mode only) gets one without lines.
 */
export async function readDiffs(
  pi: ExtensionAPI,
  cwd: string,
  signal: AbortSignal,
  snapshot: GitSnapshot,
  files: readonly GitFile[],
  kept: ReadonlyMap<string, GitDiffFile>,
): Promise<GitDiffFile[]> {
  const git = gitIn(pi, cwd, signal);
  const out: GitDiffFile[] = [];
  const keep = async (file: GitDiffFile): Promise<GitDiffFile> => {
    const old = kept.get(file.gitPath);
    return old && (await inTurns(sameLines(old.lines, file.lines))) ? old : file;
  };
  const tracked: GitFile[] = [];
  const stamps = new Map<string, string>();
  for (const file of files) {
    if (file.status === "??") continue;
    const stamp = await trackedStamp(snapshot, file);
    const old = kept.get(file.gitPath);
    if (stamp !== undefined && old?.stamp === stamp) out.push(old);
    else {
      tracked.push(file);
      if (stamp !== undefined) stamps.set(file.gitPath, stamp);
    }
  }
  for (let from = 0; from < tracked.length && snapshot.base; from += DIFF_PATHS) {
    const some = tracked.slice(from, from + DIFF_PATHS);
    const paths = some.flatMap((file) => (file.origGitPath ? [file.origGitPath, file.gitPath] : [file.gitPath]));
    // The paths are taken as they are, not as patterns.
    const patch = await git(["--literal-pathspecs", "diff", "--no-color", "--no-ext-diff", snapshot.base, "--", ...paths]);
    if (failed(patch)) {
      const why = failure(patch, "git diff");
      for (const file of some) out.push({ path: file.path, gitPath: file.gitPath, lines: [`diff --git a/${file.path} b/${file.path}`, `diff unavailable: ${why}`] });
      continue;
    }
    const sections = new Map((await inTurns(splitByFile(patch.stdout))).map((section) => [section.gitPath, section]));
    for (const file of some) {
      const section = sections.get(file.gitPath) ?? { path: file.path, gitPath: file.gitPath, lines: [] };
      section.stamp = stamps.get(file.gitPath);
      out.push(await keep(section));
    }
  }
  for (const file of files.filter((each) => each.status === "??")) out.push(await untrackedFile(snapshot, file, kept));
  return out;
}

type Git = (args: string[]) => Promise<ExecResult>;

function gitIn(pi: ExtensionAPI, cwd: string, signal: AbortSignal): Git {
  return (args) => pi.exec("git", ["--no-optional-locks", "-c", "core.quotePath=false", ...args], { cwd, timeout: GIT_TIMEOUT_MS, signal });
}

/**
 * What to diff against: HEAD, with its commit. A repository without commits has no
 * HEAD; the empty tree is used then, so that staged files show (pi.exec gives git an
 * empty stdin to hash).
 */
async function diffBase(git: Git): Promise<{ base: string; head?: string } | { error: string }> {
  const head = await git(["rev-parse", "--verify", "--quiet", "HEAD"]);
  if (head.killed) return { error: failure(head, "git rev-parse") };
  if (head.code === 0) return { base: "HEAD", head: head.stdout.trim() };
  const empty = await git(["hash-object", "-t", "tree", "--stdin"]);
  if (failed(empty)) return { error: failure(empty, "git hash-object") };
  return { base: empty.stdout.trim() };
}

/**
 * The lines added and removed against what readGit diffs against, as `git diff
 * --numstat` counts them: untracked files are not in them, and a binary file adds
 * none. Undefined when git could not tell.
 */
export async function readLineCounts(pi: ExtensionAPI, cwd: string, signal: AbortSignal): Promise<GitLines | undefined> {
  const git = gitIn(pi, cwd, signal);
  const found = await diffBase(git);
  if ("error" in found) return undefined;
  const numstat = await git(["diff", "--numstat", found.base]);
  if (failed(numstat)) return undefined;
  const lines: GitLines = { added: 0, removed: 0 };
  // One line per file: "added<TAB>removed<TAB>path", "-" for a binary file.
  for (const line of numstat.stdout.split("\n")) {
    const [added = "", removed = ""] = line.split("\t");
    lines.added += toCount(added) ?? 0;
    lines.removed += toCount(removed) ?? 0;
  }
  return lines;
}

function* sameLines(a: readonly string[], b: readonly string[]): Generator<void, boolean> {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) {
    if (a[index] !== b[index]) return false;
    if (index % STEP === 0) yield;
  }
  return true;
}

/**
 * What the diff of a tracked file depends on: the base's commit (HEAD moves without the
 * index or the file changing, on `git reset --soft`), the index (staged changes), and
 * the file in the working tree (and its old path, for a rename); a file's size, change
 * and modification times change when it is written or its mode is. Undefined when the
 * working tree's root or the index is not known.
 */
async function trackedStamp(snapshot: GitSnapshot, file: GitFile): Promise<string | undefined> {
  const { root, index, base, head } = snapshot;
  if (!root || !index || !base) return undefined;
  const of = (path: string) =>
    lstat(path).then(
      (info) => `${info.size}:${info.mtimeMs}:${info.ctimeMs}`,
      () => "-",
    );
  // Before the first commit the base is the empty tree, which does not move.
  const parts = [head ?? base, await of(index), await of(join(root, file.gitPath))];
  if (file.origGitPath) parts.push(await of(join(root, file.origGitPath)));
  return parts.join("|");
}

/** The history: read again when asked, or when HEAD, the branch line or the count changed; otherwise kept. */
async function readLog(snapshot: GitSnapshot, git: Git, previous: GitSnapshot | undefined, fresh: boolean, commits: number): Promise<void> {
  if (!snapshot.head) return;
  if (!fresh && previous?.log && previous.head === snapshot.head && previous.branch === snapshot.branch && previous.logCommits === commits) {
    snapshot.log = previous.log;
    snapshot.logCommits = previous.logCommits;
    snapshot.logMore = previous.logMore;
    return;
  }
  // One commit more, to tell whether there are older ones.
  const log = await git(["log", "--graph", "--oneline", "--decorate", "--no-color", "-n", String(commits + 1)]);
  if (failed(log)) {
    snapshot.logError = failure(log, "git log");
    return;
  }
  const lines = sanitize(log.stdout).split("\n").filter(Boolean);
  // A commit's line has its * in the graph, before any word character. The lines from
  // the extra commit's on are dropped.
  const starts = lines.flatMap((line, index) => (/^[^*\w]*\*/.test(line) ? [index] : []));
  snapshot.logCommits = commits;
  snapshot.logMore = starts.length > commits;
  snapshot.log = snapshot.logMore ? lines.slice(0, starts[commits]) : lines;
}

/**
 * The diff of an untracked file (git diff does not show them), made from its contents:
 * every line added. A symbolic link shows where it points, as git does, and is not
 * followed; a file that is not a regular one (a device, a pipe) is not read. `kept`
 * keeps the diff of a file whose size and times did not change. An untracked directory
 * (git lists it, not its files) gets a note.
 */
async function untrackedFile(snapshot: GitSnapshot, file: GitFile, kept: ReadonlyMap<string, GitDiffFile>): Promise<GitDiffFile> {
  const { path, gitPath } = file;
  const header = `diff --git a/${path} b/${path}`;
  if (gitPath.endsWith("/")) return { path, gitPath, lines: [header, "untracked directory"], stamp: "dir" };
  if (!snapshot.root) return { path, gitPath, lines: [header, "untracked file: the root of the working tree is unknown"] };
  try {
    const full = join(snapshot.root, gitPath);
    const info = await lstat(full);
    const stamp = `${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
    const old = kept.get(gitPath);
    if (old?.stamp === stamp) return old;
    if (info.isSymbolicLink()) {
      const target = sanitize(await readlink(full));
      return { path, gitPath, lines: [header, "untracked symbolic link", "@@ -0,0 +1 @@", `+${target}`], stamp, added: 1 };
    }
    if (!info.isFile()) return { path, gitPath, lines: [header, "untracked special file, not read"], stamp };
    return await untrackedDiff(full, { path, gitPath }, header, stamp);
  } catch (error) {
    return { path, gitPath, lines: [header, `untracked file: ${sanitize(String((error as Error)?.message ?? error))}`] };
  }
}

async function untrackedDiff(full: string, paths: Pick<GitDiffFile, "path" | "gitPath">, header: string, stamp: string): Promise<GitDiffFile> {
  const handle = await open(full, "r");
  let text: string;
  try {
    // Git calls a file binary when its first 8000 bytes hold a NUL: only they are read for one.
    const head = Buffer.alloc(8000);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    if (head.subarray(0, bytesRead).includes(0)) return { ...paths, lines: [header, "untracked binary file"], stamp };
    // A read at a position leaves the handle's own position at the start, where readFile begins.
    text = (await handle.readFile()).toString("utf8");
  } finally {
    await handle.close();
  }
  const lines = await inTurns(untrackedLines(text, header));
  return { ...paths, lines, stamp, added: lines.length - 3 };
}

/** The lines of an untracked file's diff: the header, then every line of `text` added. */
function* untrackedLines(text: string, header: string): Generator<void, string[]> {
  const body: string[] = [];
  for (let start = 0, count = 0; start < text.length; count++) {
    const found = text.indexOf("\n", start);
    const stop = found < 0 ? text.length : found;
    body.push(`+${sanitize(text.slice(start, stop))}`);
    start = stop + 1;
    if (count % STEP === 0) yield;
  }
  return [header, "untracked file", `@@ -0,0 +1,${body.length} @@`, ...body];
}

/**
 * A path from git output, for one line of a panel: without control characters,
 * and with newlines and tabs written as \n and \t (git allows both in file names).
 */
function pathText(path: string): string {
  return sanitize(path).replace(/\n/g, "\\n").replace(/\t/g, "\\t");
}

/** Path of the file a `diff --git` section is about, from its `+++ b/` or `--- a/` header. */
function headerPath(line: string, prefix: "+++ b/" | "--- a/"): string | undefined {
  // Git ends the header with a tab when the path contains a space.
  return line.startsWith(prefix) ? line.slice(prefix.length).replace(/\t$/, "") : undefined;
}

/**
 * Path of "diff --git a/P b/P", the header of a file whose path did not change.
 * The +++ / --- lines, when present, override it (they also cover renames);
 * binary files have none.
 */
function samePathOf(header: string): string {
  const rest = header.slice("diff --git ".length);
  const half = (rest.length - 1) / 2;
  if (!Number.isInteger(half) || half < 3) return "";
  const path = rest.slice(2, half);
  return rest === `a/${path} b/${path}` ? path : "";
}

/** Split a unified diff into per-file sections, without control characters. */
function* splitByFile(output: string): Generator<void, GitDiffFile[]> {
  const files: GitDiffFile[] = [];
  let current: GitDiffFile | undefined;
  let inHunk = false;
  let oldPath: string | undefined;
  let oldGitPath: string | undefined;
  // The text after the output's last line break is a line only when something is left of it once cleaned.
  for (let start = 0, count = 0; start < output.length; count++) {
    if (count % STEP === 0) yield;
    const found = output.indexOf("\n", start);
    const stop = found < 0 ? output.length : found;
    const raw = output.slice(start, stop);
    start = stop + 1;
    const line = sanitize(raw);
    if (found < 0 && line === "") break;
    // The paths in the headers: shown from the cleaned line, told apart by the line as git gave it.
    if (raw.startsWith("diff --git ")) {
      current = { path: samePathOf(line), gitPath: samePathOf(raw), lines: [] };
      files.push(current);
      inHunk = false;
      oldPath = undefined;
      oldGitPath = undefined;
    } else if (current && !inHunk && line.startsWith("--- ")) {
      oldPath = headerPath(line, "--- a/");
      oldGitPath = headerPath(raw, "--- a/");
    } else if (current && !inHunk && line.startsWith("+++ ")) {
      current.path = headerPath(line, "+++ b/") ?? oldPath ?? current.path;
      current.gitPath = headerPath(raw, "+++ b/") ?? oldGitPath ?? current.gitPath;
    } else if (current && !inHunk && (line.startsWith("rename to ") || line.startsWith("copy to "))) {
      // A rename or copy without content changes has no +++ / --- lines.
      current.path = line.slice(line.indexOf(" to ") + 4);
      current.gitPath = raw.slice(raw.indexOf(" to ") + 4);
    } else if (line.startsWith("@@")) {
      inHunk = true;
    }
    current?.lines.push(line);
  }
  return files;
}

/**
 * Parse `git diff --numstat -z`: "added\tremoved\tpath\0", or for a rename
 * "added\tremoved\t\0old path\0new path\0". Binary files report "-".
 */
function parseNumstat(output: string): Map<string, [number | undefined, number | undefined]> {
  const counts = new Map<string, [number | undefined, number | undefined]>();
  const fields = output.split("\0");
  for (let index = 0; index < fields.length; index++) {
    const field = fields[index]!;
    if (!field) continue;
    const first = field.indexOf("\t");
    const second = field.indexOf("\t", first + 1);
    if (first < 0 || second < 0) continue;
    const count: [number | undefined, number | undefined] = [toCount(field.slice(0, first)), toCount(field.slice(first + 1, second))];
    let path = field.slice(second + 1);
    if (!path) {
      path = fields[index + 2] ?? "";
      index += 2;
    }
    if (path) counts.set(path, count);
  }
  return counts;
}

function toCount(text: string): number | undefined {
  const value = Number(text);
  return text !== "" && Number.isFinite(value) ? value : undefined;
}
