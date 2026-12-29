/**
 * The tool calls and the thinking text, as TOOL LOG, EXEC LOG and THINKING show them.
 * features/tools.ts keeps one ToolData per pie-boy instance and feeds it Pi's events.
 *
 * The lists hold every call on the branch. A logged call points to the arguments and
 * results Pi has (in its session, or in the events it sends), rather than a copy, so
 * that the log costs little memory of its own.
 * The thinking text is kept as its lines, so that a delta changes only the last.
 */
import type { NestedToolCalls } from "@earendil-works/pi-ai";
import { sanitize } from "./core.ts";

/** One line of the TOOL LOG list. */
export interface ToolEntry {
  id: string;
  name: string;
  summary: string;
  status: "running" | "ok" | "error" | "unfinished";
  nested: boolean;
  durationMs?: number;
}

/** A tool result in the shape Pi's ToolExecutionComponent.updateResult takes. */
export interface ToolResult {
  content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
  details?: unknown;
  isError: boolean;
  durationMs?: number;
}

/** One call in the execution log, drawn with Pi's ToolExecutionComponent. */
export interface LogItem {
  id: string;
  name: string;
  args: unknown;
  result?: ToolResult;
  /** The assistant stopped before a result arrived. For display only, never counted. */
  interruption?: ToolResult;
  /** `result` is a streamed partial result. */
  partial: boolean;
  expanded: boolean;
  /** Changes whenever `result` or `expanded` changes. */
  version: number;
  /** When the call started (Date.now()), for a call seen starting in this session. */
  startedAt?: number;
}

export interface ToolData {
  /** The lines of the latest thinking text, whole; none before any. */
  thinking: string[];
  tools: ToolEntry[];
  /** Calls started in this session that have not finished. */
  active: Set<string>;
  /** Changes whenever `tools`, a tool's status or the thinking text changes. */
  toolsVersion: number;
  /** Top-level calls with their results, for the execution log. */
  log: LogItem[];
  /**
   * How to stop the clocks of the components that drew a call running (panels/tools.ts).
   * A renderer's clock stops only when it draws a final result, which a panel not on
   * screen does not draw; so they are stopped as the call ends, or leaves the log.
   */
  clocks: Map<LogItem, Set<() => void>>;
  /** Successful and failed tool calls on the branch, nested ones among them. */
  ok: number;
  failed: number;
  /** Successful and failed calls in `log` (top-level calls). */
  logOk: number;
  logFailed: number;
  /** Time of the most recent live tool failure, for the STATUS logo. */
  lastErrorAt?: number;
}

export function createToolData(): ToolData {
  return { thinking: [], tools: [], active: new Set(), toolsVersion: 0, log: [], clocks: new Map(), ok: 0, failed: 0, logOk: 0, logFailed: 0 };
}

/** Characters of a tool argument looked at for its one-line summary. */
const SUMMARY_SCAN = 1000;
const SUMMARY_KEYS = ["path", "file_path", "command", "pattern", "query", "url", "name", "description"];

/* ---------------------------------------------------------------- thinking */

/** Append streamed thinking text: to the last line, and new lines after it. */
export function appendThinking(data: ToolData, text: string): void {
  const parts = sanitize(text).split("\n");
  if (!data.thinking.length) data.thinking.push("");
  data.thinking[data.thinking.length - 1] += parts[0]!;
  for (let index = 1; index < parts.length; index++) data.thinking.push(parts[index]!);
  data.toolsVersion++;
}

/** The lines of a message's thinking, its thinking blocks a blank line apart; none when it has none. */
export function thinkingLines(message: unknown): string[] {
  const msg = message as { role?: string; content?: unknown };
  if (msg?.role !== "assistant" || !Array.isArray(msg.content)) return [];
  const blocks: string[] = [];
  for (const block of msg.content as Array<Record<string, unknown> | undefined>) {
    if (block?.type === "thinking" && typeof block.thinking === "string" && block.thinking) blocks.push(block.thinking);
  }
  const text = sanitize(blocks.join("\n\n")).trim();
  return text ? text.split("\n") : [];
}

