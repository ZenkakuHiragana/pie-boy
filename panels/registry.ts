/**
 * Panel registration. Each file in this folder registers its panels with
 * registerPanel; panels/index.ts loads the configured groups. A panel id in layout.ts names
 * one of them.
 */
import type { PieBoyConfig } from "../config.ts";
import type { PanelActions, PieBoyKeys } from "../keybindings.ts";
import type { StatusArt } from "./status-art.ts";
import type { Keybinding, TUI } from "@earendil-works/pi-tui";
import type { ToolRenderers } from "@earendil-works/pi-coding-agent";
import type { Framed } from "../screen/frame.ts";
import type { ThemeRef } from "../screen/lines.ts";
import type { PieBoyState } from "../state/core.ts";

export interface PanelEnv {
  /** Optional services chosen once at startup; type imports do not load their implementation. */
  statusArt?: StatusArt;
  keys?: PieBoyKeys;
  theme: ThemeRef;
  state: PieBoyState;
  now: () => number;
  every: (ms: number) => number;
  redrawAt: (at: number) => void;
  /** Whether the panel has the keys (panel mode, and this panel is selected). */
  focused: (id: string) => boolean;
  /** Select a panel and give it the keys. */
  focusPanel: (id: string) => void;
  /**
   * Goes up each time another page (another tab, or another inner tab) is shown; not when
   * a panel is selected or maximized, nor when the screen is drawn again. A panel that
   * starts afresh on a page just entered compares it with the count it last saw.
   */
  pageEntries?: () => number;
  tui: () => TUI | undefined;
  /** Renderers Pi would use for a tool if pie-boy did not hide it from the transcript. */
  renderersFor: (toolName: string) => ToolRenderers | undefined;
  cwd: () => string;
}

/** Lines Pi's full screen keeps on screen when it scrolls the transcript a page (its PAGE_SCROLL_OVERLAP). */
const PAGE_OVERLAP = 4;

/**
 * Pi's viewport keys (as the user has them bound), which scroll the selected panel as
 * Pi's full screen scrolls the transcript with them (shell/input.ts): each pair moves
 * up and down by `step` lines of a view `height` lines tall, or, without one, to the ends. Pi's keys
 * to the previous and next prompt have no meaning outside the transcript and are not
 * among them. `what` is what TREE's key list says the pair does.
 */
export const VIEWPORT_KEYS: ReadonlyArray<{ keys: readonly [Keybinding, Keybinding]; step?: (height: number) => number; what: string }> = [
  { keys: ["tui.altScreen.pageUp", "tui.altScreen.pageDown"], step: (height) => Math.max(1, height - PAGE_OVERLAP), what: "page up / down" },
  { keys: ["tui.altScreen.halfPageUp", "tui.altScreen.halfPageDown"], step: (height) => Math.max(1, Math.floor(height / 2)), what: "half a page up / down" },
  { keys: ["tui.altScreen.lineUp", "tui.altScreen.lineDown"], step: () => 1, what: "a line up / down" },
  { keys: ["tui.altScreen.top", "tui.altScreen.bottom"], what: "to the top / bottom" },
];

/** Selection of panels that list things: the arrow keys or j/k move it one item, Enter acts on the selected item. */
export interface ListControl {
  move(delta: number): void;
  /**
   * Scroll by `by(height)` lines (up when negative), `height` being the lines the list
   * shows, and select what is then at the top, as Pi's viewport keys scroll the transcript.
   * When the list cannot scroll further that way, select the first or the last item.
   */
  scroll(by: (height: number) => number): void;
  toStart(): void;
  toEnd(): void;
  activate(): void;
  /** A key panel mode has no use for; returns whether the panel used it. */
  key?(data: string): boolean;
  /**
   * Whether a text field of the panel is being typed into. Its keys go to `key`
   * except ctrl+c, which goes to Pi. The configured focus-toggle action calls
   * `cancel()` before the editor takes the keys, independently of cancel bindings.
   * The field draws the terminal cursor instead of the editor.
   */
  typing?(): boolean;
  /** Close the panel's text field, independently of its configured cancel keys. */
  cancel?(): void;
}

/**
 * A panel that runs a program in a terminal (panels/terminal.ts). While it is
 * selected in panel mode it takes every key, Esc and ctrl+c among them, but
 * pie-boy's keys that switch tabs and the focus-toggle key (shell/input.ts).
 */
export interface TerminalControl {
  /** A key or a paste, as Pi's terminal reported it; never a key release. */
  input(data: string): void;
}

/** What the panel keys and Pi's viewport keys scroll in a panel without a list (shell/input.ts): a ScrollView or an ItemList. */
export interface Scroller {
  readonly viewportHeight: number;
  /** Returns the lines it could not scroll, with their sign. */
  scrollBy(lines: number): number;
  scrollToStart(): void;
  scrollToEnd(): void;
}

export interface PanelHandle extends Omit<Framed, "scroll"> {
  scroll?: Scroller;
  list?: ListControl;
  terminal?: TerminalControl;
  /** A key panel mode has no use for, in a panel without a list (a list has ListControl.key); returns whether the panel used it. */
  key?(data: string): boolean;
  /**
   * Whether the keys go to this panel first when the panels get them on a page where
   * none was selected yet (shell/pages.ts): what the user starts from, such as a list
   * to choose in or a terminal. Defaults to whether the panel has a list or a terminal;
   * a panel that only shows or plays what another panel chose says false.
   */
  start?: boolean;
}

/** Whether the keys go to the panel first on a page (PanelHandle.start). */
export function isStart(handle: Pick<PanelHandle, "list" | "terminal" | "start">): boolean {
  return handle.start ?? (handle.list !== undefined || handle.terminal !== undefined);
}

export type PanelFactory = (env: PanelEnv) => PanelHandle;

const factories = new Map<string, PanelFactory>();
const actionsOf = new Map<string, PanelActions>();

type Features = PieBoyConfig["features"];
const requiredFeature = new Map<string, keyof Features>();

/** A loaded module may also serve sessions with the feature turned off. */
export function registerFeaturePanel(feature: keyof Features, id: string, factory: PanelFactory, actions?: Partial<PanelActions>): void {
  registerPanel(id, factory, actions);
  requiredFeature.set(id, feature);
}

export function panelEnabled(id: string, features: Features): boolean {
  const feature = requiredFeature.get(id);
  return factories.has(id) && (feature === undefined || features[feature]);
}

/** Panel factories by id. */
export const PANELS: ReadonlyMap<string, PanelFactory> = factories;

/**
 * Register a panel, with the pie-boy actions it reads itself (keybindings.ts keyUse checks
 * their keys). An id can be registered once (Pi loads the extension afresh on /reload).
 */
export function registerPanel(id: string, factory: PanelFactory, actions: Partial<PanelActions> = {}): void {
  if (factories.has(id)) throw new Error(`panel "${id}" is registered twice`);
  factories.set(id, factory);
  actionsOf.set(id, { own: actions.own ?? [], field: actions.field ?? [] });
}

/** The pie-boy actions a registered panel reads itself (registerPanel). */
export function panelActions(id: string): PanelActions {
  return actionsOf.get(id) ?? { own: [], field: [] };
}
