import { lstatSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { parseJsonText } from "./jsonc.ts";
import { createKeybindings, keyProblems, parseKeybindings, type KeybindingsConfig } from "./keybindings.ts";
import { type Arrangement, arrangementPanels, type LayoutNode, type PageFocus, type Share } from "./screen/layout-rules.ts";

export type { PageFocus };

/**
 * A program to run in a terminal panel (panels/terminal.ts). Its panel's id is
 * "term:" followed by its name in `terminals` (term:lazygit); `pages` places it.
 */
export interface TerminalConfig {
  /** The program, found on PATH as the platform finds it. */
  command: string;
  args: string[];
  /** "pie-boy" draws its colours with the theme's colours that mean the same (state/terminal-render.ts); "native" as the program asks. */
  theme: "pie-boy" | "native";
}

/**
 * An inner tab to put in one of the tabs layout.ts defines: it replaces the tab's
 * inner tab of the same label, or comes after its last one. The layout is written
 * as in layout.ts; an entry that replaces an inner tab may leave it out to keep that
 * inner tab's layout, and set only `focus`.
 */
export interface PageConfig {
  tab: string;
  label: string;
  layout?: Arrangement;
  focus?: PageFocus;
}

export interface PieBoyConfig {
  stat: { art: "auto" | "pixel-art" | "off"; kitty: boolean };
  radio: { enabled: boolean };
  chat: { thinking: boolean; toolLog: boolean };
  quest: { enabled: boolean };
  keybindings: KeybindingsConfig;
  terminals: Record<string, TerminalConfig>;
  pages: PageConfig[];
}

export const DEFAULT_CONFIG: PieBoyConfig = {
  stat: { art: "auto", kitty: true },
  radio: { enabled: true },
  chat: { thinking: true, toolLog: true },
  quest: { enabled: false },
  keybindings: {},
  terminals: {},
  pages: [],
};

/** The config's file names in pie-boy/ in Pi's agent directory, in the order one is taken when there are more. */
export const CONFIG_FILES = ["config.json", "config.jsonc", "config.yaml", "config.yml"] as const;

/** pie-boy/config.json; config.jsonc, config.yaml and config.yml are read as well (readConfig). */
export function configFile(agentDir = getAgentDir()): string {
  return join(agentDir, "pie-boy", "config.json");
}

/** A plain object (as JSON and YAML give), else undefined. */
function plainObject(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null ? (value as Record<string, unknown>) : undefined;
}

/** An object of an entry of `terminals` or `pages`, whose keys are all in `allowed` (any keys without it); throws otherwise. */
function entryObject(value: unknown, path: string, allowed?: readonly string[]): Record<string, unknown> {
  const object = plainObject(value);
  if (!object) throw new Error(path + ": must be an object");
  for (const key of Reflect.ownKeys(object)) {
    if (typeof key !== "string" || (allowed && !allowed.includes(key))) throw new Error(path + "." + String(key) + ": no such setting");
  }
  return object;
}

function text(value: unknown, path: string): string {
  if (typeof value !== "string" || value === "") throw new Error(path + ": must be a non-empty string");
  return value;
}

/** A terminal's name, as it appears in its panel id (term:name). */
const TERMINAL_NAME = /^[a-z0-9][a-z0-9_-]*$/i;
const TERMINAL_PREFIX = "term:";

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
  const command = text(entry.command, path + ".command");
  let args: string[] = [];
  if (Object.hasOwn(entry, "args")) {
    if (!Array.isArray(entry.args) || !entry.args.every((arg) => typeof arg === "string")) throw new Error(path + ".args: must be an array of strings");
    args = [...entry.args];
  }
  let theme: TerminalConfig["theme"] = "pie-boy";
  if (Object.hasOwn(entry, "theme")) {
    if (entry.theme !== "pie-boy" && entry.theme !== "native") throw new Error(path + '.theme: must be "pie-boy" or "native"');
    theme = entry.theme;
  }
  return { command, args, theme };
}

