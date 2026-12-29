/**
 * INV shows the current loadout: the prompt, the tools and the skills Pi would give the
 * model now, read from the shared loadout (features/context.ts loadoutData), so they can
 * be checked before any instruction is sent and an earlier input never stands in for them.
 * It owns only inventory presentation: picks, namespace folds, skill metadata and bounded
 * background reads of skill files.
 */
import { readFile } from "node:fs/promises";
import { parseFrontmatter, stripFrontmatter, type ExtensionAPI, type ToolNamespace } from "@earendil-works/pi-coding-agent";
import { textTokens, toolTokens } from "../state/context.ts";
import { type PieBoyState, sanitize, type Versioned } from "../state/core.ts";
import type { FeatureEnv } from "./env.ts";
import type { TextCounter } from "../state/tokenizers.ts";
import { startTurns } from "../state/turns.ts";
import { loadoutData, loadoutModel, type LoadoutData } from "./context.ts";

/** A part of the system prompt: its instruction text, or one of its named sections. */
export interface PromptPart {
  label: string;
  /** Unique within the prompt: the label, or the label with its occurrence number from the second on. */
  key: string;
  text: string;
  tokens: number;
}

export interface PromptInventory {
  counterId: TextCounter["id"];
  /** The prompt Pi reports for the current loadout. */
  text: string;
  tokens: number;
  parts: PromptPart[];
  /** Tokens in no part: the separators and any text outside the sections, which an extension may have written. */
  rest: number;
}

export interface ToolItem {
  name: string;
  description: string;
  /** Active in Pi now, before any per-input transformations. */
  active: boolean;
  exposure: string;
  /** Tokens of the current definition (name, description, parameters). */
  tokens: number;
  parameters: unknown;
  /** The loadout's constrained-sampling setting, when it has one. */
  constrainedSampling?: unknown;
  guidelines: readonly string[];
  source: string;
  /**
   * The heading the tool is listed under: its namespace (such as one MCP server),
   * shared by the namespace's tools. None when all of them are hidden (see toolGroups).
   */
  namespace?: ToolGroup;
}

/** A namespace that groups tools (Pi's ToolNamespace). */
export interface ToolGroup {
  name: string;
  /** What the list calls the namespace: its aliases as Pi gives them, or its name (see NamespaceFields). */
  label: string;
  description: string;
  instructions: string;
}

/** A skill; its version changes when its file has been read. */
export interface SkillItem extends Versioned {
  name: string;
  description: string;
  filePath: string;
  /**
   * In the skill list of the current prompt (Pi writes one block per skill that the model
   * may load, and an extension may remove that section). Undefined while there is no prompt.
   */
  listed?: boolean;
  /** Whether the model may load the skill, as its file says; undefined until the file is read. */
  invocable?: boolean;
  /** The prompt block and the whole file. Undefined while pending, null if counting failed. */
  tokens?: number | null;
  bodyTokens?: number | null;
  bodyError?: string;
}

/** Keep one original snapshot: LOAD includes frontmatter and original line endings. */
type LoadedSkill = Omit<SkillItem, "listed" | "tokens" | "bodyTokens"> & { raw?: string };

interface SkillView extends Versioned {
  prompt: string;
  counter: TextCounter;
  items: SkillItem[];
  known: boolean;
}

/** One pie-boy instance's inventory. */
interface Inventory {
  pi: ExtensionAPI;
  env: FeatureEnv;
  /** Derived prompt and skill views, not additional sources of loadout state. */
  prompt?: PromptInventory;
  skillView?: SkillView;
  skills: LoadedSkill[];
  /** Whether the skills have been given yet. */
  skillsKnown: boolean;
  toolList: ToolList;
  /** Changes whenever the skills or the picked part or skill change. */
  version: number;
  /** The key of the picked part; none: the whole prompt. */
  part?: string;
  folds: Folds;
  skill?: string;
}

/** The tools and the pick among them, which the tool list and the detail beside it show. */
interface ToolList extends Versioned {
  items: ToolItem[];
  key: string;
  /** The fields read of each tool when the items were built. */
  fields: readonly ToolFields[];
  /** The picked tool, one that the tool list shows. */
  tool?: string;
  /** The picked namespace's name; a tool and a namespace are not picked at once. */
  toolGroup?: string;
}

