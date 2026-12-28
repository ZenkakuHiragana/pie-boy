/** The same per-message meter for the current branch and both sides of a model input. */
import { atOnce } from "./turns.ts";
import type { Tool } from "@earendil-works/pi-ai";
import { convertToLlm, estimateTokens } from "@earendil-works/pi-coding-agent";
import { chars4, type CounterId, counterForModel, type TextCounter } from "./tokenizers.ts";
import type { RequestMessage } from "./request-context.ts";

export interface ContextPart { label: string; tokens: number }
export interface ModelIdentity { provider: string; api: string; id: string }
interface TextPart { label: string; text: string; extra: number }
interface MessageText {
  parts: TextPart[];
  thinking?: { model: ModelIdentity; text: string; reported: number };
}
export interface DisplayPart extends ContextPart { text: string }

export function textTokens(text: string, counter: TextCounter = chars4): number { return counter.count(text); }
/** Shared with INV; prompt-rendered guidelines belong in SYSTEM. */
export function toolTokens(tool: Pick<Tool, "name" | "description" | "parameters">, counter: TextCounter = chars4): number {
  return textTokens(`${tool.name}: ${tool.description ?? ""}\n${JSON.stringify(tool.parameters)}`, counter);
}
export function nextRequestModel(selected: ModelIdentity | undefined, messages: readonly RequestMessage[]): ModelIdentity | undefined {
  if (!selected || selected.api !== "pi-virtual") return selected;
  const latest = messages.findLast((message) => message.role === "assistant" && message.stopReason !== "error" && message.stopReason !== "aborted");
  return latest?.role === "assistant" ? { provider: latest.provider, api: latest.api, id: latest.model } : undefined;
}

function contentPart(label: string, message: Extract<RequestMessage, { content: unknown }>): TextPart {
  const text = typeof message.content === "string" ? message.content : message.content.filter((block) => block.type === "text").map((block) => block.type === "text" ? block.text : "").join("");
  return { label, text, extra: estimateTokens(message) - chars4.count(text) };
}
/** One owner for role conversion, per-message boundaries and nontext/image estimates. */
function messageText(message: RequestMessage): MessageText {
  switch (message.role) {
    case "system": return { parts: [] };
    case "assistant": {
      const parts: TextPart[] = [];
      let text = "", thinking = "";
      for (const block of message.content) {
        if (block.type === "text") text += block.text;
        else if (block.type === "thinking") thinking += block.thinking;
        else if (block.type === "toolCall") parts.push({ label: "TOOL CALLS", text: block.name + JSON.stringify(block.arguments), extra: 0 });
      }
      parts.push({ label: "ASSISTANT", text, extra: 0 });
      const reasoning: unknown = message.usage?.reasoning;
      return { parts, thinking: {
        model: { provider: message.provider, api: message.api, id: message.model }, text: thinking,
        reported: typeof reasoning === "number" && Number.isFinite(reasoning) && reasoning >= 0 ? reasoning : 0,
      } };
    }
    case "bashExecution":
    case "branchSummary":
    case "compactionSummary": {
      const converted = convertToLlm([message])[0];
      return { parts: converted ? [contentPart(message.role === "bashExecution" ? "BASH" : "COMPACTED", converted)] : [] };
    }
    default: return { parts: [contentPart(message.role === "user" ? "USER" : message.role === "toolResult" ? "TOOL RESULTS" : "OTHER", message)] };
  }
}
function partTokens(part: TextPart, counter: TextCounter): number { return counter.count(part.text) + part.extra; }
function thoughtTokens(thought: NonNullable<MessageText["thinking"]>, counter: TextCounter): number { return Math.max(counter.count(thought.text), thought.reported); }
function eligible(thought: ModelIdentity, model: ModelIdentity | undefined): boolean {
  return !model || (thought.provider === model.provider && thought.api === model.api && thought.id === model.id);
}

/** Keep only the model-facing text of changed messages. No details, signatures, IDs or image data. */
export function displayParts(message: RequestMessage, model: ModelIdentity | undefined): DisplayPart[] {
  const counter = counterForModel(model);
  const { parts, thinking } = messageText(message);
  const result = parts.filter((part) => part.text || part.extra).map((part) => ({
    label: part.label, tokens: partTokens(part, counter), text: part.text,
  }));
  if (thinking && eligible(thinking.model, model) && (thinking.text || thinking.reported)) {
    result.push({ label: "THINKING", tokens: thoughtTokens(thinking, counter), text: thinking.text });
  }
  return result;
}

interface MeasuredMessage { parts: readonly ContextPart[]; thinking?: { model: ModelIdentity; tokens: number } }

export class ContextMeter {
  /**
   * Each message's measure, by counter. Pi gives a session's messages as the same
   * objects each time it projects the branch (session-manager.js,
   * sessionEntryToContextMessages), and a message does not change once it is in the
   * session, so the branch is measured again by adding up, counting only messages not
   * measured yet. A message Pi makes anew for each projection (a summary, a custom or
   * edited message) is measured again, its texts through the counters' memo (up to
   * MAX_COUNTS of them in state/tokenizers.ts). Only numbers are kept, and only while Pi
   * keeps the message.
   */
  private readonly measured = new WeakMap<RequestMessage, Map<CounterId, MeasuredMessage>>();

  measure(messages: readonly RequestMessage[], prompt: string, tools: readonly Tool[], model: ModelIdentity | undefined): ContextPart[] {
    return atOnce(this.measuring(messages, prompt, tools, model));
  }

  /** Yield between messages so that a long measure need not block Pi's event loop. */
  *measuring(messages: readonly RequestMessage[], prompt: string, tools: readonly Tool[], model: ModelIdentity | undefined): Generator<void, ContextPart[]> {
    const counter = counterForModel(model), totals = new Map<string, number>();
    const add = (label: string, tokens: number) => totals.set(label, (totals.get(label) ?? 0) + tokens);
    add("SYSTEM", textTokens(prompt, counter));
    yield;
    add("TOOLS", tools.reduce((sum, tool) => sum + toolTokens(tool, counter), 0));
    yield;
    for (const message of messages) {
      const contribution = this.measureMessage(message, counter);
      for (const part of contribution.parts) add(part.label, part.tokens);
      const thought = contribution.thinking;
      if (thought && eligible(thought.model, model)) add("THINKING", thought.tokens);
      yield;
    }
    return [...totals].filter(([, tokens]) => tokens > 0).map(([label, tokens]) => ({ label, tokens })).sort((a, b) => b.tokens - a.tokens);
  }

  private measureMessage(message: RequestMessage, counter: TextCounter): MeasuredMessage {
    let byCounter = this.measured.get(message);
    if (!byCounter) this.measured.set(message, (byCounter = new Map()));
    let result = byCounter.get(counter.id);
    if (!result) {
      const { parts, thinking } = messageText(message);
      result = { parts: parts.map((part) => ({ label: part.label, tokens: partTokens(part, counter) })) };
      if (thinking) result.thinking = { model: thinking.model, tokens: thoughtTokens(thinking, counter) };
      byCounter.set(counter.id, result);
    }
    return result;
  }
}
