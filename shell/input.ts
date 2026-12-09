/** The tab shortcuts and the keys routed to the selected panel. */
import { decodeKittyPrintable, getKeybindings, isKeyRelease, type Keybinding, type KeyId, matchesKey } from "@earendil-works/pi-tui";
import { type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { actionsInUse, bindingHint, canonicalKey, createKeybindings, type KeyFeatures, type PieBoyAction, type PieBoyKeys } from "../keybindings.ts";
import { type ListControl, VIEWPORT_KEYS } from "../panels/registry.ts";
import type { ThemeRef } from "../screen/lines.ts";
import type { Shell } from "./controller.ts";

/**
 * Pi's keys that a panel never takes, even one whose `key` would use them: Esc
 * interrupts the agent, and ctrl+c clears or quits. Other keys a panel has no use
 * for, pie-boy's shortcuts among them, reach Pi anyway (onInput).
 */
const PASS_THROUGH: KeyId[] = ["escape", "ctrl+c"];

/** The panel-mode keys, as the editor border shows them. */
export function panelHints(theme: ThemeRef, keys: PieBoyKeys = createKeybindings()): string {
  return [
    bindingHint(keys, "pieBoy.panel.up", "up"),
    bindingHint(keys, "pieBoy.panel.down", "down"),
    bindingHint(keys, "pieBoy.panel.next", "panel"),
    bindingHint(keys, "pieBoy.panel.activate", "open"),
    bindingHint(keys, "pieBoy.panel.maximize", "max"),
    bindingHint(keys, "pieBoy.focus.toggle", "editor"),
  ].filter(Boolean).join(theme().fg("dim", " · "));
}

/**
 * The text a key types, when it types any: a character, IME-committed text, or a
 * paste. Keys with Ctrl or Alt type nothing; they are Pi's shortcuts. A character
 * comes as itself, or in the form of the keyboard protocol Pi turned on: Kitty's
 * (CSI u), or xterm's modifyOtherKeys (`CSI 27 ; modifier ; code ~`), which Pi uses
 * when the terminal has no Kitty protocol.
 */
function typedText(data: string): string | undefined {
  const kitty = decodeKittyPrintable(data);
  if (kitty !== undefined) return kitty;
  const other = /^\x1b\[27;(\d+);(\d+)~$/.exec(data);
  if (other) {
    // The modifier is 1 + a bit mask: shift 1, alt 2, ctrl 4, …, caps lock 64, num lock 128.
    const modifiers = (Number(other[1]) - 1) & ~(64 | 128);
    const code = Number(other[2]);
    return (modifiers & ~1) === 0 && code >= 32 && code <= 0x10ffff ? String.fromCodePoint(code) : undefined;
  }
  if (data.startsWith("\x1b[200~")) return data;
  return [...data].every((ch) => {
    const code = ch.charCodeAt(0);
    return code >= 32 && code !== 0x7f && (code < 0x80 || code > 0x9f);
  })
    ? data
    : undefined;
}

/** The focused panel's list while one of its text fields is typed into (see ListControl.typing). */
export function typingList(shell: Shell): ListControl | undefined {
  if (!shell.panelMode() || !shell.tabsShown()) return undefined;
  const id = shell.focusedId();
  const list = id ? shell.handleFor(id).list : undefined;
  return list?.typing?.() ? list : undefined;
}

/**
 * The panel Pi's viewport keys scroll: in panel mode the selected panel, while the
 * editor has the keys the page's primary one, unless its autocomplete menu is open
 * (PageUp and PageDown page the menu then). None for the transcript, which Pi
 * scrolls itself.
 */
export function scrollTarget(shell: Shell): string | undefined {
  const id = shell.panelMode() ? shell.focusedId() : shell.editorMenuOpen() ? undefined : shell.primaryPanel();
  return id === "transcript" ? undefined : id;
}

export function setupInput(pi: ExtensionAPI, shell: Shell): void {
  let unsubscribe: (() => void) | undefined;
  const keys = shell.keys;
  const globalActions: PieBoyAction[] = [
    ...shell.tabs.map((tab) => `pieBoy.tab.${tab.label.toLowerCase()}` as PieBoyAction),
    "pieBoy.tab.next", "pieBoy.tab.previous", "pieBoy.page.next", "pieBoy.page.previous", "pieBoy.focus.toggle",
  ];

  const focusedHandle = () => {
    const id = shell.focusedId();
    return id ? shell.handleFor(id) : undefined;
  };

  const panelAction = (data: string): boolean => {
    const handle = focusedHandle();
    if (keys.matches(data, "pieBoy.panel.down")) handle?.list ? handle.list.move(1) : handle?.scroll?.scrollBy(1);
    else if (keys.matches(data, "pieBoy.panel.up")) handle?.list ? handle.list.move(-1) : handle?.scroll?.scrollBy(-1);
    else if (keys.matches(data, "pieBoy.panel.start")) handle?.list ? handle.list.toStart() : handle?.scroll?.scrollToStart();
    else if (keys.matches(data, "pieBoy.panel.end")) handle?.list ? handle.list.toEnd() : handle?.scroll?.scrollToEnd();
    else if (keys.matches(data, "pieBoy.panel.next") || keys.matches(data, "pieBoy.panel.previous")) {
      const ids = shell.visiblePanels();
      if (ids.length) {
        const step = keys.matches(data, "pieBoy.panel.next") ? 1 : -1;
        const at = Math.max(0, ids.indexOf(shell.focusedId() ?? ""));
        shell.focusPanel(ids[(at + step + ids.length) % ids.length]!);
      }
    } else if (keys.matches(data, "pieBoy.panel.activate")) handle?.list?.activate();
    else if (keys.matches(data, "pieBoy.panel.maximize")) shell.toggleMaximized();
    else if (!handle?.list?.key?.(data)) return false;
    return true;
  };

  /**
   * Pi's viewport keys scroll the panel scrollTarget names, as they scroll the
   * transcript. A list goes on to select the item at the top (to the ends: the first or
   * the last item), so that the arrow keys continue from what is on screen. Returns false when the keys are left to Pi: the
   * transcript, or nothing to scroll.
   */
  const scrollPanel = (data: string): boolean => {
    const keybindings = getKeybindings();
    const pair = VIEWPORT_KEYS.find(({ keys }) => keys.some((key) => keybindings.matches(data, key)));
    if (!pair) return false;
    const id = scrollTarget(shell);
    if (!id) return false;
    const handle = shell.handleFor(id);
    // Up before down, in the order Pi's full screen checks them.
    const down = !keybindings.matches(data, pair.keys[0]);
    const { step } = pair;
    // Each view scrolls by its own height: a list by the lines it shows.
    const by = (height: number) => (down ? 1 : -1) * step!(height);
    if (handle.list) {
      if (!step) down ? handle.list.toEnd() : handle.list.toStart();
      else handle.list.scroll(by);
    } else if (handle.scroll) {
      if (!step) down ? handle.scroll.scrollToEnd() : handle.scroll.scrollToStart();
      else handle.scroll.scrollBy(by(Math.max(1, handle.scroll.viewportHeight)));
    } else return false;
    shell.requestRender();
    return true;
  };

  /**
   * Raw input ahead of Pi. Takes Pi's viewport keys for the panel they scroll
   * (scrollPanel); every key but ctrl+c while a panel's text field is typed into;
   * and, while the panels have the keys, the keys the selected panel uses and the
   * text it has no use for (but `/` and `!` in an empty editor, and Pi's exit key on an
   * empty editor). The rest goes on to Pi, where the editor takes only Pi's shortcuts
   * (shell/editor.ts). `editorEmpty` tells whether Pi's editor holds no text.
   */
  const onInput = (data: string, editorEmpty: () => boolean): { consume?: boolean } | undefined => {
    // Keys belong to Pi when the tabs are not on screen or something other than the
    // editor (a selector, a dialog) has the focus.
    if (!shell.tabsShown() || !shell.editorFocused()) return undefined;
    // Pi asks the terminal to report key releases (Kitty keyboard protocol), and raw
    // listeners get them too; acting on them would run every key twice.
    if (isKeyRelease(data)) return undefined;
    const typing = typingList(shell);
    if (typing) {
      if (matchesKey(data, "ctrl+c")) return undefined;
      // The focus-toggle action gives the keys to the editor; closing the
      // field first, as a click on the editor does.
      if (keys.matches(data, "pieBoy.focus.toggle")) {
        typing.cancel?.();
        shell.setPanelMode(false);
      } else typing.key?.(data);
      shell.requestRender();
      return { consume: true };
    }
    if (scrollPanel(data)) return { consume: true };
    if (!shell.panelMode()) return undefined;
    const keybindings = getKeybindings();
    if (VIEWPORT_KEYS.some(({ keys }) => keys.some((key) => keybindings.matches(data, key)))) return undefined;
    if (PASS_THROUGH.some((key) => matchesKey(data, key))) return undefined;
    // Printable extension shortcuts must reach Pi before stray panel text is consumed.
    if (globalActions.some((action) => keys.matches(data, action))) return undefined;
    if (!panelAction(data)) {
      // Text a panel has no use for is not typed into the editor, so that a stray
      // key and Enter cannot send a prompt. In an empty editor, `/` (a command) and
      // `!` (a shell command) start one and give the editor the keys; after other
      // text they start nothing. Pi's exit key exits on an empty editor, whatever key it
      // is. Other keys go on to Pi.
      if (editorEmpty() && getKeybindings().matches(data, "app.exit")) return undefined;
      const text = typedText(data);
      if (text === undefined) return undefined;
      if ((text === "/" || text === "!") && editorEmpty()) {
        shell.setPanelMode(false);
        shell.requestRender();
        return undefined;
      }
      shell.ignoreTyping();
    }
    shell.requestRender();
    return { consume: true };
  };

  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui" || !ctx.hasUI) return;
    unsubscribe?.();
    const ui = ctx.ui;
    unsubscribe = ui.onTerminalInput((data) => onInput(data, () => ui.getEditorText() === ""));
  });

  pi.on("session_shutdown", () => {
    unsubscribe?.();
    unsubscribe = undefined;
  });

  const shortcut = (action: PieBoyAction, description: string, handler: () => void) => {
    for (const key of keys.getKeys(action)) pi.registerShortcut(key, { description: `pie-boy: ${description}`, handler });
  };
  for (const name of ["term", "stat", "inv", "data", "map", "radio"] as const) {
    const index = shell.tabs.findIndex((tab) => tab.label === name.toUpperCase());
    if (index >= 0) shortcut(`pieBoy.tab.${name}`, `show the ${name.toUpperCase()} tab`, () => shell.selectTab(index));
  }
  shortcut("pieBoy.tab.next", "next tab", () => shell.stepTab(1));
  shortcut("pieBoy.tab.previous", "previous tab", () => shell.stepTab(-1));
  shortcut("pieBoy.page.next", "next inner tab", () => shell.stepPage(1));
  shortcut("pieBoy.page.previous", "previous inner tab", () => shell.stepPage(-1));
  shortcut("pieBoy.focus.toggle", "switch the keys between editor and panels", () => {
    if (!shell.tabsShown()) return;
    shell.setPanelMode(!shell.panelMode());
    shell.requestRender();
  });
}