/** A layout node's shape; arrangement checks its rules. */
function layoutNode(value: unknown, path: string): LayoutNode {
  if (typeof value === "string") return text(value, path);
  const keys = typeof value === "object" && value !== null ? Object.keys(value) : [];
  const kind = (["panel", "row", "column"] as const).find((key) => keys.includes(key));
  if (!kind) throw new Error(path + ": must be a panel id or an object with panel, row or column");
  const node = entryObject(value, path, [kind, "size"]);
  let size: Share | undefined;
  if (Object.hasOwn(node, "size")) {
    if (typeof node.size !== "string") throw new Error(path + '.size: must be a share such as "30%"');
    size = node.size as Share;
  }
  const withSize = <T extends object>(base: T) => (size === undefined ? base : { ...base, size });
  if (kind === "panel") return withSize({ panel: text(node.panel, path + ".panel") });
  const parts = node[kind];
  if (!Array.isArray(parts) || parts.length === 0) throw new Error(path + "." + kind + ": must be a non-empty array");
  const children = parts.map((part, index) => layoutNode(part, path + "." + kind + "[" + index + "]"));
  return kind === "row" ? withSize({ row: children }) : withSize({ column: children });
}

/** A layout as the file has it, checked against the rules of layouts (layoutPanels). */
function arrangement(value: unknown, path: string): Arrangement {
  let result: Arrangement;
  if (typeof value === "object" && value !== null && Object.hasOwn(value, "minWidth")) {
    const split = entryObject(value, path, ["minWidth", "wide", "narrow"]);
    if (typeof split.minWidth !== "number" || !Number.isInteger(split.minWidth) || split.minWidth < 1) throw new Error(path + ".minWidth: must be a positive integer");
    result = { minWidth: split.minWidth, wide: layoutNode(split.wide, path + ".wide"), narrow: layoutNode(split.narrow, path + ".narrow") };
  } else result = layoutNode(value, path);
  arrangementPanels(result, path);
  return result;
}

/** One entry of `pages`; throws at what is not right. */
function page(value: unknown, index: number): PageConfig {
  const path = "pages[" + index + "]";
  const entry = entryObject(value, path, ["tab", "label", "layout", "focus"]);
  const result: PageConfig = { tab: text(entry.tab, path + ".tab"), label: text(entry.label, path + ".label") };
  if (Object.hasOwn(entry, "layout")) result.layout = arrangement(entry.layout, path + ".layout");
  if (Object.hasOwn(entry, "focus")) {
    if (entry.focus !== "editor" && entry.focus !== "panels") throw new Error(path + '.focus: must be "editor" or "panels"');
    result.focus = entry.focus;
  }
  return result;
}

/**
 * The settings in a config's value. A setting that is not right keeps its default and
 * the others are used; `problems` says what was not used and why.
 */
