/** Three independent readings: live equipment, the recorded branch, and one observed input. */
import type { Tool } from "@earendil-works/pi-ai";
import type { ContextUsage, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type ContextPart, ContextMeter, nextRequestModel, toolTokens } from "../state/context.ts";
import { prepareRequestCapture, systemOf, type RequestSnapshot } from "../state/request-context.ts";
import { chars4, counterForModel, type TextCounter } from "../state/tokenizers.ts";
import { type Running, startTurns } from "../state/turns.ts";
import type { PieBoyState, Versioned } from "../state/core.ts";
import type { FeatureEnv } from "./env.ts";

export const CONTEXT_PANEL = "context";
export interface LoadoutData extends Versioned {
  prompt: string;
  tools: readonly Tool[];
  counter: TextCounter;
  contextParts: readonly ContextPart[];
  window: number;
}
export interface ContextData extends LoadoutData {
  hasContext: boolean;
  /** The recorded branch's parts are not yet known. */
  counting: boolean;
  reportedUsage?: ContextUsage;
  observing: boolean;
  last?: RequestSnapshot;
  captureWarning?: string;
}
interface ContextFeature {
  pi: ExtensionAPI;
  env: FeatureEnv;
  data: ContextData;
  loadout: LoadoutData;
  declarations?: string;
  key?: readonly unknown[];
  counting?: Running;
  pending?: Generator<void, RequestSnapshot>;
  timer?: ReturnType<typeof setImmediate>;
  measuringInput?: Running;
  snapshot?: RequestSnapshot;
  discard: Set<() => void>;
}

const features = new WeakMap<PieBoyState, ContextFeature>();
const NONE: Readonly<ContextData> = Object.freeze({
  version: 0, prompt: "", tools: [], counter: chars4, contextParts: [], window: 0,
  counting: false, hasContext: false, observing: false,
});
const meter = new ContextMeter();

/** Resolve the live counter without measuring the prompt and tools just to name it. */
export function loadoutModel(state: PieBoyState): Pick<LoadoutData, "counter" | "window"> {
  const ctx = features.get(state)?.env.context();
  if (!ctx) return NONE;
  const routed = ctx.model?.api === "pi-virtual" ? contextData(state) : undefined;
  const counter = routed?.counter ?? counterForModel(ctx.model);
  const window = routed?.window ?? ctx.model?.contextWindow ?? 0;
  return { counter, window };
}

/** Pi can change a definition or enable/disable a tool without appending a session entry. */
export function loadoutData(state: PieBoyState): Readonly<LoadoutData> {
  const feature = features.get(state);
  const ctx = feature?.env.context();
  if (!ctx || !feature) return NONE;
  const live = feature.loadout;
  const prompt = ctx.getSystemPrompt();
  const active = new Set(feature.pi.getActiveTools());
  const tools = feature.pi.getAllTools().filter((tool) => active.has(tool.name));
  const declarations = JSON.stringify(tools.map(({ name, description, parameters }) => [name, description, parameters]));
  const { counter, window } = loadoutModel(state);
  if (feature.declarations !== declarations || live.prompt !== prompt || live.counter !== counter || live.window !== window) {
    const contextParts = [
      { label: "SYSTEM", tokens: counter.count(prompt) },
      { label: "TOOLS", tokens: tools.reduce((sum, tool) => sum + toolTokens(tool, counter), 0) },
    ].filter((p) => p.tokens > 0).sort((a, b) => b.tokens - a.tokens);
    Object.assign(live, { prompt, tools, counter, contextParts, window });
    feature.declarations = declarations;
    live.version++;
  }
  return live;
}

function invalidate(feature: ContextFeature): void {
  feature.key = undefined;
  feature.counting?.cancel();
  feature.counting = undefined;
  feature.env.changed(feature.data);
}

/** Cached rendering of an input has the same lifetime as its text, even on a hidden page. */
export function onInputDiscard(state: PieBoyState, drop: () => void): void {
  features.get(state)?.discard.add(drop);
}

/** Discard both published evidence and any input still being measured. */
function forget(feature: ContextFeature): void {
  if (feature.timer) clearImmediate(feature.timer);
  feature.timer = undefined;
  feature.pending = undefined;
  feature.measuringInput?.cancel();
  feature.measuringInput = undefined;
  feature.snapshot = undefined;
  feature.data.last = undefined;
  feature.data.observing = false;
  feature.data.captureWarning = undefined;
  for (const drop of feature.discard) drop();
}

