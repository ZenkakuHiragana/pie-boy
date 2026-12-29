// Derived from pi-context-view 0.8.4, MIT; see THIRD_PARTY_NOTICES.md.
import { declarationsEqual, type Tool } from "@earendil-works/pi-ai";
import { atOnce, STEP } from "./turns.ts";
import type { RequestMessage } from "./request-context.ts";

const MAX_COMPARE_DEPTH = 64;

/**
 * Canonical key of a message for alignment: role, `customType`, and the
 * model-facing payload with sorted object keys. Volatile metadata such as
 * timestamps, usage, `display`, and `details` is not part of it.
 */
export function messageKey(message: RequestMessage): string {
  return `${message.role}\u0000${customTypeKey(message)}\u0000${canonicalJson(modelFacingPart(message))}`;
}

/**
 * Whether two messages have the same `messageKey()`, decided without building
 * the keys for plain JSON data. Anything JSON would encode differently, such
 * as functions, non-finite numbers, or class instances, falls back to the keys.
 */
export function sameMessage(a: RequestMessage, b: RequestMessage): boolean {
  if (a.role !== b.role || customTypeKey(a) !== customTypeKey(b)) return false;
  const result = compareJson(modelFacingPart(a), modelFacingPart(b), 0, "any");
  return result === "unknown" ? messageKey(a) === messageKey(b) : result === "equal";
}

/**
 * Whether two tools declare the same interface, as Pi's `declarationsEqual()`
 * decides, without serializing plain JSON declarations. Only the fields Pi
 * keeps in a declaration are compared; anything outside plain JSON data falls
 * back to `declarationsEqual()`.
 */
export function sameDeclaration(a: Tool, b: Tool): boolean {
  if (a === b) return true;
  // Pi compares declarations as plain JSON, so schema key order matters
  const result = compareJson(declarationPart(a), declarationPart(b), 0, "same");
  return result === "unknown" ? declarationsEqual(a, b) : result === "equal";
}

/** The fields of a tool that Pi's `toToolDeclaration()` keeps; executable and display fields are left out. */
function declarationPart(tool: Tool): Tool {
  return {
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    constrainedSampling: tool.constrainedSampling,
  };
}

/** The `customType` part of a message key; empty for other roles. */
function customTypeKey(message: RequestMessage): string {
  return message.role === "custom" ? `${message.customType}` : "";
}

/**
 * The part of a message the model receives, before Pi's conversion. Unknown
 * roles keep every field except the timestamp.
 */
function modelFacingPart(message: RequestMessage): unknown {
  switch (message.role) {
    case "user":
    case "assistant":
    case "custom":
      return message.content;
    case "toolResult":
      return {
        toolCallId: message.toolCallId,
        toolName: message.toolName,
        content: message.content,
        isError: message.isError,
      };
    case "branchSummary":
    case "compactionSummary":
      return message.summary;
    default: {
      const { timestamp: _timestamp, ...rest } = message;
      return rest;
    }
  }
}

/** JSON with object keys sorted at every level, so key order never affects equality. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, nested: unknown) => {
    if (typeof nested !== "object" || nested === null || Array.isArray(nested)) return nested;
    return Object.fromEntries(Object.entries(nested).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  }) ?? "";
}

/**
 * Result of comparing two values as JSON:
 *   equal       both encode to the same JSON
 *   different   their JSON differs
 *   unknown     a value is outside plain JSON data; compare the encoded values
 */
type JsonComparison = "equal" | "different" | "unknown";

/**
 * Which JSON encoding a comparison agrees with:
 *   any    `canonicalJson()`: object key order does not matter
 *   same   `JSON.stringify()`: object keys must come in the same order
 */
type KeyOrder = "any" | "same";

/**
 * Compare plain JSON data (strings, booleans, null, finite numbers, arrays,
 * and plain objects) as its JSON encoding would, without encoding it.
 * `undefined` properties do not matter, as in JSON.
 */