export function parseConfig(value: unknown): { config: PieBoyConfig; problems: string[] } {
  const problems: string[] = [];
  const config: PieBoyConfig = {
    stat: { ...DEFAULT_CONFIG.stat }, radio: { ...DEFAULT_CONFIG.radio },
    chat: { ...DEFAULT_CONFIG.chat }, quest: { ...DEFAULT_CONFIG.quest }, keybindings: {},
    terminals: {}, pages: [],
  };
  /** The section at `path`, with only the keys `allowed`; a problem for anything else. */
  const section = (value: unknown, path: string, allowed: readonly string[]): Record<string, unknown> | undefined => {
    const object = plainObject(value);
    if (!object) {
      problems.push(path ? path + ": must be an object; its settings keep their defaults" : "the file must hold an object; the defaults are used");
      return undefined;
    }
    for (const key of Reflect.ownKeys(object)) {
      if (typeof key === "string" && !allowed.includes(key)) problems.push((path ? path + "." : "") + key + ": no such setting; ignored");
    }
    return object;
  };
  const setting = <T>(object: Record<string, unknown>, path: string, key: string, valid: (value: unknown) => value is T, what: string, use: (value: T) => void, fallback: unknown): void => {
    if (!Object.hasOwn(object, key)) return;
    const value = object[key];
    if (valid(value)) use(value);
    else problems.push(path + "." + key + ": must be " + what + "; the default, " + JSON.stringify(fallback) + ", is used");
  };
  const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";
  const isArt = (value: unknown): value is PieBoyConfig["stat"]["art"] => value === "auto" || value === "pixel-art" || value === "off";

  // $schema names the file's schema for an editor, as in Pi's settings.json.
  const root = section(value, "", ["$schema", "stat", "radio", "chat", "quest", "keybindings", "terminals", "pages"]);
  if (!root) return { config, problems };
  if (Object.hasOwn(root, "stat")) {
    const stat = section(root.stat, "stat", ["art", "kitty"]);
    if (stat) {
      setting(stat, "stat", "art", isArt, '"auto", "pixel-art" or "off"', (art) => { config.stat.art = art; }, DEFAULT_CONFIG.stat.art);
      setting(stat, "stat", "kitty", isBoolean, "true or false", (kitty) => { config.stat.kitty = kitty; }, DEFAULT_CONFIG.stat.kitty);
    }
  }
  if (Object.hasOwn(root, "radio")) {
    const radio = section(root.radio, "radio", ["enabled"]);
    if (radio) setting(radio, "radio", "enabled", isBoolean, "true or false", (enabled) => { config.radio.enabled = enabled; }, DEFAULT_CONFIG.radio.enabled);
  }
  if (Object.hasOwn(root, "chat")) {
    const chat = section(root.chat, "chat", ["thinking", "toolLog"]);
    if (chat) {
      setting(chat, "chat", "thinking", isBoolean, "true or false", (thinking) => { config.chat.thinking = thinking; }, DEFAULT_CONFIG.chat.thinking);
      setting(chat, "chat", "toolLog", isBoolean, "true or false", (toolLog) => { config.chat.toolLog = toolLog; }, DEFAULT_CONFIG.chat.toolLog);
    }
  }
  if (Object.hasOwn(root, "quest")) {
    const quest = section(root.quest, "quest", ["enabled"]);
    if (quest) setting(quest, "quest", "enabled", isBoolean, "true or false", (enabled) => { config.quest.enabled = enabled; }, DEFAULT_CONFIG.quest.enabled);
  }
  if (Object.hasOwn(root, "keybindings")) config.keybindings = parseKeybindings(root.keybindings, problems);
  // A terminal or an inner tab with anything not right is not used; the others are.
  const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
  if (Object.hasOwn(root, "terminals")) {
    const names = plainObject(root.terminals);
    if (!names) problems.push("terminals: must be an object; no terminal is used");
    for (const [name, value] of Object.entries(names ?? {})) {
      try {
        config.terminals[name] = terminal(name, value);
      } catch (error) {
        problems.push(message(error) + "; this terminal is not used");
      }
    }
  }
  if (Object.hasOwn(root, "pages")) {
    if (!Array.isArray(root.pages)) problems.push("pages: must be an array; no inner tab is added or changed");
    for (const [index, value] of (Array.isArray(root.pages) ? root.pages : []).entries()) {
      try {
        config.pages.push(page(value, index));
      } catch (error) {
        problems.push(message(error) + "; this inner tab is not used");
      }
    }
  }
  problems.push(...keyProblems(createKeybindings(config.keybindings), { radio: config.radio.enabled, quest: config.quest.enabled }));
  return { config, problems };
}

/**
 * The value in a config file's text, by the file's extension; throws when the text is not
 * of its format. A key written twice in one object has the later value, and `note` is told.
 */
async function parseText(file: string, text: string, note: (message: string) => void): Promise<unknown> {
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
        const key = isScalar(pair.key) ? pair.key.value : pair.key;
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
  return document.contents === null ? {} : document.toJS();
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
  // A file there, also a link that leads nowhere or one that cannot be looked at (which cannot be read).
  const present = CONFIG_FILES.map((name) => join(folder, name)).filter((file) => {
    try {
      lstatSync(file);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== "ENOENT";
    }
  });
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