/** Which namespaces list their tools under their heading. Only the tool list reads it. */
export interface Folds extends Versioned {
  /** The names of the namespaces whose tools are listed; none at first. */
  expanded: ReadonlySet<string>;
}

/** Each pie-boy instance's inventory, by its PieBoyState (see FeatureEnv). */
const inventories = new WeakMap<PieBoyState, Inventory>();

/** The tools before setupInventory. */
const NO_TOOLS: readonly ToolItem[] = [];

/** Derive the prompt only when its text or counter changes. */
function promptView(inv: Inventory, current: Readonly<LoadoutData>): PromptInventory {
  if (!inv.prompt || inv.prompt.text !== current.prompt || inv.prompt.counterId !== current.counter.id) {
    inv.prompt = measurePrompt(current.prompt, current.counter);
  }
  // Validate before a panel compares its version key, so a removed part cannot reappear selected.
  if (inv.part !== undefined && !inv.prompt.parts.some((part) => part.key === inv.part)) {
    inv.part = undefined;
    inv.version++;
  }
  return inv.prompt;
}

/** The current prompt; undefined before setupInventory, and while Pi gives no prompt. */
export function prompt(state: PieBoyState): PromptInventory | undefined {
  const inv = inventories.get(state);
  if (!inv) return undefined;
  const view = promptView(inv, loadoutData(state));
  return view.text ? view : undefined;
}

/** Text-only panels never request token counts. */
export function skillFiles(state: PieBoyState): readonly LoadedSkill[] {
  return inventories.get(state)?.skills ?? [];
}

export function skillPreview(item: LoadedSkill): string | undefined {
  return item.raw === undefined ? undefined : sanitize(skillBodyPreview(item.raw)).replace(/\t/g, "    ");
}

export function skills(state: PieBoyState): SkillView {
  const inv = inventories.get(state);
  const { counter } = loadoutModel(state);
  const prompt = inv?.env.context()?.getSystemPrompt() ?? "";
  if (!inv) return { prompt, counter, known: false, items: [], version: 0 };
  const cached = inv.skillView;
  if (cached && cached.prompt === prompt && cached.counter === counter) return cached;

  const files = inv.skills;
  const blocks = skillBlocks(prompt);
  const items = files.map(({ raw, ...metadata }) => ({
    ...metadata, listed: prompt ? blocks.has(metadata.name) : undefined,
    tokens: blocks.has(metadata.name) ? undefined : 0,
  }));
  const view: SkillView = { prompt, counter, items, known: inv.skillsKnown, version: 0 };
  inv.skillView = view;
  // startTurns runs its first slice synchronously. Leave the first frame free for text.
  if (items.length) setImmediate(() => {
    if (inv.skillView !== view) return;
    startTurns(countSkills(inv, view, files, blocks), (counted) => {
      if (inv.skillView !== view) return;
      view.items = counted;
      inv.env.changed(view);
    });
  });
  return view;
}

/**
 * The tools, rebuilt when the set of tools, of active tools, the exposures, the
 * namespaces or a tool's definition change. Panels call this while drawing; reading
 * the two lists is cheap next to drawing.
 *
 * Pi's MCP extension registers the tools of a disabled server again as hidden, and
 * the tools of a reconnected server again with a new namespace (whose instructions
 * may differ), so the exposures and the namespaces' fields are compared. The fields
 * are compared, not the objects: Pi does not say whether a namespace object is ever
 * changed or replaced by an equal one. Comparing a string with itself takes no
 * time whatever its length, so long instructions cost nothing while Pi hands the
 * same ones. A tool registered again under its name replaces its definition, so the
 * parts of the definition the items show are compared the same way.
 *
 * The active tools, and the definitions shown for them, are the current loadout's;
 * the other registered tools show their registered definitions.
 */