function compareJson(a: unknown, b: unknown, depth: number, keyOrder: KeyOrder): JsonComparison {
  if (typeof a === "string" || typeof a === "boolean") {
    if (typeof b !== typeof a) return "unknown";
    return a === b ? "equal" : "different";
  }
  if (typeof a === "number") {
    if (typeof b !== "number" || !Number.isFinite(a) || !Number.isFinite(b)) return "unknown";
    return a === b ? "equal" : "different";
  }
  if (a === null) return b === null ? "equal" : "unknown";
  if (typeof a !== "object" || typeof b !== "object" || b === null || depth >= MAX_COMPARE_DEPTH) return "unknown";
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) ? compareJsonArrays(a, b, depth, keyOrder) : "unknown";
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return "unknown";
  const compareObjects = keyOrder === "any" ? compareJsonObjects : compareOrderedJsonObjects;
  return compareObjects(a as Record<string, unknown>, b as Record<string, unknown>, depth);
}

/** Compare two arrays element by element; JSON keeps their order. */
function compareJsonArrays(
  a: readonly unknown[],
  b: readonly unknown[],
  depth: number,
  keyOrder: KeyOrder,
): JsonComparison {
  if (a.length !== b.length) return "different";
  for (let index = 0; index < a.length; index++) {
    const result = compareJson(a[index], b[index], depth + 1, keyOrder);
    if (result !== "equal") return result;
  }
  return "equal";
}

/** Compare two plain objects by their defined properties, in any key order. */
function compareJsonObjects(
  a: Readonly<Record<string, unknown>>,
  b: Readonly<Record<string, unknown>>,
  depth: number,
): JsonComparison {
  let unpaired = 0;
  for (const key in a) {
    if (a[key] === undefined) continue;
    unpaired++;
    const result = compareJson(a[key], b[key], depth + 1, "any");
    if (result !== "equal") return result;
  }
  for (const key in b) {
    const value = b[key];
    if (value === undefined) continue;
    // JSON omits these, so an extra one would not make the keys differ
    if (typeof value === "function" || typeof value === "symbol") return "unknown";
    unpaired--;
  }
  return unpaired === 0 ? "equal" : "different";
}

/** Compare two plain objects by their defined properties, which must come in the same order. */
function compareOrderedJsonObjects(
  a: Readonly<Record<string, unknown>>,
  b: Readonly<Record<string, unknown>>,
  depth: number,
): JsonComparison {
  const aKeys = Object.keys(a).filter((key) => a[key] !== undefined);
  const bKeys = Object.keys(b).filter((key) => b[key] !== undefined);
  // JSON omits these, so the key lists alone cannot decide
  if (aKeys.some((key) => isOmittedByJson(a[key])) || bKeys.some((key) => isOmittedByJson(b[key]))) return "unknown";
  if (aKeys.length !== bKeys.length || aKeys.some((key, index) => key !== bKeys[index])) return "different";
  for (const key of aKeys) {
    const result = compareJson(a[key], b[key], depth + 1, "same");
    if (result !== "equal") return result;
  }
  return "equal";
}

/** Whether JSON leaves out an object property with this value. */
function isOmittedByJson(value: unknown): boolean {
  return typeof value === "function" || typeof value === "symbol";
}

