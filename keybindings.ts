/** Pie-boy's bindings are independent of Pi's global keybinding manager. */
import { KeybindingsManager, type KeyId } from "@earendil-works/pi-tui";
import { rawKeyHint } from "@earendil-works/pi-coding-agent";
import type { TabDef } from "./screen/layout.ts";
import { arrangementPanels } from "./screen/layout-rules.ts";

export const PIE_BOY_BINDINGS = {
  "pieBoy.tab.term": { defaultKeys: "alt+1" },
  "pieBoy.tab.stat": { defaultKeys: "alt+2" },
  "pieBoy.tab.inv": { defaultKeys: "alt+3" },
  "pieBoy.tab.data": { defaultKeys: "alt+4" },
  "pieBoy.tab.map": { defaultKeys: "alt+5" },
  "pieBoy.tab.radio": { defaultKeys: "alt+6" },
  "pieBoy.tab.next": { defaultKeys: "alt+j" },
  "pieBoy.tab.previous": { defaultKeys: "alt+k" },
  "pieBoy.page.next": { defaultKeys: "alt+l" },
  "pieBoy.page.previous": { defaultKeys: "alt+h" },
  "pieBoy.focus.toggle": { defaultKeys: "alt+o" },
  "pieBoy.panel.down": { defaultKeys: ["down", "j"] },
  "pieBoy.panel.up": { defaultKeys: ["up", "k"] },
  "pieBoy.panel.start": { defaultKeys: "home" },
  "pieBoy.panel.end": { defaultKeys: "end" },
  "pieBoy.panel.next": { defaultKeys: "tab" },
  "pieBoy.panel.previous": { defaultKeys: "shift+tab" },
  "pieBoy.panel.activate": { defaultKeys: "enter" },
  "pieBoy.panel.maximize": { defaultKeys: "z" },
  "pieBoy.radio.next": { defaultKeys: "n" },
  "pieBoy.radio.volumeUp": { defaultKeys: ["+", "="] },
  "pieBoy.radio.volumeDown": { defaultKeys: "-" },
  "pieBoy.radio.deleteStation": { defaultKeys: "d" },
  "pieBoy.radio.addPlaylist": { defaultKeys: "a" },
  "pieBoy.models.toggleScope": { defaultKeys: "s" },
  "pieBoy.tree.help": { defaultKeys: "?" },
  "pieBoy.tree.previousBranch": { defaultKeys: "[" },
  "pieBoy.tree.nextBranch": { defaultKeys: "]" },
  "pieBoy.tree.here": { defaultKeys: "." },
  "pieBoy.context.previous": { defaultKeys: ["left", "h"] },
  "pieBoy.context.next": { defaultKeys: ["right", "l"] },
  "pieBoy.field.cancel": { defaultKeys: ["escape", "tab"] },
  "pieBoy.quest.complete": { defaultKeys: "x" },
} satisfies Record<string, { defaultKeys: KeyId | KeyId[] }>;

export type PieBoyAction = keyof typeof PIE_BOY_BINDINGS;
export type PanelAction = Extract<PieBoyAction, `pieBoy.panel.${string}`>;
/** Definition order also determines which binding wins a conflict. */
export const PANEL_ACTIONS = Object.keys(PIE_BOY_BINDINGS).filter((id): id is PanelAction => id.startsWith("pieBoy.panel."));
export type KeybindingsConfig = Partial<Record<PieBoyAction, KeyId | KeyId[]>>;
export type PieBoyKeys = KeybindingsManager;

declare module "@earendil-works/pi-tui" {
  interface Keybindings extends Record<PieBoyAction, true> {}
}

/**
 * Inside, an action keeps the pieBoy. prefix, so that its id in Pi's keybinding manager
 * cannot be taken for one of Pi's own. The config names it without the prefix (tab.term),
 * as do the problems told about it.
 */
const ACTION_PREFIX = "pieBoy.";

/** An action as the config names it: tab.term for pieBoy.tab.term. */
export function configAction(action: PieBoyAction): string {
  return action.slice(ACTION_PREFIX.length);
}