export function tools(state: PieBoyState): readonly ToolItem[] {
  const inv = inventories.get(state);
  if (!inv) return NO_TOOLS;
  const current = loadoutData(state);
  const list = inv.toolList;
  /** The loadout's definition of each active tool. */
  const loadout = new Map(current.tools.map((tool) => [tool.name, tool]));
  const all = inv.pi.getAllTools();
  const key = `${current.version}\n${current.counter.id}\n${all.map((tool) => `${tool.name}\t${tool.exposure}`).join("\n")}\n\n${[...loadout.keys()].join("\n")}`;
  /** The loadout's definition of an active tool, or the registered one. */
  const said = (tool: (typeof all)[number]) => loadout.get(tool.name) ?? tool;
  const fields = all.map((tool): ToolFields => ({
    description: said(tool).description,
    parameters: said(tool).parameters,
    constrainedSampling: loadout.get(tool.name)?.constrainedSampling,
    guidelines: tool.promptGuidelines,
    source: tool.sourceInfo?.path,
    namespace: namespaceFields(tool.namespace),
  }));
  if (key === list.key && fields.every((tool, index) => sameTool(tool, list.fields[index]))) return list.items;
  const groups = toolGroups(all, fields.map((tool) => tool.namespace));
  list.key = key;
  list.fields = fields;
  list.items = all.map((tool, index) => ({
    name: sanitize(tool.name),
    description: sanitize(said(tool).description ?? ""),
    active: loadout.has(tool.name),
    exposure: tool.exposure,
    tokens: toolTokens({ name: tool.name, description: said(tool).description, parameters: said(tool).parameters }, current.counter),
    parameters: said(tool).parameters,
    ...(fields[index]!.constrainedSampling !== undefined ? { constrainedSampling: fields[index]!.constrainedSampling } : {}),
    guidelines: (tool.promptGuidelines ?? []).map(sanitize),
    source: sanitize(tool.sourceInfo?.path ?? ""),
    namespace: tool.namespace && groups.get(tool.namespace.name),
  }));
  // A pick whose row the tool list no longer shows goes: the tool went, or moved under
  // a folded heading; the heading went.
  const listed = (tool: ToolItem) => toolListed(inv.folds, tool);
  if (list.tool !== undefined && !list.items.some((tool) => tool.name === list.tool && listed(tool))) list.tool = undefined;
  if (list.toolGroup !== undefined && !groups.has(list.toolGroup)) list.toolGroup = undefined;
  list.version++;
  return list.items;
}

/** What a ToolGroup is built from: the fields read of a namespace. */
interface NamespaceFields {
  name: string;
  /**
   * The namespace's aliases as Pi gives them, joined; its name when it has none. An
   * alias is another name scripts may look the namespace up by; Pi's MCP extension
   * gives the server's name as one (`knowledge-finder` for `mcp__knowledge_finder`).
   * No API hands extensions the names of the configured MCP servers.
   */
  label: string;
  description?: string;
  instructions?: string;
}

function namespaceFields(namespace: ToolNamespace | undefined): NamespaceFields | undefined {
  if (!namespace) return undefined;
  const { name, aliases, description, instructions } = namespace;
  return { name, label: aliases?.length ? aliases.join(", ") : name, description, instructions };
}

function sameFields(a: NamespaceFields | undefined, b: NamespaceFields | undefined): boolean {
  if (!a || !b) return a === b;
  return (Object.keys(a) as (keyof NamespaceFields)[]).every((field) => a[field] === b[field]);
}

/** What a ToolItem is built from beside the name and the exposure: the values read of a tool. */
interface ToolFields {
  description?: string;
  parameters: unknown;
  constrainedSampling?: unknown;
  guidelines?: readonly string[];
  source?: string;
  namespace?: NamespaceFields;
}

function sameTool(a: ToolFields, b: ToolFields | undefined): boolean {
  return (
    b !== undefined &&
    a.description === b.description &&
    a.parameters === b.parameters &&
    a.constrainedSampling === b.constrainedSampling &&
    a.guidelines === b.guidelines &&
    a.source === b.source &&
    sameFields(a.namespace, b.namespace)
  );
}

