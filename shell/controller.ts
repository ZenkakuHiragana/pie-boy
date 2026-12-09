/**
 * The tabbed screen itself: which tab, inner tab and panel are shown, and how the
 * screen is mounted into Pi's fullscreen TUI.
 *
 * Pi's fullscreen root is VStack([transcript ScrollView, dock]), where the dock
 * holds the pending messages, the working row, widgets, editor and footer
 * (chat-viewport.js in pi-coding-agent). The shell keeps the dock as is, so the
 * editor and Pi's footer stay on every tab, and swaps what sits above it:
 *
 *   VStack([tab area (tab bar, inner tab bar, page), dock])
 *
 * The transcript ScrollView is one of the panels a page can place, so Pi keeps
 * drawing the conversation itself (Mermaid, images, other extensions' views).
 * Tool calls are drawn in the execution log panel instead of the transcript, and
 * the images of their results are turned off (shell/tool-images.ts).
 *
 * Depends on two Pi internals that have no public API: the private
 * `layoutRoot` field of the fullscreen TUI (read only in `piRoot`) and the
 * two-child shape of the root. ViewportTUI offers setLayoutRoot but no getter;
 * extensions that rearrange the fullscreen screen (pi-split-view, pi-magi-theme)
 * read the same field, and a public getter was asked for in earendil-works/pi#9238
 * (closed unanswered). When either does not match, the extension leaves Pi's
 * screen alone, including the tool calls in the transcript.
 *
 * Cost: each redraw of the screen also redraws the panels shown, so the screen
 * is redrawn on a timer while something moves (including the STATUS logo), and
 * otherwise once a minute for the clock.
 */