const CAPTURE_FAILED = "Input observation unavailable";
/** A malformed extension message must not take Pi down, even in a later turn. */
function* safely(steps: Generator<void, RequestSnapshot>): Generator<void, RequestSnapshot | undefined> {
  try { return yield* steps; }
  catch { return undefined; }
}

function measureInput(feature: ContextFeature): void {
  const steps = feature.pending;
  if (!steps) return;
  if (feature.timer) clearImmediate(feature.timer);
  feature.timer = undefined;
  feature.pending = undefined;
  const measuring = startTurns(safely(steps), (snapshot) => {
    feature.measuringInput = undefined;
    feature.data.observing = false;
    feature.snapshot = snapshot;
    if (!snapshot) feature.data.captureWarning = CAPTURE_FAILED;
    invalidate(feature);
  });
  if (!measuring.finished) feature.measuringInput = measuring;
}

export function contextData(state: PieBoyState): Readonly<ContextData> {
  const feature = features.get(state);
  if (!feature) return NONE;
  measureInput(feature);
  read(feature);
  return feature.data;
}

export function contextUsage(state: PieBoyState): ContextUsage | undefined {
  return contextData(state).reportedUsage;
}

function read(feature: ContextFeature): void {
  const ctx = feature.env.context();
  if (!ctx) return;
  const selected = ctx.model;
  const session = ctx.sessionManager;
  const key = [session.getSessionId(), session.getLeafId(), selected?.provider, selected?.api, selected?.id, selected?.contextWindow];
  if (feature.key && key.every((value, index) => value === feature.key![index])) return;
  const { messages } = session.buildSessionProjection();
  const { prompt, tools } = systemOf(messages);
  const model = nextRequestModel(selected, messages);
  const data = feature.data;
  const last = feature.snapshot;
  data.last = last && (last.leafId === null ? !messages.length : session.getBranch().some((entry) => entry.id === last.leafId)) ? last : undefined;
  const reportedUsage = ctx.getContextUsage();
  Object.assign(data, {
    prompt, tools, counter: counterForModel(model), window: reportedUsage?.contextWindow ?? selected?.contextWindow ?? 0,
    hasContext: messages.length > 0, reportedUsage,
  });
  feature.counting?.cancel();
  let later = false;
  const counting = startTurns(meter.measuring(messages, prompt, tools, model), (parts) => {
    feature.counting = undefined;
    data.contextParts = parts;
    data.counting = false;
    if (later) feature.env.changed(data);
  });
  later = true;
  if (!counting.finished) {
    data.contextParts = [];
    data.counting = true;
    feature.counting = counting;
  }
  data.version++;
  feature.key = key;
}

export function setupContext(pi: ExtensionAPI, env: FeatureEnv): void {
  const feature: ContextFeature = { pi, env, discard: new Set(), data: { ...NONE }, loadout: { ...NONE } };
  features.set(env.state, feature);
  // The settled reference is reused through retry/continue. Sample it at the hook.
  let runOptions: { hiddenTools?: readonly string[]; forceSystemPrompt?: string } | undefined;
  const changed = () => invalidate(feature);
  const reset = () => { forget(feature); changed(); };
  pi.on("session_start", () => { runOptions = undefined; reset(); });
  pi.on("before_agent_start", (event) => { runOptions = event.systemPromptOptions; });
  pi.on("context_with_system", (event, ctx) => {
    if (!ctx.hasUI) return;
    forget(feature);
    try {
      const session = ctx.sessionManager;
      feature.pending = prepareRequestCapture(meter, session.buildSessionProjection(), event.messages, {
        leafId: session.getLeafId(),
        forced: runOptions?.forceSystemPrompt === undefined ? undefined : ctx.getSystemPrompt(),
        hidden: new Set(runOptions?.hiddenTools),
        model: ctx.model && {
          provider: ctx.model.provider, api: ctx.model.api, id: ctx.model.id,
          contextWindow: ctx.model.api === "pi-virtual" ? ctx.getContextUsage()?.contextWindow ?? ctx.model.contextWindow : ctx.model.contextWindow,
        },
      });
      feature.data.observing = true;
      feature.timer = setImmediate(() => measureInput(feature));
      feature.timer.unref?.();
    } catch {
      feature.data.captureWarning = CAPTURE_FAILED;
    }
    changed();
  });
  pi.on("session_compact", reset);
  pi.on("session_tree", changed);
  pi.on("message_end", changed);
  pi.on("turn_end", changed);
  pi.on("agent_end", changed);
  pi.on("model_select", changed);
  pi.on("agent_settled", () => { runOptions = undefined; });
  pi.on("session_shutdown", () => {
    forget(feature);
    feature.counting?.cancel();
    runOptions = undefined;
    features.delete(env.state);
  });
}