/**
 * One ToolGroup per namespace name, shared by its tools, for the namespaces with a
 * tool that is not hidden.
 *
 * A namespace whose tools are all hidden gets no group, since the agent cannot reach
 * any of them: Pi's MCP extension registers the tools of a server disabled in /mcp
 * again as hidden, and the tools do not tell that server from a connected one whose
 * tools are all configured hidden. Tools a server stopped offering stay registered
 * as hidden with the namespace of the connection that offered them, so a name can
 * come with several namespace objects; the group is built from one that a tool which
 * is not hidden carries. `fields` are the namespaces' fields, by tool.
 */
function toolGroups(all: readonly { exposure: string }[], fields: readonly (NamespaceFields | undefined)[]): Map<string, ToolGroup> {
  const chosen = new Map<string, NamespaceFields>();
  all.forEach((tool, index) => {
    const namespace = fields[index];
    if (namespace && tool.exposure !== "hidden") chosen.set(namespace.name, namespace);
  });
  const groups = new Map<string, ToolGroup>();
  for (const [name, namespace] of chosen) {
    groups.set(name, {
      name: sanitize(name),
      label: sanitize(namespace.label),
      description: sanitize(namespace.description ?? ""),
      instructions: sanitize(namespace.instructions ?? ""),
    });
  }
  return groups;
}

/** Changes whenever the prompt, the skills or the picked part or skill change. */
export function version(state: PieBoyState): number {
  const inv = inventories.get(state);
  if (!inv) return 0;
  const current = loadoutData(state);
  promptView(inv, current);
  return inv.version + current.version;
}

/** Changes whenever the tools or the picked tool or namespace change; read it after tools(). */
export function toolsVersion(state: PieBoyState): number {
  tools(state);
  return inventories.get(state)?.toolList.version ?? 0;
}

export function picks(state: PieBoyState): { part?: string; tool?: string; toolGroup?: string; skill?: string } {
  const inv = inventories.get(state);
  return inv ? { part: inv.part, tool: inv.toolList.tool, toolGroup: inv.toolList.toolGroup, skill: inv.skill } : {};
}

/** No namespace expanded, before setupInventory. Never changed. */
const NO_FOLDS: Readonly<Folds> = Object.freeze({ expanded: new Set<string>(), version: 0 });

export function folds(state: PieBoyState): Readonly<Folds> {
  return inventories.get(state)?.folds ?? NO_FOLDS;
}

/** Whether the tool list has a row for the tool: it is outside namespaces, or its namespace is expanded. */
export function toolListed(folds: Readonly<Folds>, tool: ToolItem): boolean {
  return !tool.namespace || folds.expanded.has(tool.namespace.name);
}

/** Show one part of the prompt by its key, or the whole prompt (none). */
export function pickPart(state: PieBoyState, key: string | undefined): void {
  const inv = inventories.get(state);
  if (!inv || inv.part === key) return;
  inv.part = key;
  inv.env.changed(inv);
}

export function pickTool(state: PieBoyState, name: string | undefined): void {
  const inv = inventories.get(state);
  if (!inv || (inv.toolList.tool === name && inv.toolList.toolGroup === undefined)) return;
  inv.toolList.tool = name;
  inv.toolList.toolGroup = undefined;
  inv.env.changed(inv.toolList);
}

/** Pick a namespace of tools by its name. */
export function pickToolGroup(state: PieBoyState, name: string | undefined): void {
  const inv = inventories.get(state);
  if (!inv || (inv.toolList.toolGroup === name && inv.toolList.tool === undefined)) return;
  inv.toolList.toolGroup = name;
  inv.toolList.tool = undefined;
  inv.env.changed(inv.toolList);
}

/** List a namespace's tools under its heading, or stop listing them. */
export function toggleToolGroup(state: PieBoyState, name: string): void {
  const inv = inventories.get(state);
  if (!inv) return;
  const expanded = new Set(inv.folds.expanded);
  if (!expanded.delete(name)) expanded.add(name);
  inv.folds.expanded = expanded;
  inv.env.changed(inv.folds);
}

export function pickSkill(state: PieBoyState, name: string | undefined): void {
  const inv = inventories.get(state);
  if (!inv || inv.skill === name) return;
  inv.skill = name;
  inv.env.changed(inv);
}

