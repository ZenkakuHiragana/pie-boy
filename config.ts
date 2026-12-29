import { lstatSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { parseJsonText, writtenKeys, writtenObject } from "./jsonc.ts";
import { parseKeybindings, type KeybindingsConfig } from "./keybindings.ts";
import { type Arrangement, type LayoutNode, type Share, shareFraction, shareProblem } from "./screen/layout-rules.ts";

/**
 * A program to run in a terminal panel (panels/terminal.ts). Its panel's id is
 * "terminal:" followed by its name in `terminals` (terminal:lazygit); `tabs` places it.
 */
export interface TerminalConfig {
  /** The program, found on PATH as the platform finds it; without it, the user's shell (defaultShell in state/terminal.ts). */
  command?: string;
  /** Always empty without `command`: arguments are a shell's own, and the user's shell differs between machines. */
  args: string[];
  /** "pie-boy" draws its colours with the theme's colours that mean the same (state/terminal-render.ts); "native" as the program asks. */
  theme: "pie-boy" | "native";
}

/**
 * An inner tab of the file's `tabs` (tabs.<tab>.<label>), to put in one of the tabs
 * layout.ts defines: it replaces the tab's inner tab of the same label, or comes after
 * its last one. The layout is written as in layout.ts; without one, an inner tab it
 * replaces keeps its own.
 */
export interface PageConfig {
  tab: string;
  label: string;
  layout?: Arrangement;
}

export interface PieBoyConfig {
  features: { radio: boolean; quest: boolean };
  vitals: { art: "auto" | "pixel-art" | "off" };
  keybindings: KeybindingsConfig;
  terminals: Record<string, TerminalConfig>;
  /** The file's inner tabs, tab by tab, each in the order the file has them. */
  pages: PageConfig[];
}

export const DEFAULT_CONFIG: PieBoyConfig = {
  features: { radio: true, quest: false },
  vitals: { art: "auto" },
  keybindings: {},
  terminals: {},
  pages: [],
};

/** The config's file names in pie-boy/ in Pi's agent directory, in the order one is taken when there are more. */
export const CONFIG_FILES = ["config.json", "config.jsonc", "config.yaml", "config.yml"] as const;

/** A plain object (as JSON and YAML give), else undefined. */
function plainObject(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype ? (value as Record<string, unknown>) : undefined;
}

/** An object of an entry of `terminals` or `tabs`, whose keys are all in `allowed` (any keys without it); throws otherwise. */
function entryObject(value: unknown, path: string, allowed?: readonly string[]): Record<string, unknown> {
  const object = plainObject(value);
  if (!object) throw new Error(path + ": must be an object");
  for (const key of Object.keys(object)) {
    if (allowed && !allowed.includes(key)) throw new Error(path + "." + key + ": no such setting");
  }
  return object;
}

function text(value: unknown, path: string): string {
  if (typeof value !== "string" || value === "") throw new Error(path + ": must be a non-empty string");
  return value;
}

/** A terminal's name, as it appears in its panel id (terminal:name). */
const TERMINAL_NAME = /^[a-z0-9][a-z0-9_-]*$/i;
const TERMINAL_PREFIX = "terminal:";

/** The panel id of the terminal named `name` in the config. */
export function terminalPanelId(name: string): string {
  return TERMINAL_PREFIX + name;
}

/** The terminal name in a panel id, or undefined when the id is not a terminal's. */
export function terminalName(id: string): string | undefined {
  return id.startsWith(TERMINAL_PREFIX) ? id.slice(TERMINAL_PREFIX.length) : undefined;
}

/** One entry of `terminals`; throws at what is not right. */
function terminal(name: string, value: unknown): TerminalConfig {
  const path = "terminals." + name;
  if (!TERMINAL_NAME.test(name)) throw new Error(path + ": a terminal name has letters, digits, - and _, and starts with a letter or digit");
  const entry = entryObject(value, path, ["command", "args", "theme"]);
  const command = Object.hasOwn(entry, "command") ? text(entry.command, path + ".command") : undefined;
  let args: string[] = [];
  if (Object.hasOwn(entry, "args")) {
    if (command === undefined) throw new Error(path + '.args: needs "command"; without it the user\'s shell starts, which differs between machines');
    if (!Array.isArray(entry.args) || !entry.args.every((arg) => typeof arg === "string")) throw new Error(path + ".args: must be an array of strings");
    args = [...entry.args];
  }
  let theme: TerminalConfig["theme"] = "pie-boy";
  if (Object.hasOwn(entry, "theme")) {
    if (entry.theme !== "pie-boy" && entry.theme !== "native") throw new Error(path + '.theme: must be "pie-boy" or "native"');
    theme = entry.theme;
  }
  return command === undefined ? { args, theme } : { command, args, theme };
}

/** Tell `problems` of each key of `object` not in `allowed`, which is ignored. `path` is "" for the file's top. */
function ignoreOthers(object: Record<string, unknown>, path: string, allowed: readonly string[], problems: string[]): void {
  for (const key of writtenKeys(object)) if (!allowed.includes(key)) problems.push((path ? path + "." : "") + key + ": no such setting; ignored");
}

/**
 * A layout node as the file has it. What is wrong stays where it is, so that the rest of
 * the layout (the transcript, for one) is shown: a part that cannot be shown as written
 * becomes a LayoutError, shown in its place (a split whose sizes cannot be shared out
 * as shareProblem tells, as a whole), and a size that is not a share is ignored.
 * `seen`: the panels named so far in this layout, of which one is shown once. `problems`
 * is told each.
 */
function layoutNode(value: unknown, path: string, seen: Set<string>, problems: string[]): LayoutNode {
  const broken = (why: string, size?: Share): LayoutNode => {
    problems.push(path + why + "; shown as LAYOUT ERROR");
    return { error: "LAYOUT ERROR: " + path + why, raw: value, ...(size === undefined ? {} : { size }) };
  };
  const panel = (id: string, size?: Share): LayoutNode => {
    if (seen.has(id)) return broken(": panel " + JSON.stringify(id) + " appears twice in one layout", size);
    seen.add(id);
    return size === undefined ? id : { panel: id, size };
  };
  if (typeof value === "string" && value !== "") return panel(value);
  const node = plainObject(value);
  const kinds = (["panel", "leftToRight", "topToBottom"] as const).filter((key) => node && Object.hasOwn(node, key));
  if (!node || kinds.length !== 1) return broken(": must be a panel id or an object with one of panel, leftToRight or topToBottom");
  const kind = kinds[0]!;
  ignoreOthers(node, path, [kind, "size"], problems);
  let size: Share | undefined;
  if (Object.hasOwn(node, "size")) {
    try {
      if (typeof node.size !== "string") throw new Error();
      shareFraction(node.size);
      size = node.size as Share;
    } catch {
      problems.push(path + '.size: must be a share between 0% and 100%, such as "30%"; ignored');
    }
  }
  const withSize = <T extends object>(base: T) => (size === undefined ? base : { ...base, size });
  if (kind === "panel") return typeof node.panel === "string" && node.panel !== "" ? panel(node.panel, size) : broken(".panel: must be a non-empty string", size);
  const parts = node[kind];
  if (!Array.isArray(parts) || parts.length === 0) return broken("." + kind + ": must be a non-empty array", size);
  const children = parts.map((part, index) => layoutNode(part, path + "." + kind + "[" + index + "]", seen, problems));
  // Read to the end first, so that what is wrong inside is told too.
  const shares = shareProblem(children);
  if (shares !== undefined) return broken("." + kind + ": " + shares, size);
  return kind === "leftToRight" ? withSize({ leftToRight: children }) : withSize({ topToBottom: children });
}

/** A layout as the file has it, read as layoutNode reads a node. A `minWidth` that is not right is ignored, and `wide` is always shown. */
function arrangement(value: unknown, path: string, problems: string[]): Arrangement {
  const split = plainObject(value);
  if (!split || !Object.hasOwn(split, "minWidth")) return layoutNode(value, path, new Set(), problems);
  ignoreOthers(split, path, ["minWidth", "wide", "narrow"], problems);
  let minWidth = split.minWidth;
  if (typeof minWidth !== "number" || !Number.isInteger(minWidth) || minWidth < 1) {
    problems.push(path + ".minWidth: must be a positive integer; wide is always shown");
    minWidth = 0;
  }
  return {
    minWidth: minWidth as number,
    wide: layoutNode(split.wide, path + ".wide", new Set(), problems),
    narrow: layoutNode(split.narrow, path + ".narrow", new Set(), problems),
  };
}

/**
 * The inner tab `label` of the file's tab `tab`. Throws when it is not an object; what
 * else is not right is ignored or, in the layout, shown where it is, and `problems` is told.
 */
function page(tab: string, label: string, value: unknown, problems: string[]): PageConfig {
  if (label === "") throw new Error("tabs." + tab + ": an inner tab needs a non-empty name");
  const path = "tabs." + tab + "." + label;
  const entry = entryObject(value, path);
  ignoreOthers(entry, path, ["layout"], problems);
  const result: PageConfig = { tab, label };
  if (Object.hasOwn(entry, "layout")) result.layout = arrangement(entry.layout, path + ".layout", problems);
  return result;
}

/**
 * The settings in a config's value. A setting that is not right keeps its default and
 * the others are used; `problems` says what was not used and why.
 */
export function parseConfig(value: unknown): { config: PieBoyConfig; problems: string[] } {
  const problems: string[] = [];
  const config: PieBoyConfig = {
    features: { ...DEFAULT_CONFIG.features }, vitals: { ...DEFAULT_CONFIG.vitals },
    keybindings: {}, terminals: {}, pages: [],
  };
  /** The section at `path`, with only the keys `allowed`; a problem for anything else. */
  const section = (value: unknown, path: string, allowed: readonly string[]): Record<string, unknown> | undefined => {
    const object = plainObject(value);
    if (!object) {
      problems.push(path ? path + ": must be an object; its settings keep their defaults" : "the file must hold an object; the defaults are used");
      return undefined;
    }
    ignoreOthers(object, path, allowed, problems);
    return object;
  };
  const setting = <T>(object: Record<string, unknown>, path: string, key: string, valid: (value: unknown) => value is T, what: string, use: (value: T) => void, fallback: unknown): void => {
    if (!Object.hasOwn(object, key)) return;
    const value = object[key];
    if (valid(value)) use(value);
    else problems.push(path + "." + key + ": must be " + what + "; the default, " + JSON.stringify(fallback) + ", is used");
  };
  const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";
  const isArt = (value: unknown): value is PieBoyConfig["vitals"]["art"] => value === "auto" || value === "pixel-art" || value === "off";

  // $schema names the file's schema for an editor, as in Pi's settings.json.
  const root = section(value, "", ["$schema", "features", "vitals", "keybindings", "terminals", "tabs"]);
  if (!root) return { config, problems };
  if (Object.hasOwn(root, "features")) {
    const features = section(root.features, "features", ["radio", "quest"]);
    if (features) {
      setting(features, "features", "radio", isBoolean, "true or false", (radio) => { config.features.radio = radio; }, DEFAULT_CONFIG.features.radio);
      setting(features, "features", "quest", isBoolean, "true or false", (quest) => { config.features.quest = quest; }, DEFAULT_CONFIG.features.quest);
    }
  }
  if (Object.hasOwn(root, "vitals")) {
    const vitals = section(root.vitals, "vitals", ["art"]);
    if (vitals) setting(vitals, "vitals", "art", isArt, '"auto", "pixel-art" or "off"', (art) => { config.vitals.art = art; }, DEFAULT_CONFIG.vitals.art);
  }
  if (Object.hasOwn(root, "keybindings")) config.keybindings = parseKeybindings(root.keybindings, problems);
  // A terminal with anything not right is not used, and an inner tab that is not an object (page); the others are.
  const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
  if (Object.hasOwn(root, "terminals")) {
    const names = plainObject(root.terminals);
    if (!names) problems.push("terminals: must be an object; no terminal is used");
    for (const name of names ? writtenKeys(names) : []) {
      try {
        config.terminals[name] = terminal(name, names![name]);
      } catch (error) {
        problems.push(message(error) + "; this terminal is not used");
      }
    }
  }
  if (Object.hasOwn(root, "tabs")) {
    const tabs = plainObject(root.tabs);
    if (!tabs) problems.push("tabs: must be an object of tabs; no inner tab is added or changed");
    for (const tab of tabs ? writtenKeys(tabs) : []) {
      const labels = plainObject(tabs![tab]);
      if (!labels) {
        problems.push("tabs." + tab + ": must be an object of inner tabs; no inner tab of it is added or changed");
        continue;
      }
      for (const label of writtenKeys(labels)) {
        try {
          config.pages.push(page(tab, label, labels[label], problems));
        } catch (error) {
          problems.push(message(error) + "; this inner tab is not used");
        }
      }
    }
  }
  return { config, problems };
}

/**
 * The config files in `folder`, in the order of CONFIG_FILES: the first is the one read.
 * A link that leads nowhere, or a file that cannot be looked at, is one too (it cannot be read).
 */
export function configFiles(folder: string): string[] {
  return CONFIG_FILES.map((name) => join(folder, name)).filter((file) => {
    try {
      lstatSync(file);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== "ENOENT";
    }
  });
}

/**
 * The value in a config file's text, by the file's extension; throws when the text is not
 * of its format. A key written twice in one object has the later value, and `note` is told.
 */
export async function parseText(file: string, text: string, note: (message: string) => void): Promise<unknown> {
  // Editors on Windows may begin a UTF-8 file with a byte order mark.
  const body = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const extension = extname(file);
  if (extension === ".json" || extension === ".jsonc") return parseJsonText(body, extension === ".jsonc", note);
  const { isMap, isScalar, LineCounter, parseDocument, visit } = await import("yaml");
  const lines = new LineCounter();
  // Keys written twice are let through, and told here; toJS gives the later value.
  const document = parseDocument(body, { uniqueKeys: false, prettyErrors: true, lineCounter: lines });
  const error = document.errors[0];
  if (error) {
    // As parseJsonText says where: "line L, column C: what".
    const at = error.linePos?.[0];
    const what = error.message.replace(/ at line \d+, column \d+:[\s\S]*$/, "");
    throw new Error(at ? "line " + at.line + ", column " + at.col + ": " + what : what);
  }
  visit(document, {
    Map(_key, map) {
      if (!isMap(map)) return;
      const seen = new Set<unknown>();
      for (const pair of map.items) {
        // Numeric labels and their quoted forms address the same tab.
        const key = isScalar(pair.key) ? String(pair.key.value ?? "") : pair.key;
        if (!seen.has(key)) {
          seen.add(key);
          continue;
        }
        const at = isScalar(pair.key) && pair.key.range ? lines.linePos(pair.key.range[0]) : undefined;
        note((at ? "line " + at.line + ", column " + at.col + ": " : "") + JSON.stringify(String(key)) + " is written twice; the later one is used");
      }
    },
  });
  // A file of comments only is no settings.
  if (document.contents === null) return {};
  // Maps, as toJS gives them with mapAsMap, keep the order of keys such as 1 and 2 (writtenKeys);
  // each becomes an object with the keys toJS would give it.
  const objects = new Map<unknown, unknown>();
  const converting = new Set<unknown>();
  const plain = (value: unknown): unknown => {
    if (objects.has(value)) return objects.get(value);
    if (Array.isArray(value)) {
      const array: unknown[] = [];
      objects.set(value, array);
      array.push(...value.map(plain));
      return array;
    }
    if (!(value instanceof Map)) return value;
    if (converting.has(value)) throw new Error("cyclic YAML mapping");
    converting.add(value);
    // The YAML parser keeps distinct complex keys as objects. A layout uses
    // string labels, so two different keys can still overwrite the same label.
    const labels = new Map<string, boolean>();
    const object = writtenObject([...value].map(([key, item]) => {
      const complex = key !== null && typeof key === "object";
      const label = complex ? JSON.stringify(key) : String(key ?? "");
      // Scalar duplicates were already reported with their source positions.
      if (labels.has(label) && (complex || labels.get(label))) {
        note(JSON.stringify(label) + " is written twice; the later one is used");
      }
      labels.set(label, complex);
      return [label, plain(item)] as const;
    }));
    converting.delete(value);
    objects.set(value, object);
    return object;
  };
  return plain(document.toJS({ mapAsMap: true }));
}

/**
 * The config, from pie-boy/config.json, config.jsonc, config.yaml or config.yml in Pi's
 * agent directory, and what in it was not used and why. Never throws for the files: a
 * file that cannot be read or parsed gives the defaults, a setting that is not right
 * keeps its default, and `warnings` (each naming the file) says so. The file read is given too.
 */
export async function readConfig(agentDir = getAgentDir()): Promise<{ config: PieBoyConfig; warnings: string[]; file?: string }> {
  const folder = join(agentDir, "pie-boy");
  const none = { config: parseConfig({}).config, warnings: [] };
  try {
    if (!statSync(folder).isDirectory()) return { ...none, warnings: [folder + ": not a folder, so no config file is read; the defaults are used"] };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return none;
    return { ...none, warnings: [folder + ": cannot be read (" + (error instanceof Error ? error.message : String(error)) + "); the defaults are used"] };
  }
  const present = configFiles(folder);
  const file = present[0];
  if (file === undefined) return none;
  const warnings = present.slice(1).map((other) => other + ": not read; " + file + " is used");
  const defaults = (why: string) => ({ config: parseConfig({}).config, warnings: [...warnings, file + ": " + why + "; the defaults are used"], file });
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    return defaults("cannot be read (" + (error instanceof Error ? error.message : String(error)) + ")");
  }
  let value: unknown;
  try {
    value = await parseText(file, text, (message) => warnings.push(file + ": " + message));
  } catch (error) {
    return defaults(error instanceof Error ? error.message : String(error));
  }
  const { config, problems } = parseConfig(value);
  return { config, warnings: [...warnings, ...problems.map((problem) => file + ": " + problem)], file };
}
