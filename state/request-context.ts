/** Both sides of one observation, never a replay of its edits over a later branch. */
import { getCurrentSystemMessage, getSystemMessageText, toToolDeclaration, type Tool } from "@earendil-works/pi-ai";
import type { ContextWithSystemEvent, SessionProjection } from "@earendil-works/pi-coding-agent";
import { comparingRanges, comparingText, messageKey, sameDeclaration, sameMessage, type TextHunk } from "./context-diff.ts";
import { ContextMeter, displayParts, nextRequestModel, toolTokens, type ContextPart, type DisplayPart, type ModelIdentity } from "./context.ts";
import { counterForModel, type TextCounter } from "./tokenizers.ts";

export type RequestMessage = ContextWithSystemEvent["messages"][number];
export interface SystemEffect {
  name: string;
  before: string[];
  after: string[];
  delta: number;
}
export interface ToolEffect {
  name: string;
  before?: Tool;
  after?: Tool;
  hidden: boolean;
  oldTokens: number;
  newTokens: number;
}
/** Unchanged messages between this and the preceding gap. For a single pair
 * compare the text in place; a multi-message gap keeps its message boundaries. */
export type MessageGap = { common: number } & (
  | { before: DisplayPart[]; after: DisplayPart[]; hunks?: undefined }
  | { before: [ContextPart]; after: [ContextPart]; hunks: TextHunk[] }
);
export interface RequestSnapshot {
  readonly leafId: string | null;
  readonly counter: TextCounter;
  readonly window: number;
  readonly beforeParts: readonly ContextPart[];
  readonly contextParts: readonly ContextPart[];
  /** Only affected categories, including zero for changes of equal size. */
  readonly deltas: ReadonlyMap<string, number>;
  readonly system: readonly SystemEffect[];
  readonly tools: readonly ToolEffect[];
  readonly conversation: readonly MessageGap[];
}

/** Pi applies a forced prompt to the text only. Its hidden set removes direct declarations. */
export function systemOf(messages: readonly RequestMessage[], options?: { forced?: string; hidden?: ReadonlySet<string> }) {
  const system = getCurrentSystemMessage(messages);
  return {
    prompt: options?.forced ?? (system ? getSystemMessageText(system) : ""),
    tools: (system?.toolsAdded ?? []).filter((tool) => !options?.hidden?.has(tool.name)).map(toToolDeclaration),
  };
}

/** An added or removed run can contain several whole sections. Split at
 * explicit headings after a blank line, never pair or interpret replacements. */