export function setupInventory(pi: ExtensionAPI, env: FeatureEnv): void {
  const inv: Inventory = {
    pi, env, skills: [], skillsKnown: false,
    toolList: { items: [], key: "", fields: [], version: 0 },
    version: 0, folds: { expanded: new Set(), version: 0 },
  };
  inventories.set(env.state, inv);
  pi.on("session_shutdown", () => {
    inv.skillView = undefined;
    inv.skills = [];
  });
  // Pi loads its skills when a session starts, and again on /reload, which starts it again.
  pi.on("session_start", () => {
    // Use the registered paths, never a <location> copied from arbitrary prompt text.
    inv.skills = pi.getCommands().filter((command) => command.source === "skill").map((command) => ({
      name: sanitize(command.name.replace(/^skill:/, "")),
      description: sanitize(command.description ?? ""),
      filePath: command.sourceInfo.path,
      version: 0,
    }));
    inv.skillView = undefined;
    inv.skillsKnown = true;
    if (inv.skill !== undefined && !inv.skills.some((item) => item.name === inv.skill)) inv.skill = undefined;
    void readBodies(inv, inv.skills);
    inv.env.changed(inv);
  });
}

/** Labels of the sections Pi writes itself. */
const SECTION_LABELS: Readonly<Record<string, string>> = {
  tools: "TOOL LIST",
  rules: "RULES",
  docs: "PI DOCS",
  addendum: "ADDENDUM",
  project_context: "PROJECT CONTEXT",
  skills: "SKILL LIST",
  cwd: "CWD",
};

/** A section of a rendered prompt: the line `<name>` to the line `</name>`, both included. */
interface RenderedSection {
  name: string;
  /** The first character of the line `<name>`. */
  start: number;
  /** Just past the line `</name>`. */
  end: number;
}

/**
 * The prompt's sections in text order. Pi frames each one as `<name>` and `</name>`
 * lines around its body (core/system-prompt.js). The fences of the text before the first
 * section are followed, since a prompt file may show a frame as a fenced example. Inside
 * and between sections they are not: a section ends at its first `</name>` line even when
 * a fence quotes that line, because reading fences there lets one unbalanced fence hide
 * every section after it, while a misjudged end only leaves text outside the parts, where
 * the panel still counts it.
 */
function renderedSections(text: string): RenderedSection[] {
  const sections: RenderedSection[] = [];
  /** The fence of the text before the first section. Never set once a section is found. */
  let fence: string | undefined;
  const pattern = /^<([a-z][a-z0-9_-]*)>$|^ {0,3}(`{3,}|~{3,})([^\n]*)$/gm;
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    const name = match[1];
    if (name === undefined) {
      // A fence line: it opens a block or closes the open one.
      if (sections.length === 0) fence = fenceAfter(fence, match[0]);
      continue;
    }
    if (fence !== undefined) continue;
    const closing = `\n</${name}>`;
    const close = text.indexOf(closing, pattern.lastIndex);
    if (close === -1) continue;
    const end = close + closing.length;
    // The closing line ends its section unless something follows it on the same line.
    if (end < text.length && text[end] !== "\n") continue;
    sections.push({ name, start: match.index, end });
    pattern.lastIndex = end;
  }
  return sections;
}

/** The fence after `line`: a fence line opens one, and a line of the same character and at least its length closes it. */
function fenceAfter(fence: string | undefined, line: string): string | undefined {
  const fenced = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!fenced) return fence;
  const marker = fenced[1]!;
  if (fence === undefined) return marker;
  return marker[0] === fence[0] && marker.length >= fence.length && fenced[2]!.trim() === "" ? undefined : fence;
}

/** The prompt, by the sections rendered into it. */
function measurePrompt(text: string, counter: TextCounter): PromptInventory {
  const tokens = textTokens(text, counter);
  const sections = renderedSections(text);
  /** Tokens up to `end`: a part costs the difference of two prefixes, so the parts and the rest add up to the whole. */
  const prefix = (end: number) => textTokens(text.slice(0, end), counter);
  const parts: PromptPart[] = [];
  const occurrences = new Map<string, number>();
  const add = (label: string, start: number, end: number) => {
    const part = text.slice(start, end).trimEnd();
    if (!part) return;
    const occurrence = (occurrences.get(label) ?? 0) + 1;
    occurrences.set(label, occurrence);
    const key = occurrence === 1 ? label : `${label} #${occurrence}`;
    parts.push({ label, key, text: part, tokens: prefix(end) - prefix(start) });
  };
  // Pi writes the preamble, its own or an extension's, before the first section and without a tag.
  add("PREAMBLE", 0, sections[0]?.start ?? text.length);
  for (const section of sections) add(SECTION_LABELS[section.name] ?? `<${section.name}>`, section.start, section.end);
  const counted = parts.reduce((sum, part) => sum + part.tokens, 0);
  return { counterId: counter.id, text, tokens, parts, rest: Math.max(0, tokens - counted) };
}