// Match the KeyId grammar in Pi's keybindings reference, including the '+' key.
const specialKeys = new Set([
  "escape", "esc", "enter", "return", "tab", "space", "backspace", "delete", "insert", "clear",
  "home", "end", "pageUp", "pageDown", "up", "down", "left", "right",
  ...Array.from({ length: 12 }, (_, i) => `f${i + 1}`),
]);
const symbols = new Set(Array.from("`-=[]\\;',./!@#$%^&*()_+|~{}:<>?"));
const modifiers = new Set(["ctrl", "shift", "alt", "super"]);

/** A key's modifiers and the key itself, as Pi's KeyId grammar reads them: ctrl++ is ctrl and +. */
function splitKey(value: string): { modifiers: string[]; base: string } {
  const found: string[] = [];
  let rest = value;
  for (;;) {
    const separator = rest.indexOf("+");
    if (separator <= 0 || !modifiers.has(rest.slice(0, separator))) break;
    found.push(rest.slice(0, separator));
    rest = rest.slice(separator + 1);
  }
  return { modifiers: found, base: rest };
}

function validKey(value: string): boolean {
  const { modifiers: found, base } = splitKey(value);
  return new Set(found).size === found.length && (/^[a-z0-9]$/.test(base) || symbols.has(base) || specialKeys.has(base));
}


/**
 * Read the keybindings of the config, an untrusted boundary: the values returned are safe
 * for Pi's manager, by the actions' ids inside. An entry that is not right is left out (its action keeps its default
 * keys), and `problems` says why.
 */
export function parseKeybindings(value: unknown, problems: string[]): KeybindingsConfig {
  const result: KeybindingsConfig = {};
  if (typeof value !== "object" || value === null || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    problems.push("keybindings: must be an object of actions and keys; every action keeps its default keys");
    return result;
  }
  for (const [action, binding] of Object.entries(value)) {
    const id = ACTION_PREFIX + action;
    if (!Object.hasOwn(PIE_BOY_BINDINGS, id)) {
      problems.push("keybindings." + action + ": no such action; ignored");
      continue;
    }
    const list: unknown[] = Array.isArray(binding) ? binding : [binding];
    const bad = list.findIndex((key) => typeof key !== "string" || !validKey(key));
    if (bad >= 0) {
      const wrong = list[bad];
      problems.push("keybindings." + action + ": " + (typeof wrong === "string" ? JSON.stringify(wrong) + " is not a key" : "must be a key or a list of keys") + "; its default keys are used");
      continue;
    }
    result[id as PieBoyAction] = (Array.isArray(binding) ? [...list] : binding) as KeyId | KeyId[];
  }
  return result;
}

/**
 * The pie-boy actions a panel reads itself: `own` while it is selected, after the panel-wide
 * ones; `field` while its text field is typed into.
 */
export interface PanelActions {
  own: readonly PieBoyAction[];
  field: readonly PieBoyAction[];
}

/**
 * Where pie-boy's actions are read (shell/input.ts): `global` are Pi shortcuts, read while the
 * editor or the panels have the keys; `panel` while the panels have the keys, after the global
 * ones and before the selected panel's own, `own` (by the panel, named with where it is);
 * `field` while a panel's text field is typed into, after the focus toggle.
 */
export interface KeyUse {
  global: PieBoyAction[];
  panel: PieBoyAction[];
  own: Record<string, readonly PieBoyAction[]>;
  field: readonly PieBoyAction[];
}

/** Routing and conflict checks must agree on which shortcuts apply across panels. */
export function globalActions(tabs: readonly TabDef[]): PieBoyAction[] {
  const tabKeys = tabs.map((tab) => "pieBoy.tab." + tab.label.toLowerCase()).filter((action): action is PieBoyAction => Object.hasOwn(PIE_BOY_BINDINGS, action));
  return [...tabKeys, "pieBoy.tab.next", "pieBoy.tab.previous", "pieBoy.page.next", "pieBoy.page.previous", "pieBoy.focus.toggle"];
}

/**
 * The actions read on the screen of `tabs`: the key of each tab there (shell/input.ts registers
 * those), and the actions of each panel placed on an inner tab (`panelActions`): its own, named by
 * the panel's id and the inner tabs that show it, and its text field's.
 */