function* sectionRanges(a: string[], b: string[]) {
  const ranges = yield* comparingRanges(a, b);
  return ranges.flatMap((range) => {
    const { a: i, b: j, endA, endB } = range;
    if (i !== endA && j !== endB) return [range];
    const added = i === endA;
    const lines = added ? b : a;
    const end = added ? endB : endA;
    const pieces = [];
    let start = added ? j : i;
    let content = false;
    const piece = (to: number) => added ? { ...range, b: start, endB: to } : { ...range, a: start, endA: to };
    for (let k = start; k < end; k++) {
      if (!lines[k]!.trim()) continue;
      if (content && !lines[k - 1]!.trim() && /^(?:#{1,6}\s+|<[a-zA-Z][\w-]*>$)/.test(lines[k]!)) {
        pieces.push(piece(k));
        start = k;
      }
      content = true;
    }
    pieces.push(piece(end));
    return pieces;
  });
}

function* systemEffects(before: string, after: string, counter: TextCounter): Generator<void, SystemEffect[]> {
  if (before === after) return [];
  const a = before ? before.split("\n") : [], b = after ? after.split("\n") : [];
  const ranges = yield* sectionRanges(a, b);
  // Tokenizing excerpts independently loses separators and boundary merges. Attribute
  // the change in cumulative weight at each following unchanged boundary.
  let previous = 0;
  const effects: SystemEffect[] = [];
  for (const [index, { a: i, endA, b: j, endB }] of ranges.entries()) {
    const left = a.slice(i, endA), right = b.slice(j, endB);
    const heading = left.length && right.length ? a[i - 1]?.match(/^#{1,6}\s+(.+)/)?.[1] : undefined;
    const sample = (right.length ? right : left).find((line) => line.trim())?.trim();
    const next = ranges[index + 1];
    const cumulative = next
      ? counter.count(b.slice(0, next.b).join("\n")) - counter.count(a.slice(0, next.a).join("\n"))
      : counter.count(after) - counter.count(before);
    const delta = cumulative - previous;
    previous = cumulative;
    effects.push({ name: heading || sample?.replace(/^#{1,6}\s+/, "") || "↵", before: left, after: right, delta });
    if (next) yield;
  }
  return effects;
}

function toolEffects(before: Tool[], after: Tool[], hidden: ReadonlySet<string>, counter: TextCounter): ToolEffect[] {
  const a = new Map(before.map((tool) => [tool.name, tool]));
  const b = new Map(after.map((tool) => [tool.name, tool]));
  const changes: ToolEffect[] = [];
  for (const name of new Set([...a.keys(), ...b.keys()])) {
    const old = a.get(name), current = b.get(name);
    if (old && current && sameDeclaration(old, current)) continue;
    changes.push({
      name, before: old, after: current, hidden: !current && hidden.has(name),
      oldTokens: old ? toolTokens(old, counter) : 0,
      newTokens: current ? toolTokens(current, counter) : 0,
    });
  }
  return changes;
}

/** Unchanged ends use the session's immutable objects and their cached measurements.
 * Own the middle before later hooks can change it. The clone lives only during measurement. */
function conversationAtHook(original: readonly RequestMessage[], observed: readonly RequestMessage[]) {
  const a = original.filter((m) => m.role !== "system");
  const b = observed.filter((m) => m.role !== "system");
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && sameMessage(a[start]!, b[start]!)) start++;
  while (endA > start && endB > start && sameMessage(a[endA - 1]!, b[endB - 1]!)) { endA--; endB--; }
  const left = a.slice(start, endA), right = structuredClone(b.slice(start, endB));
  return { a, b: a.slice(0, start).concat(right, a.slice(endA)), left, right };
}

function* messageEffects(left: RequestMessage[], right: RequestMessage[], model: ModelIdentity | undefined): Generator<void, MessageGap[]> {
  const changes: MessageGap[] = [];
  let from = 0, common = 0;
  const ranges = yield* comparingRanges(left.map(messageKey), right.map(messageKey));
  for (const r of ranges) {
    const before = left.slice(r.a, r.endA).flatMap((m) => displayParts(m, model));
    const after = right.slice(r.b, r.endB).flatMap((m) => displayParts(m, model));
    // One assistant message may contribute to three rows. A change to a call
    // must not make an identical paragraph or thought look edited.
    const unchanged = new Set<string>();
    for (const label of new Set(before.map((part) => part.label))) {
      const old = before.filter((p) => p.label === label), current = after.filter((p) => p.label === label);
      if (old.length === current.length && old.every((p, i) => p.text === current[i]!.text && p.tokens === current[i]!.tokens && p.text)) unchanged.add(label);
    }
    const oldParts = before.filter((p) => !unchanged.has(p.label));
    const newParts = after.filter((p) => !unchanged.has(p.label));
    // A changed range may have no visible parts. Keep the unchanged
    // messages on either side of it, but don't count the change itself.
    common += r.a - from;
    if (oldParts.length === 1 && newParts.length === 1) {
      const { text: oldText, ...old } = oldParts[0]!;
      const { text: newText, ...current } = newParts[0]!;
      // A slice can otherwise keep a whole, mostly unchanged summary alive.
      const hunks = structuredClone(yield* comparingText(oldText, newText));
      changes.push({ common, before: [old], after: [current], hunks });
    } else if (oldParts.length || newParts.length) {
      changes.push({ common, before: oldParts, after: newParts });
    }
    if (oldParts.length || newParts.length) common = 0;
    from = r.endA;
    if (r !== ranges.at(-1)) yield;
  }
  return changes;
}

interface InputOptions {
  leafId: string | null;
  forced?: string;
  hidden: ReadonlySet<string>;
  model?: ModelIdentity & { contextWindow: number };
}

/** Take ownership now; defer alignment and counting until Pi has left the hook. */
export function prepareRequestCapture(meter: ContextMeter, projection: SessionProjection, messages: readonly RequestMessage[], options: InputOptions) {
  const original = systemOf(projection.messages), observed = systemOf(messages, options);
  const { a, b, left, right } = conversationAtHook(projection.messages, messages);
  const model = nextRequestModel(options.model, projection.messages);
  const counter = counterForModel(model);
  const window = options.model?.contextWindow ?? 0;
  return (function* (): Generator<void, RequestSnapshot> {
    const beforeParts = yield* meter.measuring(a, original.prompt, original.tools, model);
    const contextParts = yield* meter.measuring(b, observed.prompt, observed.tools, model);
    const system = yield* systemEffects(original.prompt, observed.prompt, counter);
    const tools = toolEffects(original.tools, observed.tools, options.hidden, counter);
    const conversation = yield* messageEffects(left, right, model);
    const deltas = new Map<string, number>();
    function include(label: string) {
      const tokens = (parts: ContextPart[]) => parts.find((p) => p.label === label)?.tokens ?? 0;
      deltas.set(label, tokens(contextParts) - tokens(beforeParts));
    }
    if (system.length) include("SYSTEM");
    if (tools.length) include("TOOLS");
    for (const gap of conversation) {
      for (const part of gap.before) include(part.label);
      for (const part of gap.after) include(part.label);
    }
    return { leafId: options.leafId, window, counter, beforeParts, contextParts, deltas, system, tools, conversation };
  })();
}