import {
  type Component,
  isViewportTUI,
  Text,
  type TUI,
  TuiAltScreen,
  TuiMainScreen,
  type ViewportTUI,
  VStack,
} from "@earendil-works/pi-tui";
import {
  type CustomEditor,
  type ExtensionAPI,
  type ExtensionContext,
  type Theme,
  type ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import defaultTabs from "../layout.ts";
import { createKeybindings, type PieBoyKeys } from "../keybindings.ts";
import type { StatusArt } from "../panels/status-art.ts";
import type { FeatureEnv } from "../features/env.ts";
import { PANELS, type PanelEnv, type PanelHandle } from "../panels/registry.ts";
import { framed } from "../screen/frame.ts";
import { buildArrangement, type BuiltArrangement, type PageDef, type TabDef } from "../screen/layout.ts";
import { noSignal } from "../screen/nosignal.ts";
import { tabArea } from "../screen/tab-area.ts";
import { TabBar } from "../screen/tabbar.ts";
import { type PieBoyState, createState, type Versioned } from "../state/core.ts";
import { pieBoyEditor } from "./editor.ts";
import { themeForeground } from "./foreground.ts";
import { createRedraw } from "./redraw.ts";
import { createScreenHost } from "./screen-host.ts";
import { toolImageGuard } from "./tool-images.ts";

const BASE = Symbol.for("pie-boy.base-root");
/**
 * Set by an instance that shuts down while its tabs are on screen, for /reload
 * or a session switch (/new, /resume, /fork). Pi then draws the transcript with
 * the next instance's renderers before that instance gets session_start
 * (agent-session.js reload() calls beforeSessionStart first; on a switch,
 * interactive-mode.js rebindCurrentSession renders before it binds), so the next
 * instance needs this to hide the tool calls drawn then.
 *
 * The value is process-wide, and every session in the process runs index.ts,
 * subagent sessions included. Only the interactive session draws tool calls or
 * starts in the TUI, so only that instance takes it (takeCarry), when it first
 * does either; a subagent session started in between leaves it alone.
 */
const CARRY_TABS_SHOWN = Symbol.for("pie-boy.carry-tabs-shown");
const carried = globalThis as { [CARRY_TABS_SHOWN]?: boolean };
/** How long the editor border says how to type after typed text was ignored. */
const IGNORED_MS = 1000;

/**
 * Renderers that draw nothing. With an empty "self" shell, Pi's
 * ToolExecutionComponent renders no lines, so the call leaves the transcript.
 * Images in a tool result are drawn by the component itself; toolImageGuard
 * (shell/tool-images.ts) turns them off.
 */
const HIDDEN: ToolRenderers = {
  renderShell: "self",
  renderCall: () => new Text("", 0, 0),
  renderResult: () => new Text("", 0, 0),
};

type RootWithBase = Component & { [BASE]?: Component };

/**
 * The smallest terminal the tabs are shown in: below it some panels have no row of their
 * own (80 x 14 shows every panel of STAT › DETAIL with a line). In a smaller one, Pi's own
 * screen is shown, so that the chat can still be read, until the terminal is larger.
 */
const MIN_COLUMNS = 80;
const MIN_ROWS = 14;

/** The root the fullscreen TUI shows now: its private `layoutRoot` field, the one place pie-boy reads it. */
function piRoot(tui: ViewportTUI): RootWithBase | undefined {
  return (tui as unknown as { layoutRoot?: RootWithBase }).layoutRoot;
}

const pagesOf = (tab: TabDef): PageDef[] =>
  "pages" in tab ? tab.pages : [{ label: tab.label, layout: tab.layout, primary: tab.primary }];

/** What the keys (shell/input.ts) and the editor border (shell/editor.ts) use of the shell. */
export interface Shell {
  readonly tabs: readonly TabDef[];
  readonly keys: PieBoyKeys;
  readonly state: PieBoyState;
  /** What the features in features/ get. */
  readonly features: FeatureEnv;
  theme(): Theme;
  now(): number;
  every(ms: number): number;
  redrawAt(at: number): void;
  requestRender(): void;
  /** The tabs are on screen (fullscreen, root mounted). */
  tabsShown(): boolean;
  /** Pi's editor has the keys (not a selector or a dialog). */
  editorFocused(): boolean;
  /** Pi's editor shows its autocomplete menu. */
  editorMenuOpen(): boolean;
  /** The panels have the keys. */
  panelMode(): boolean;
  setPanelMode(on: boolean): void;
  /** Typed text was ignored because the panels have the keys (shell/input.ts). */
  ignoreTyping(): void;
  /** Typed text was ignored within the last IGNORED_MS. */
  typingIgnored(): boolean;
  /** Panels of the shown page, in layout order. */
  visiblePanels(): string[];
  /** The selected panel of the shown page. */
  focusedId(): string | undefined;
  /** The panel Pi's viewport keys (PageUp / PageDown and the rest) scroll while the editor has the keys. */
  primaryPanel(): string | undefined;
  handleFor(id: string): PanelHandle;
  /** Select a panel of the shown page. */
  focusPanel(id: string): void;
  /** Maximize the selected panel, or put the page back. */
  toggleMaximized(): void;
  selectTab(index: number): void;
  /** Show the next (step 1) or previous (step -1) tab, wrapping around. */
  stepTab(step: number): void;
  /** Show the next (step 1) or previous (step -1) inner tab of the shown tab, wrapping around. */
  stepPage(step: number): void;
}

export function createShell(pi: ExtensionAPI, tabs: readonly TabDef[] = defaultTabs, statusArt?: StatusArt, keys = createKeybindings()): Shell {
  const state = createState();
  const pages = tabs.map(pagesOf);
  let ctxRef: ExtensionContext | undefined;
  let tui: TUI | undefined;
  let editor: CustomEditor | undefined;
  let baseRoot: Component | undefined;
  let transcript: Component | undefined;
  let transcriptHandle: PanelHandle | undefined;
  let dock: Component | undefined;
  let activeTab = 0;
  const activePage = tabs.map(() => 0);
  let panelChoice: boolean | undefined;
  let ignoredAt: number | undefined;
  const typingIgnored = () => {
    if (ignoredAt === undefined || now() >= ignoredAt + IGNORED_MS) return false;
    redrawAt(ignoredAt + IGNORED_MS);
    return true;
  };
  /** Selected panel and maximized panel, per page. */
  const focus = new Map<string, string>();
  const maximized = new Map<string, string>();
  /**
   * The tabs are on screen (fullscreen, root mounted). While they are, tool calls
   * are hidden from the transcript, and the panels take keys in panel mode (see
   * panelMode); otherwise Pi's editor has them. Pi asks for a call's
   * renderers when it creates the call's block, so blocks made in one mode keep
   * that mode's look until Pi rebuilds the transcript (/reload, a session switch).
   */
  let tabsShown = false;
  let carryTaken = false;
  /** Take what the previous instance carried over (see CARRY_TABS_SHOWN), once. */
  const takeCarry = () => {
    if (carryTaken) return;
    carryTaken = true;
    if (carried[CARRY_TABS_SHOWN] === true) tabsShown = true;
    delete carried[CARRY_TABS_SHOWN];
  };
  let warnedShape = false;
  const roots = new Map<string, Component>();
  const arrangements = new Map<string, BuiltArrangement>();
  const shownListeners: Array<() => void> = [];
  const panelCache = new Map<string, PanelHandle>();
  /** Pi's renderer lookup for each tool, past pie-boy's own resolver. */
  const nextRenderers = new Map<string, () => ToolRenderers | undefined>();

  const theme = () => ctxRef!.ui.theme;
  const redraw = createRedraw(() => requestRender());
  const { now, every, redrawAt } = redraw;
  const screenHost = createScreenHost(() => tui, theme);
  /** The terminal's default foreground, kept at the theme's text colour (shell/foreground.ts). */
  const foreground = themeForeground(() => ctxRef?.ui.theme);
  const pageKey = (tab: number, page: number) => `${tab}:${page}`;
  const currentKey = () => pageKey(activeTab, activePage[activeTab]!);
  const currentPage = () => pages[activeTab]![activePage[activeTab]!];
  const requestRender = () => tui?.requestRender();
  const changed = (data: Versioned) => {
    data.version++;
    requestRender();
  };
  const notifyShown = () => {
    for (const listener of shownListeners) listener();
  };

  const env: PanelEnv = {
    statusArt, keys,
    theme,
    state,
    now, every, redrawAt,
    focused: (id) => editorFocused() && panelMode() && focusedId() === id,
    focusPanel: (id) => {
      focus.set(currentKey(), id);
      panelChoice = true;
    },
    tui: () => tui,
    renderersFor: (name) => nextRenderers.get(name)?.(),
    cwd: () => ctxRef?.cwd ?? process.cwd(),
  };

  const handleFor = (id: string): PanelHandle => {
    if (id === "transcript") {
      if (!transcript) throw new Error("transcript is not available");
      // Pi's own transcript under the same title rule as the other panels. It stays
      // at the left edge and full width when it spans the screen, which Pi needs to
      // draw images whose top has scrolled out of view.
      transcriptHandle ??= {
        ...framed(theme, () => "TRANSCRIPT", transcript, "none", () => env.focused("transcript")),
        scroll: transcript as PanelHandle["scroll"],
      };
      return transcriptHandle;
    }
    let handle = panelCache.get(id);
    if (!handle) {
      const factory = PANELS.get(id);
      if (!factory) throw new Error(`unknown panel "${id}"`);
      handle = factory(env);
      panelCache.set(id, handle);
    }
    return handle;
  };

  const arrangementFor = (key: string, page: PageDef): BuiltArrangement => {
    let built = arrangements.get(key);
    if (!built) {
      try {
        built = buildArrangement(page.layout, (id) => handleFor(id).component, theme, screenHost);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        built = { component: noSignal(theme, () => `LAYOUT ERROR: ${message}`, every), panelsAt: () => [] };
      }
      arrangements.set(key, built);
    }
    return built;
  };

  const screenWidth = () => tabBar.lastWidth || tui?.terminal.columns || 80;

  /** Panels a page shows at the current width (or its maximized panel), in layout order. */
  const panelsOf = (tab: number, page: number): string[] => {
    const key = pageKey(tab, page);
    const max = maximized.get(key);
    if (max) return [max];
    return arrangementFor(key, pages[tab]![page]!).panelsAt(screenWidth());
  };

  /** Panels of the shown page. */
  const visiblePanels = (): string[] => panelsOf(activeTab, activePage[activeTab]!);
  const panelMode = () => panelChoice ?? !visiblePanels().includes("transcript");

  /** Pages that would show the conversation now; the agent finishing elsewhere makes them blink. */
  const showsTranscript = (tab: number, page: number) => panelsOf(tab, page).includes("transcript");

  /**
   * Whether Pi's editor has the keys (not a selector or a dialog). The TUI interface
   * Pi passes has no focus query; pi-tui's two screens (both exported) have one.
   */
  const editorFocused = () =>
    editor !== undefined && (tui instanceof TuiAltScreen || tui instanceof TuiMainScreen) && tui.getFocusedComponent() === editor;

  const tabComponent = tabArea(editorFocused, () => screenHost.cancelDrag());

  /** The page's `primary` panel present now, else the transcript, else the first scrollable panel. */
  const primaryPanel = (): string | undefined => {
    const ids = visiblePanels();
    const wanted = currentPage()?.primary;
    for (const id of wanted === undefined ? [] : Array.isArray(wanted) ? wanted : [wanted]) if (ids.includes(id)) return id;
    if (ids.includes("transcript")) return "transcript";
    return ids.find((id) => handleFor(id).scroll) ?? ids[0];
  };

  /**
   * The panel the panel-mode keys act on: the one picked with tab, else the first
   * list, else the primary panel.
   */
  const focusedId = (): string | undefined => {
    const ids = visiblePanels();
    const chosen = focus.get(currentKey());
    if (chosen && ids.includes(chosen)) return chosen;
    return ids.find((id) => id !== "transcript" && handleFor(id).list) ?? primaryPanel();
  };

  const blinkOn = () => state.termAttention && every(480) % 2 === 0;

  const clock = () => {
    const t = theme();
    const timeNow = now();
    redrawAt((Math.floor(timeNow / 60000) + 1) * 60000);
    const time = new Date(timeNow).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const rad = state.agentRunning ? t.fg(every(360) % 2 === 0 ? "warning" : "muted", "☢") : t.fg("dim", "☢");
    return `${rad} ${t.fg("muted", time)}`;
  };

  // Every tab has the same two bars; a tab with one layout shows it as its only inner tab.
  const tabBar = new TabBar({
    theme,
    labels: () => tabs.map((tab) => tab.label),
    active: () => activeTab,
    blinking: (index) => blinkOn() && pages[index]!.some((_page, p) => showsTranscript(index, p)),
    right: clock,
    notice: () => editorFocused() ? undefined : theme().fg("warning", "Close Pi dialog"),
    onSelect: (index) => selectTab(index),
  });

  const pageBar = new TabBar({
    theme,
    inner: true,
    anchor: (width) => tabBar.activeMiddle(width),
    labels: () => pages[activeTab]!.map((page) => page.label),
    active: () => activePage[activeTab]!,
    blinking: (index) => blinkOn() && showsTranscript(activeTab, index),
    onSelect: (index) => selectPage(index),
  });

  const rootFor = (): Component => {
    const key = currentKey();
    const max = maximized.get(key);
    const rootKey = `${key}|${max ?? ""}`;
    let root = roots.get(rootKey);
    if (!root) {
      const body = max ? handleFor(max).component : arrangementFor(key, currentPage()!).component;
      root = new VStack([
        { component: imageGuard, basis: 0, grow: 0, shrink: 0, minSize: 0 },
        { component: tabComponent(new VStack([
          { component: tabBar, basis: 1, grow: 0, shrink: 0, minSize: 1 },
          { component: pageBar, basis: 1, grow: 0, shrink: 0, minSize: 1 },
          { component: body, basis: 0, grow: 1, shrink: 1, minSize: 1 },
        ])), basis: 0, grow: 1, shrink: 1, minSize: 3 },
        { component: dock!, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
      ]);
      (root as RootWithBase)[BASE] = baseRoot;
      roots.set(rootKey, root);
    }
    return root;
  };

  const setTabsShown = (shown: boolean) => {
    if (shown === tabsShown) return;
    tabsShown = shown;
    notifyShown();
  };

  const imageGuard = toolImageGuard(() => tabsShown, () => transcript, () => pi.getSettings().terminal?.showImages ?? true);

  /** Capture Pi's fullscreen root (unwrapping ours after /reload) and mount the shown page. */
  const attach = () => {
    if (!tui) return;
    if (!isViewportTUI(tui)) {
      setTabsShown(false);
      return;
    }
    const current = piRoot(tui);
    const base = current?.[BASE] ?? current;
    const children = (base as { children?: Component[] } | undefined)?.children;
    const first = children?.[0] as { scrollTo?: unknown } | undefined;
    if (!base || children?.length !== 2 || typeof first?.scrollTo !== "function") {
      setTabsShown(false);
      if (!warnedShape) {
        warnedShape = true;
        ctxRef?.ui.notify("pie-boy: Pi's fullscreen layout has an unexpected shape; tabs are disabled", "warning");
      }
      return;
    }
    setTabsShown(true);
    if (base !== baseRoot) {
      baseRoot = base;
      transcript = children[0];
      transcriptHandle = undefined;
      dock = children[1];
      roots.clear();
      arrangements.clear();
    }
    mount();
  };

  /** Whether the tabs stepped aside for a small terminal, so that it is told once each time. */
  let small = false;
  const tooSmall = () => !!tui && (tui.terminal.columns < MIN_COLUMNS || tui.terminal.rows < MIN_ROWS);
  /** Whether a root is Pi's own or one of the tabs': another extension's is left alone. */
  const ours = (root: Component | undefined) => !!root && (root === baseRoot || [...roots.values()].includes(root));
  /**
   * The terminal was resized: step aside, or come back. The editor's frames do it too
   * (watchRoot), but a Pi dialog in its place draws no editor.
   */
  const onResize = () => {
    if (tui && isViewportTUI(tui) && baseRoot && ours(piRoot(tui))) queueMicrotask(mount);
  };

  const mount = () => {
    if (!tui || !isViewportTUI(tui) || !baseRoot) return;
    if (tooSmall()) {
      setTabsShown(false);
      if (!small) {
        small = true;
        ctxRef?.ui.notify("pie-boy: the terminal is " + tui.terminal.columns + " x " + tui.terminal.rows + ", smaller than " + MIN_COLUMNS + " x " + MIN_ROWS + "; the tabs come back when it is larger", "info");
      }
      if (piRoot(tui) !== baseRoot) {
        tui.setLayoutRoot(baseRoot);
        tui.requestRender();
      }
      return;
    }
    small = false;
    setTabsShown(true);
    const root = rootFor();
    // Pi invalidates only the components it shows (on a theme change, for one), so
    // a page coming on screen draws from scratch.
    root.invalidate();
    tui.setLayoutRoot(root);
    // Not a forced render: that clears the screen (ESC[2J), and terminals built on
    // libghostty-vt (herdr, Ghostty) then free every Kitty image without a placement,
    // while pi-tui still counts it as sent and only places it again; the image of a
    // page left and come back to would stay blank. The changed rows are drawn anyway.
    tui.requestRender();
  };

  /**
   * Called on every frame from the editor: keep the terminal's default foreground at
   * the theme's text colour, and the tabs mounted across mode switches.
   */
  const watchRoot = () => {
    if (tui) foreground.follow(tui);
    // `tui` follows Pi's current renderer. Switching to fullscreen mounts Pi's own
    // root again; put the tabs back, or attach for the first time when the
    // session started in regular mode.
    if (tui && isViewportTUI(tui)) {
      const live = piRoot(tui);
      if (!baseRoot) queueMicrotask(attach);
      // Pi's own root: put the tabs back (mount keeps it in a small terminal). The tabs in
      // a terminal made small: step aside.
      else if (live === baseRoot || (tooSmall() && ours(live))) queueMicrotask(mount);
    } else {
      // Regular mode has no execution log; leave new tool calls in the transcript.
      setTabsShown(false);
    }
  };

  const onPageChange = () => {
    if (visiblePanels().includes("transcript") && state.termAttention) {
      state.termAttention = false;
      changed(state);
    }
    mount();
    notifyShown();
  };

  const selectTab = (index: number) => {
    if (index < 0 || index >= tabs.length) return;
    if (index !== activeTab) panelChoice = undefined;
    activeTab = index;
    onPageChange();
  };

  const selectPage = (index: number) => {
    const count = pages[activeTab]!.length;
    if (index < 0 || index >= count) return;
    if (index !== activePage[activeTab]) panelChoice = undefined;
    activePage[activeTab] = index;
    onPageChange();
  };

  const shell: Shell = {
    tabs, keys,
    state,
    features: {
      state,
      context: () => ctxRef,
      requestRender,
      changed,
      shows: (panel) => tabsShown && visiblePanels().includes(panel),
      onShownChange: (listener) => {
        shownListeners.push(listener);
      },
    },
    theme,
    now, every, redrawAt,
    requestRender,
    tabsShown: () => tabsShown,
    editorFocused,
    editorMenuOpen: () => editor?.isShowingAutocomplete() ?? false,
    panelMode,
    setPanelMode: (on) => {
      panelChoice = on;
    },
    ignoreTyping: () => {
      ignoredAt = Date.now();
      requestRender();
    },
    typingIgnored,
    visiblePanels,
    focusedId,
    primaryPanel,
    handleFor,
    focusPanel: (id) => {
      focus.set(currentKey(), id);
    },
    toggleMaximized: () => {
      panelChoice = panelMode();
      const key = currentKey();
      const id = focusedId();
      if (maximized.has(key)) maximized.delete(key);
      else if (id) maximized.set(key, id);
      onPageChange();
    },
    selectTab,
    stepTab: (step) => selectTab((activeTab + step + tabs.length) % tabs.length),
    stepPage: (step) => {
      const count = pages[activeTab]!.length;
      selectPage((activePage[activeTab]! + step + count) % count);
    },
  };

  /* ------------------------------------------------------------ events */

  pi.registerToolRenderer((toolName, next) => {
    nextRenderers.set(toolName, next);
    takeCarry();
    return tabsShown ? HIDDEN : next();
  });

  pi.on("session_start", (_event, ctx) => {
    ctxRef = ctx;
    if (ctx.mode !== "tui" || !ctx.hasUI) {
      setTabsShown(false);
      return;
    }
    takeCarry();
    ctx.ui.setWorkingVisible(false);
    process.stdout.off("resize", onResize);
    process.stdout.on("resize", onResize);
    ctx.ui.setEditorComponent((tuiArg, editorTheme, keybindings) => {
      tui = tuiArg;
      editor = pieBoyEditor(shell, watchRoot, tuiArg, editorTheme, keybindings);
      attach();
      return editor;
    });
  });

  pi.on("session_shutdown", (event) => {
    if (event.reason !== "quit" && tabsShown) carried[CARRY_TABS_SHOWN] = true;
    screenHost.preview(undefined);
    redraw.stop();
    process.stdout.off("resize", onResize);
    // On quit, Pi exits next.
    foreground.release(event.reason === "quit");
    if (ctxRef?.mode === "tui" && ctxRef.hasUI && editor) {
      ctxRef.ui.setEditorComponent(undefined);
      ctxRef.ui.setWorkingVisible(true);
    }
    editor = undefined;
    if (tui && isViewportTUI(tui) && baseRoot) {
      tui.setLayoutRoot(baseRoot);
      tui.requestRender(true);
    }
    roots.clear();
    arrangements.clear();
    panelCache.clear();
    // The session's context is stale from here on (FeatureEnv.context).
    ctxRef = undefined;
  });

  pi.on("agent_start", () => {
    state.agentRunning = true;
    state.agentStartedAt = Date.now();
    changed(state);
  });

  pi.on("agent_end", () => {
    state.agentRunning = false;
    const somewhere = pages.some((list, t) => list.some((_page, p) => showsTranscript(t, p)));
    if (somewhere && !visiblePanels().includes("transcript")) state.termAttention = true;
    changed(state);
  });

  return shell;
}