export function keyUse(tabs: readonly TabDef[], panelActions: (id: string) => PanelActions): KeyUse {
  const places = new Map<string, string[]>();
  for (const tab of tabs) {
    for (const page of tab.pages) {
      for (const id of new Set(arrangementPanels(page.layout))) places.set(id, [...(places.get(id) ?? []), tab.label + " › " + page.label]);
    }
  }
  const own: Record<string, readonly PieBoyAction[]> = {};
  const field = new Set<PieBoyAction>();
  for (const [id, where] of places) {
    const actions = panelActions(id);
    if (actions.own.length) own["in " + id + " (" + where.join(", ") + ")"] = actions.own;
    for (const action of actions.field) field.add(action);
  }
  return {
    global: globalActions(tabs),
    panel: [...PANEL_ACTIONS],
    own,
    field: [...field],
  };
}

const PANEL_WIDE = "while the panels have the keys";
const MODIFIER_ORDER = ["ctrl", "shift", "alt", "super"];
const KEY_ALIASES: Record<string, string> = { esc: "escape", return: "enter" };

/** A key as one form, so that the same key written two ways is seen as one: ctrl+shift+x, escape, enter. */
export function canonicalKey(key: string): string {
  const { modifiers: found, base } = splitKey(key);
  const sorted = [...found].sort((a, b) => MODIFIER_ORDER.indexOf(a) - MODIFIER_ORDER.indexOf(b));
  return [...sorted, KEY_ALIASES[base] ?? base].join("+");
}

/** Whether a key types a character: no modifier but Shift, and a character or space. */
function typesText(key: string): boolean {
  const { modifiers: found, base } = splitKey(key);
  return found.every((modifier) => modifier === "shift") && (base.length === 1 || base === "space");
}

/**
 * What in the keys keeps an action from working: two actions with one key where both
 * are read (only one of them runs); a global action on a key that types a character
 * (Pi's editor cannot type it then), and the same for a text field's.
 */
export function keyProblems(keys: PieBoyKeys, use: KeyUse): string[] {
  const problems: string[] = [];
  const { global, panel, own, field } = use;
  const scopes: [string, readonly PieBoyAction[]][] = [
    ["", global],
    [PANEL_WIDE, [...global, ...panel]],
    ...Object.entries(own).map(([where, actions]): [string, readonly PieBoyAction[]] => [where, [...global, ...panel, ...actions]]),
    ["while a text field is typed into", ["pieBoy.focus.toggle", ...field]],
  ];
  // Each pair of actions on one key, with the places where both are read.
  const pairs = new Map<string, string[]>();
  for (const [where, actions] of scopes) {
    const byKey = new Map<string, PieBoyAction>();
    for (const action of actions) {
      for (const key of new Set(keys.getKeys(action).map(canonicalKey))) {
        const other = byKey.get(key);
        if (other === undefined) {
          byKey.set(key, action);
          continue;
        }
        const pair = configAction(other) + " and " + configAction(action) + " both use " + key;
        pairs.set(pair, [...(pairs.get(pair) ?? []), where]);
      }
    }
  }
  for (const [pair, wheres] of pairs) {
    // Everywhere when global actions meet; while the panels have the keys when a panel-wide
    // action is one of them; else on the panels where both are read.
    const where = wheres.includes("") ? "" : " " + (wheres.includes(PANEL_WIDE) ? PANEL_WIDE : wheres.join(", "));
    problems.push("keybindings: " + pair + where + "; only one of them works");
  }
  for (const [actions, there] of [[global, "in Pi's editor it runs the action"], [field, "in a text field it runs the action"]] as const) {
    for (const action of actions) {
      for (const key of keys.getKeys(action)) {
        if (typesText(key)) problems.push("keybindings." + configAction(action) + ": " + key + " types a character; " + there + " instead");
      }
    }
  }
  return problems;
}


/** Overrides have already been checked by parseKeybindings. */
export function createKeybindings(overrides: KeybindingsConfig = {}): PieBoyKeys {
  return new KeybindingsManager(PIE_BOY_BINDINGS, overrides);
}

export function bindingHint(keys: PieBoyKeys, action: PieBoyAction, label: string): string {
  const resolved = keys.getKeys(action);
  return resolved.length ? rawKeyHint(resolved.join("/"), label) : "";
}

/** Default-only manager for panel environments that do not supply production keys. */
const defaultKeys = createKeybindings();
export function panelKeys(env: { keys?: PieBoyKeys }): PieBoyKeys {
  return env.keys ?? defaultKeys;
}

export function bindingText(keys: PieBoyKeys, action: PieBoyAction): string {
  return keys.getKeys(action).join("/");
}