/** One block of Pi's skill list: a `<skill>` element holding the skill's name, description and file. */
const SKILL_BLOCK = / {2}<skill>\n[\s\S]*?\n {2}<\/skill>/g;
const SKILL_BLOCK_NAME = /<name>([^<]*)<\/name>/;

/** Use the same section boundaries as PROMPT, without counting the entire prompt. */
function skillBlocks(prompt: string): Map<string, string> {
  const section = renderedSections(prompt).find(part => part.name === "skills");
  const blocks = new Map<string, string>();
  if (!section) return blocks;
  for (const [block] of prompt.slice(section.start, section.end).matchAll(SKILL_BLOCK)) {
    const name = SKILL_BLOCK_NAME.exec(block)?.[1];
    if (name !== undefined) blocks.set(unescapeXml(name), block);
  }
  return blocks;
}

/** Publish the numbers together with the redraw, never a half-counted list. */
function* countSkills(inv: Inventory, view: SkillView, files: LoadedSkill[], blocks: Map<string, string>): Generator<void, SkillItem[]> {
  const counted: SkillItem[] = [];
  for (const [index, item] of view.items.entries()) {
    if (inv.skillView !== view) break;
    const block = blocks.get(item.name);
    const raw = files[index]!.raw;
    counted.push({
      ...item,
      tokens: block === undefined ? 0 : skillTokens(view.counter, block),
      bodyTokens: raw === undefined ? undefined : skillTokens(view.counter, raw),
    });
    yield;
  }
  return counted;
}

/** A failed count must not hide readable text or stop the remaining rows. */
function skillTokens(counter: TextCounter, text: string): number | null {
  try {
    return counter.count(text);
  } catch {
    return null;
  }
}

/** The five characters Pi writes as entities into its skill list (core/skills.js). */
const XML_ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function unescapeXml(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|apos);/g, (_match, name: string) => XML_ENTITIES[name]!);
}

async function readBodies(inv: Inventory, items: LoadedSkill[]): Promise<void> {
  for (const item of items) {
    // A newer set of skills replaced this one.
    if (inv.skills !== items) return;
    try {
      const text = await readFile(item.filePath, "utf8");
      item.raw = text;
      item.invocable = skillInvocable(text);
    } catch (error) {
      item.bodyError = sanitize(String((error as Error)?.message ?? error));
    }
    if (inv.skills !== items) return;
    inv.skillView = undefined;
    inv.env.changed(item);
  }
}

/** Whether the model may load the skill: its frontmatter does not say `disable-model-invocation: true` (as Pi reads it). */
function skillInvocable(text: string): boolean | undefined {
  try {
    return parseFrontmatter(text).frontmatter["disable-model-invocation"] !== true;
  } catch {
    return undefined;
  }
}

/** SDK extraction accepts any newline + --- prefix; never let that consume body text. */
function skillBodyPreview(text: string): string {
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const end = normalized.indexOf("\n---", 3);
  if (!/^---[ \t]*\n/.test(normalized) || end < 0 || !/^---[ \t]*(?:\n|$)/.test(normalized.slice(end + 1))) return text;
  try { return stripFrontmatter(text); } catch { return text; }
}