/** A result Pi sent or keeps, in the shape ToolExecutionComponent.updateResult takes: its content and details are Pi's. */
export function toolResult(result: { content?: unknown; details?: unknown } | undefined, isError: boolean, durationMs?: number): ToolResult {
  const content = Array.isArray(result?.content) ? (result.content as ToolResult["content"]) : [];
  return { content, details: result?.details, isError, durationMs };
}

/* ---------------------------------------------------------------- tool lists */

export function pushTool(data: ToolData, entry: ToolEntry): void {
  data.tools.push(entry);
  countTool(data, entry, 1);
  data.toolsVersion++;
}

export function finishTool(data: ToolData, id: string, isError: boolean, durationMs: number | undefined): void {
  for (let index = data.tools.length - 1; index >= 0; index--) {
    const entry = data.tools[index]!;
    if (entry.id !== id) continue;
    countTool(data, entry, -1);
    entry.status = isError ? "error" : "ok";
    entry.durationMs = durationMs;
    countTool(data, entry, 1);
    data.toolsVersion++;
    return;
  }
}

function countTool(data: ToolData, entry: ToolEntry, sign: 1 | -1): void {
  if (entry.status === "ok") data.ok += sign;
  else if (entry.status === "error") data.failed += sign;
}

export function pushLog(data: ToolData, id: string, name: string, args: unknown, startedAt = Date.now()): void {
  data.log.push({ id, name, args, partial: false, expanded: false, version: 0, startedAt });
}

/** Store a (partial) result for a logged call. */
export function updateLog(data: ToolData, id: string, result: ToolResult, partial: boolean): void {
  for (let index = data.log.length - 1; index >= 0; index--) {
    const item = data.log[index]!;
    if (item.id !== id) continue;
    countLog(data, item, -1);
    item.result = result;
    item.partial = partial;
    countLog(data, item, 1);
    item.version++;
    if (!partial) stopClocks(data, item);
    return;
  }
}

function countLog(data: ToolData, item: LogItem, sign: 1 | -1): void {
  if (!item.result || item.partial) return;
  if (item.result.isError) data.logFailed += sign;
  else data.logOk += sign;
}

/** Stop the clocks of `item`'s components (ToolData.clocks); of every call without `item`. */
export function stopClocks(data: ToolData, item?: LogItem): void {
  for (const [key, stops] of item ? [[item, data.clocks.get(item)] as const] : [...data.clocks]) {
    for (const stop of stops ?? []) stop();
    data.clocks.delete(key);
  }
}

/** Expand or collapse a logged call. */
export function toggleLog(item: LogItem): void {
  item.expanded = !item.expanded;
  item.version++;
}

export function summarizeArgs(args: unknown): string {
  if (!args || typeof args !== "object") return "";
  const record = args as Record<string, unknown>;
  for (const key of SUMMARY_KEYS) {
    const value = record[key];
    if (typeof value === "string" && /\S/.test(value.slice(0, SUMMARY_SCAN))) return firstLine(value);
  }
  for (const value of Object.values(record)) {
    if (typeof value === "string" && /\S/.test(value.slice(0, SUMMARY_SCAN))) return firstLine(value);
  }
  return "";
}

