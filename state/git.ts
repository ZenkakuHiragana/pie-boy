/** Lines added and removed for STATUS's DIFF card. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const GIT_TIMEOUT_MS = 5000;

export interface GitLines {
  added: number;
  removed: number;
}

type ExecResult = Awaited<ReturnType<ExtensionAPI["exec"]>>;

/** Pi's exec reports a timed-out or aborted command as killed, possibly with code 0. */
function failed(result: ExecResult): boolean {
  return result.killed || result.code !== 0;
}

/**
 * Count against HEAD or, before the first commit, the empty tree. Untracked files
 * are not included and binary files add no lines. Undefined when git could not tell.
 */
export async function readLineCounts(pi: ExtensionAPI, cwd: string, signal: AbortSignal): Promise<GitLines | undefined> {
  const git = (args: string[]) => pi.exec("git", ["--no-optional-locks", "-c", "core.quotePath=false", ...args], { cwd, timeout: GIT_TIMEOUT_MS, signal });
  const head = await git(["rev-parse", "--verify", "--quiet", "HEAD"]);
  if (head.killed) return undefined;
  let base = "HEAD";
  if (head.code !== 0) {
    const empty = await git(["hash-object", "-t", "tree", "--stdin"]);
    if (failed(empty)) return undefined;
    base = empty.stdout.trim();
  }
  const numstat = await git(["diff", "--numstat", base]);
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

function toCount(text: string): number | undefined {
  const value = Number(text);
  return text !== "" && Number.isFinite(value) ? value : undefined;
}
