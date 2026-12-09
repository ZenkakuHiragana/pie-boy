import { lstatSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { parseJsonText } from "./jsonc.ts";
import { createKeybindings, keyProblems, parseKeybindings, type KeybindingsConfig } from "./keybindings.ts";

export interface PieBoyConfig {
  stat: { art: "auto" | "pixel-art" | "off"; kitty: boolean };
  radio: { enabled: boolean };
  chat: { thinking: boolean; toolLog: boolean };
  quest: { enabled: boolean };
  keybindings: KeybindingsConfig;
}

export const DEFAULT_CONFIG: PieBoyConfig = {
  stat: { art: "auto", kitty: true },
  radio: { enabled: true },
  chat: { thinking: true, toolLog: true },
  quest: { enabled: false },
  keybindings: {},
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

/**
 * The settings in a config's value. A setting that is not right keeps its default and
 * the others are used; `problems` says what was not used and why.
 */
export function parseConfig(value: unknown): { config: PieBoyConfig; problems: string[] } {
  const problems: string[] = [];
  const config: PieBoyConfig = {
    stat: { ...DEFAULT_CONFIG.stat }, radio: { ...DEFAULT_CONFIG.radio },
    chat: { ...DEFAULT_CONFIG.chat }, quest: { ...DEFAULT_CONFIG.quest }, keybindings: {},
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
  const root = section(value, "", ["$schema", "stat", "radio", "chat", "quest", "keybindings"]);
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