function firstLine(text: string): string {
  const head = text.slice(0, SUMMARY_SCAN).trimStart();
  const line = sanitize(head.split(/\r?\n/, 1)[0] ?? "").trimEnd();
  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

interface BranchEntry {
  type: string;
  parentId: string | null;
  message?: unknown;
}

interface BranchReader {
  getLeafEntry(): BranchEntry | undefined;
  getEntry(id: string): BranchEntry | undefined;
}

type BranchMessage = {
  role?: string;
  stopReason?: string;
  errorMessage?: string;
  content?: unknown;
  details?: unknown;
  toolCallId?: string;
  nestedCalls?: NestedToolCalls;
  isError?: boolean;
  durationMs?: number;
};

/** Match Pi's transcript without turning an interrupted response into a failed execution. */
function interruptionOf(message: BranchMessage): ToolResult | undefined {
  if (message.stopReason !== "aborted" && message.stopReason !== "error") return undefined;
  const text = message.stopReason === "aborted" ? "Operation aborted" : message.errorMessage || "Error";
  return { content: [{ type: "text", text }], isError: true };
}

/**
 * Rebuild the per-conversation parts of the tool data (thinking, tool lists,
 * counters) from the active branch, so the panels match the conversation after a
 * resume, a new session or a tree jump. Walks back from the leaf to the root; the
 * logged calls point to the arguments and results in the session's entries.
 */
export function rebuildFromBranch(data: ToolData, session: BranchReader): void {
  // The calls of the log built before leave it.
  stopClocks(data);
  data.lastErrorAt = undefined;
  data.active.clear();
  const results = new Map<string, BranchMessage>();
  const calls: ToolEntry[] = [];
  const log: LogItem[] = [];
  let thinking: string[] | undefined;
  let entry = session.getLeafEntry();
  while (entry) {
    if (entry.type === "message") {
      const msg = entry.message as BranchMessage;
      if (msg?.role === "toolResult" && typeof msg.toolCallId === "string") {
        results.set(msg.toolCallId, msg);
      } else if (msg?.role === "assistant") {
        thinking ??= thinkingLines(msg);
        const blocks = Array.isArray(msg.content) ? (msg.content as Array<Record<string, unknown>>) : [];
        for (let index = blocks.length - 1; index >= 0; index--) {
          const block = blocks[index];
          if (block?.type !== "toolCall" || typeof block.id !== "string") continue;
          const result = results.get(block.id);
          results.delete(block.id);
          const interruption = result ? undefined : interruptionOf(msg);
          // Pi saves nested calls in start order on the parent's result. We
          // reverse the branch below, so append them backwards before the parent.
          // Even an incomplete record may have all the calls and only lack arguments.
          const nested = result?.nestedCalls?.calls;
          if (Array.isArray(nested)) {
            for (let i = nested.length - 1; i >= 0; i--) {
              const child = nested[i];
              if (!child || typeof child.id !== "string" || typeof child.name !== "string") continue;
              if (child.status !== "ok" && child.status !== "error" && child.status !== "unfinished") continue;
              calls.push({
                id: child.id,
                name: sanitize(child.name),
                summary: typeof child.argumentsBytes === "number"
                  ? `[arguments omitted, ${child.argumentsBytes} bytes]`
                  : summarizeArgs(child.arguments),
                status: child.status,
                nested: true,
                durationMs: child.durationMs,
              });
            }
          }
          const name = sanitize(String(block.name ?? "?"));
          calls.push({
            id: block.id,
            name,
            summary: summarizeArgs(block.arguments),
            status: result ? (result.isError ? "error" : "ok") : (interruption ? "unfinished" : "running"),
            nested: false,
            durationMs: result?.durationMs,
          });
          log.push({
            id: block.id,
            name,
            args: block.arguments,
            interruption,
            result: result && toolResult(result, Boolean(result.isError), result.durationMs),
            partial: false,
            expanded: false,
            version: 0,
          });
        }
      }
    }
    entry = entry.parentId ? session.getEntry(entry.parentId) : undefined;
  }
  data.thinking = thinking ?? [];
  data.tools = calls.reverse();
  data.log = log.reverse();
  data.ok = 0;
  data.failed = 0;
  data.logOk = 0;
  data.logFailed = 0;
  for (const call of data.tools) countTool(data, call, 1);
  for (const item of data.log) countLog(data, item, 1);
  data.toolsVersion++;
}