/** Whether a value is an object literal, not a class instance whose JSON may differ. */
function isPlainObject(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** One hunk of a text diff, or the number of intervening unchanged lines. */
export type TextHunk = { removed: string[]; added: string[] } | number;

export function textHunks(before: string, after: string): TextHunk[] {
  return atOnce(comparingText(before, after));
}

export function* comparingText(before: string, after: string): Generator<void, TextHunk[]> {
  const a = before ? before.split("\n") : [], b = after ? after.split("\n") : [];
  const hunks: TextHunk[] = [];
  let end = 0;
  const ranges = yield* comparingRanges(a, b);
  for (const [i, r] of ranges.entries()) {
    if (i && i % STEP === 0) yield;
    if (r.a > end) hunks.push(r.a - end);
    hunks.push({ removed: a.slice(r.a, r.endA), added: b.slice(r.b, r.endB) });
    end = r.endA;
  }
  if (a.length > end) hunks.push(a.length - end);
  return hunks;
}

/** A range between unchanged anchors, with exclusive ends. No pairing of removed
 * and inserted objects is implied. Reused for messages and for lines of text. */
export interface ChangeRange { a: number; endA: number; b: number; endB: number }

export function changeRanges(before: readonly string[], after: readonly string[]): ChangeRange[] {
  return atOnce(comparingRanges(before, after));
}

export function* comparingRanges(before: readonly string[], after: readonly string[]): Generator<void, ChangeRange[]> {
  let remaining = STEP;
  const changes: ChangeRange[] = [];
  function* visit(a: number, endA: number, b: number, endB: number): Generator<void> {
    while (a < endA && b < endB && before[a] === after[b]) {
      a++; b++;
      if (--remaining === 0) { remaining = STEP; yield; }
    }
    while (a < endA && b < endB && before[endA - 1] === after[endB - 1]) {
      endA--; endB--;
      if (--remaining === 0) { remaining = STEP; yield; }
    }
    if (a === endA && b === endB) return;
    const split = yield* midpoint(before, after, a, endA, b, endB);
    if (split) {
      yield* visit(a, split.a, b, split.b);
      yield* visit(split.a, endA, split.b, endB);
    } else {
      const last = changes.at(-1);
      if (last && last.endA === a && last.endB === b) {
        last.endA = endA;
        last.endB = endB;
      } else changes.push({ a, endA, b, endB });
    }
  }
  yield* visit(0, before.length, 0, after.length);
  return changes;
}

/** Myers' furthest-reaching paths, retaining the crossing of the middle diagonal
 * (x + y = half the span) rather than all previous frontiers. This keeps working
 * space linear even for a whole document replacement. Equal ends are already off. */
function* midpoint(left: readonly string[], right: readonly string[], a: number, endA: number, b: number, endB: number) {
  const n = endA - a, m = endB - b;
  if (!n || !m) return;
  let remaining = STEP;
  const keys = new Set<string>();
  for (let i = a; i < endA; i++) {
    keys.add(left[i]!);
    if (--remaining === 0) { remaining = STEP; yield; }
  }
  let first = b;
  while (first < endB && !keys.has(right[first]!)) {
    first++;
    if (--remaining === 0) { remaining = STEP; yield; }
  }
  if (first === endB) return;

  const half = Math.floor((n + m) / 2);
  const size = n + m + 3;
  const furthest = new Int32Array(size), midX = new Int32Array(size), midY = new Int32Array(size);
  // Keep the hot loop out of the generator. One frontier at a time, with
  // checkpoints between batches of diagonals on a wide frontier.
  function advance(depth: number, low: number, high: number) {
    for (let k = low; k <= high; k += 2) {
      const i = m + 1 + k;
      const insert = k === -depth || (k !== depth && furthest[i - 1] < furthest[i + 1]);
      const prev = insert ? i + 1 : i - 1;
      let x = furthest[prev] + (insert ? 0 : 1), y = x - k;
      while (x < n && y < m && left[a + x] === right[b + y]) {
        x++; y++;
      }
      furthest[i] = x;
      if (midX[prev] + midY[prev] > 0) {
        midX[i] = midX[prev];
        midY[i] = midY[prev];
      } else if (x + y >= half) {
        midX[i] = x;
        midY[i] = y;
      }
      if (x >= n && y >= m) return { a: a + midX[i], b: b + midY[i] };
    }
  }
  for (let depth = 0; depth <= n + m; depth++) {
    const low = -depth + 2 * Math.max(0, depth - m);
    const high = depth - 2 * Math.max(0, depth - n);
    for (let start = low; start <= high; start += 2 * STEP) {
      const last = Math.min(high, start + 2 * (STEP - 1));
      const split = advance(depth, start, last);
      if (split) return split;
      remaining -= (last - start) / 2 + 1;
      if (remaining <= 0) { remaining = STEP; yield; }
    }
  }
}
