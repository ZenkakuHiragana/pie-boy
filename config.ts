import { lstatSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { parseKeybindings, type KeybindingsConfig } from "./keybindings.ts";
import type { Arrangement, LayoutNode } from "./screen/layout.ts";
import { type Share, shareFraction } from "./screen/share.ts";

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
 * as in layout.ts.
 */
export interface PageConfig {
  tab: string;
  label: string;
  layout: Arrangement;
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

export function configFile(agentDir = getAgentDir()): string {
  return join(agentDir, "pie-boy", "config.json");
}

/** A plain JSON object whose keys are all in `allowed`; any keys when `allowed` is undefined. */
function object(value: unknown, path: string, allowed?: readonly string[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value) ||
      (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    throw new Error(`${path} must be an object`);
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || !Object.prototype.propertyIsEnumerable.call(value, key) || (allowed && !allowed.includes(key))) {
      throw new Error(`Unknown config key: ${path}.${String(key)}`);
    }
  }
  return value as Record<string, unknown>;
}

function bool(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") throw new Error(`${path} must be a boolean`);
  return value;
}

function text(value: unknown, path: string): string {
  if (typeof value !== "string" || value === "") throw new Error(`${path} must be a non-empty string`);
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

function parseTerminals(value: unknown): Record<string, TerminalConfig> {
  const names = object(value, "terminals");
  const result: Record<string, TerminalConfig> = {};
  for (const name of Object.keys(names)) {
    const path = `terminals.${name}`;
    if (!TERMINAL_NAME.test(name)) throw new Error(`${path}: a terminal name has letters, digits, - and _, and starts with a letter or digit`);
    const entry = object(names[name], path, ["command", "args", "theme"]);
    const command = text(entry.command, `${path}.command`);
    let args: string[] = [];
    if (Object.hasOwn(entry, "args")) {
      if (!Array.isArray(entry.args) || !entry.args.every((arg) => typeof arg === "string")) throw new Error(`${path}.args must be an array of strings`);
      args = [...entry.args];
    }
    let theme: TerminalConfig["theme"] = "pie-boy";
    if (Object.hasOwn(entry, "theme")) {
      if (entry.theme !== "pie-boy" && entry.theme !== "native") throw new Error(`${path}.theme must be pie-boy or native`);
      theme = entry.theme;
    }
    result[name] = { command, args, theme };
  }
  return result;
}

/**
 * A layout node's JSON shape and its sizes. How its parts fit together (one part
 * that takes the rest, a panel once) is checked where it is built (screen/layout.ts).
 */
function layoutNode(value: unknown, path: string): LayoutNode {
  if (typeof value === "string") return text(value, path);
  const keys = typeof value === "object" && value !== null ? Object.keys(value) : [];
  const kind = (["panel", "row", "column"] as const).find((key) => keys.includes(key));
  if (!kind) throw new Error(`${path} must be a panel id or an object with panel, row or column`);
  const node = object(value, path, [kind, "size"]);
  let size: Share | undefined;
  if (Object.hasOwn(node, "size")) {
    if (typeof node.size !== "string") throw new Error(`${path}.size must be a share such as "30%"`);
    try {
      shareFraction(node.size);
    } catch (error) {
      throw new Error(`${path}.size: ${(error as Error).message}`);
    }
    size = node.size as Share;
  }
  const withSize = <T extends object>(base: T) => (size === undefined ? base : { ...base, size });
  if (kind === "panel") return withSize({ panel: text(node.panel, `${path}.panel`) });
  const parts = node[kind];
  if (!Array.isArray(parts) || parts.length === 0) throw new Error(`${path}.${kind} must be a non-empty array`);
  const children = parts.map((part, index) => layoutNode(part, `${path}.${kind}[${index}]`));
  return kind === "row" ? withSize({ row: children }) : withSize({ column: children });
}

function arrangement(value: unknown, path: string): Arrangement {
  if (typeof value === "object" && value !== null && Object.hasOwn(value, "minWidth")) {
    const split = object(value, path, ["minWidth", "wide", "narrow"]);
    if (typeof split.minWidth !== "number" || !Number.isInteger(split.minWidth) || split.minWidth < 1) throw new Error(`${path}.minWidth must be a positive integer`);
    return { minWidth: split.minWidth, wide: layoutNode(split.wide, `${path}.wide`), narrow: layoutNode(split.narrow, `${path}.narrow`) };
  }
  return layoutNode(value, path);
}

function parsePages(value: unknown): PageConfig[] {
  if (!Array.isArray(value)) throw new Error("pages must be an array");
  return value.map((item, index) => {
    const path = `pages[${index}]`;
    const page = object(item, path, ["tab", "label", "layout"]);
    return { tab: text(page.tab, `${path}.tab`), label: text(page.label, `${path}.label`), layout: arrangement(page.layout, `${path}.layout`) };
  });
}

export function parseConfig(value: unknown): PieBoyConfig {
  const root = object(value, "config", ["stat", "radio", "chat", "quest", "keybindings", "terminals", "pages"]);
  const result: PieBoyConfig = {
    stat: { ...DEFAULT_CONFIG.stat }, radio: { ...DEFAULT_CONFIG.radio },
    chat: { ...DEFAULT_CONFIG.chat }, quest: { ...DEFAULT_CONFIG.quest }, keybindings: {},
    terminals: {}, pages: [],
  };
  if (Object.hasOwn(root, "stat")) {
    const stat = object(root.stat, "stat", ["art", "kitty"]);
    if (Object.hasOwn(stat, "art")) {
      if (stat.art !== "auto" && stat.art !== "pixel-art" && stat.art !== "off") throw new Error("stat.art must be auto, pixel-art, or off");
      result.stat.art = stat.art;
    }
    if (Object.hasOwn(stat, "kitty")) result.stat.kitty = bool(stat.kitty, "stat.kitty");
  }
  if (Object.hasOwn(root, "radio")) {
    const radio = object(root.radio, "radio", ["enabled"]);
    if (Object.hasOwn(radio, "enabled")) result.radio.enabled = bool(radio.enabled, "radio.enabled");
  }
  if (Object.hasOwn(root, "chat")) {
    const chat = object(root.chat, "chat", ["thinking", "toolLog"]);
    if (Object.hasOwn(chat, "thinking")) result.chat.thinking = bool(chat.thinking, "chat.thinking");
    if (Object.hasOwn(chat, "toolLog")) result.chat.toolLog = bool(chat.toolLog, "chat.toolLog");
  }
  if (Object.hasOwn(root, "quest")) {
    const quest = object(root.quest, "quest", ["enabled"]);
    if (Object.hasOwn(quest, "enabled")) result.quest.enabled = bool(quest.enabled, "quest.enabled");
  }
  if (Object.hasOwn(root, "keybindings")) result.keybindings = parseKeybindings(root.keybindings);
  if (Object.hasOwn(root, "terminals")) result.terminals = parseTerminals(root.terminals);
  if (Object.hasOwn(root, "pages")) result.pages = parsePages(root.pages);
  return result;
}

export function readConfig(agentDir?: string): PieBoyConfig {
  let text: string;
  const file = configFile(agentDir);
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      // Some platforms report ENOENT even when an ancestor is a regular file.
      // A dangling symlink is likewise an invalid placement, not an absent config.
      let path = file;
      while (true) {
        let exists = false;
        try {
          lstatSync(path);
          exists = true;
        } catch (probe) {
          if ((probe as NodeJS.ErrnoException).code !== "ENOENT") throw probe;
        }
        if (exists) {
          if (path === file || !statSync(path).isDirectory()) throw error;
          return parseConfig({});
        }
        const parent = dirname(path);
        if (parent === path) throw error;
        path = parent;
      }
    }
    throw error;
  }
  return parseConfig(JSON.parse(text));
}