/**
 * pie-boy's keys that Pi takes first, by Pi's keybindings as they are now: any on Pi's
 * full-screen search key (Pi takes it before extensions see it) or on one of Pi's
 * scrolling keys (the panels scroll with them, scrollPanel), a global action on another
 * of Pi's keys, a panel's key that always goes on to Pi (PASS_THROUGH), a text field's
 * that does (ctrl+c).
 */
export function piKeyProblems(keys: PieBoyKeys, features: KeyFeatures): string[] {
  const pi = getKeybindings();
  const { global, panel, own, field } = actionsInUse(features);
  const problems = new Set<string>();
  const check = (actions: readonly PieBoyAction[], piKeys: (readonly [string, string])[]) => {
    for (const action of actions) {
      for (const key of keys.getKeys(action)) {
        for (const [piKey, why] of piKeys) if (piKey === canonicalKey(key)) problems.add("keybindings." + action + ": " + key + why);
      }
    }
  };
  const keysOf = (ids: readonly Keybinding[], why: (id: string) => string) =>
    ids.flatMap((id) => pi.getKeys(id).map((key) => [canonicalKey(key), why(id)] as const));
  const first = [
    ...keysOf(["tui.altScreen.search"], (id) => " is Pi's " + id + ", which Pi's full screen takes first; the action does not run"),
    ...keysOf(VIEWPORT_KEYS.flatMap(({ keys: ids }) => ids), (id) => " is Pi's " + id + ", which scrolls Pi or the panels; the action does not run"),
  ];
  const taken = new Set(first.map(([key]) => key));
  check([...global, ...panel, ...Object.values(own).flat(), ...field], first);
  check(global, Object.entries(pi.getResolvedBindings()).flatMap(([id, bound]) => [bound ?? []].flat().map((key) =>
    [canonicalKey(key), " is also Pi's " + id + "; Pi runs its own when it keeps the key for itself, else pie-boy's runs (Pi says which as it starts)"] as const)).filter(([key]) => !taken.has(key)));
  check([...panel, ...Object.values(own).flat()], PASS_THROUGH.map((key) => [canonicalKey(key), " always goes on to Pi; the action does not run"] as const));
  check(field, [[canonicalKey("ctrl+c"), " always goes on to Pi; the action does not run"]]);
  return [...problems];
}

