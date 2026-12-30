/**
 * The tabbed screen: the tab bars, the shown page's panels and Pi's dock put
 * together, and Pi's events. Which tab, page and panel are shown is in
 * shell/pages.ts; how the screen is put on Pi's fullscreen TUI, in shell/mount.ts.
 *
 * The root of a page keeps Pi's dock (pending messages, working row, widgets,
 * editor, footer) as is, so the editor and Pi's footer stay on every tab:
 *
 *   VStack([tab area (tab bar, inner tab bar, page), dock])
 *
 * with two parts of no height before them: NO_CONVERSATION and the guard against tool
 * images.
 *
 * The transcript ScrollView is one of the panels a page can place, so Pi keeps
 * drawing the conversation itself (Mermaid, images, other extensions' views).
 * Tool calls are drawn in the execution log panel instead of the transcript, and
 * the images of their results are turned off (shell/tool-images.ts).
 *
 * Cost: each redraw of the screen also redraws the panels shown, so the screen
 * is redrawn on a timer while something moves (including the STATUS logo), and
 * otherwise once a minute for the clock.
 */
import {
  type Component,
  ScrollView,
  Text,
  type TUI,
  TuiAltScreen,
  TuiMainScreen,
  VStack,
  visibleWidth,
} from "@earendil-works/pi-tui";
import {
  type CustomEditor,
  type ExtensionAPI,
  type ExtensionContext,
  type Theme,
  type ToolRenderers,
  VERSION,
} from "@earendil-works/pi-coding-agent";
import defaultTabs from "../layout.ts";
import { createKeybindings, type PieBoyKeys } from "../keybindings.ts";
import type { StatusArt } from "../panels/status-art.ts";
import type { FeatureEnv } from "../features/env.ts";
import { PANELS, type PanelEnv, type PanelHandle } from "../panels/registry.ts";
import { framed } from "../screen/frame.ts";
import { buildArrangement, type BuiltArrangement, type PageDef, type Resized, type SizeStore, type TabDef, TitleLine } from "../screen/layout.ts";
import { noSignal } from "../screen/nosignal.ts";
import { tabArea } from "../screen/tab-area.ts";
import { TabBar } from "../screen/tabbar.ts";
import { radios } from "../state/radio-lifetime.ts";
import { type PieBoyState, createState, type Versioned } from "../state/core.ts";
import { pieBoyEditor } from "./editor.ts";
import { themeForeground } from "./foreground.ts";
import { createMount } from "./mount.ts";
import { createPages } from "./pages.ts";
import { createRedraw } from "./redraw.ts";
import { createScreenHost } from "./screen-host.ts";
import { pageSpace } from "../screen/page-space.ts";
import { toolImageGuard } from "./tool-images.ts";
import { internalProblems, layoutLeaves, piChat } from "../pi-internals.ts";

/**
 * What Pi scrolls in place of the conversation on a page without it: Pi's viewport keys
 * while the editor has the keys, and a mouse wheel that nothing under the pointer takes,
 * scroll Pi's primary scroll view, which would otherwise be the first panel's that
 * scrolls. This one is first on every page and empty, so they move nothing; the
 * transcript, primary too, takes its place where it is shown (Pi's layout keeps the
 * last primary one it finds).
 */
const NO_CONVERSATION = new ScrollView(new Text("", 0, 0), { primary: true, overscroll: "contain", scrollbar: "hidden" });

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

/** `sizes` keeps the boundaries the mouse moves; without it they last until pie-boy is loaded again. */
export function createShell(pi: ExtensionAPI, tabs: readonly TabDef[] = defaultTabs, statusArt?: StatusArt, keys = createKeybindings(), sizes?: SizeStore): Shell {
  const state = createState();
  let ctxRef: ExtensionContext | undefined;
  let tui: TUI | undefined;
  let editor: CustomEditor | undefined;
  /** What does not work with this Pi, found when Pi first makes the editor and told then. */
  let internals: ReturnType<typeof internalProblems> | undefined;
  /** Whether the transcript's shape was told not to match, once. */
  let chatTold = false;
  let ignoredAt: number | undefined;
  const typingIgnored = () => {
    if (ignoredAt === undefined || now() >= ignoredAt + IGNORED_MS) return false;
    redrawAt(ignoredAt + IGNORED_MS);
    return true;
  };
  const arrangements = new Map<string, BuiltArrangement>();
  const shownListeners: Array<() => void> = [];
  const panelCache = new Map<string, PanelHandle>();
  /** Pi's renderer lookup for each tool, past pie-boy's own resolver. */
  const nextRenderers = new Map<string, () => ToolRenderers | undefined>();

  const theme = () => ctxRef!.ui.theme;
  const redraw = createRedraw(() => requestRender());
  const { now, every, redrawAt } = redraw;
  const screenHost = createScreenHost(() => tui, theme);
  const space = pageSpace(screenHost);
  /** The terminal's default foreground, kept at the theme's text colour (shell/foreground.ts). */
  const foreground = themeForeground(() => ctxRef?.ui.theme);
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
    focused: (id) => editorFocused() && pages.panelMode() && pages.focusedId() === id,
    focusPanel: (id) => {
      pages.selectPanel(id);
      pages.setPanelMode(true);
    },
    pageEntries: () => pages.entries(),
    tui: () => tui,
    renderersFor: (name) => nextRenderers.get(name)?.(),
    cwd: () => ctxRef?.cwd ?? process.cwd(),
  };

  const handleFor = (id: string): PanelHandle => {
    const cached = panelCache.get(id);
    if (cached) return cached;
    let handle: PanelHandle;
    if (id === "transcript") {
      const transcript = mount.transcript();
      if (!transcript) throw new Error("transcript is not available");
      // Pi's own transcript under the same title rule as the other panels. It stays
      // at the left edge and full width when it spans the screen, which Pi needs to
      // draw images whose top has scrolled out of view.
      handle = {
        ...framed(theme, () => "TRANSCRIPT", transcript, "none", () => env.focused("transcript")),
        scroll: transcript as unknown as PanelHandle["scroll"],
      };
    } else {
      const factory = PANELS.get(id);
      if (!factory) throw new Error(`unknown panel "${id}"`);
      handle = factory(env);
    }
    panelCache.set(id, handle);
    return handle;
  };

  const arrangementFor = (key: string, page: PageDef): BuiltArrangement => {
    let built = arrangements.get(key);
    if (!built) {
      const tab = tabs.find((other) => other.pages.includes(page))!.label;
      // The moved boundary stays on screen when it cannot be kept.
      const resized: Resized | undefined = sizes && ((parts) => {
        sizes.resized(tab, page, parts).catch((error: unknown) => {
          ctxRef?.ui.notify(`pie-boy: the new size is not saved: ${error instanceof Error ? error.message : String(error)}`, "warning");
        });
      });
      try {
        built = buildArrangement(page.layout, (id) => handleFor(id).component, (text) => noSignal(env, () => text), theme, space.body, resized);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        built = { component: noSignal(env, () => `LAYOUT ERROR: ${message}`), panelsAt: () => [] };
      }
      arrangements.set(key, built);
    }
    return built;
  };

  const screenWidth = () => tabBar.lastWidth || tui?.terminal.columns || 80;

  const pages = createPages(tabs, (key, page) => arrangementFor(key, page).panelsAt(screenWidth()), handleFor, () => onPageChange());

  /** Pages that would show the conversation now; the agent finishing elsewhere makes them blink. */
  const showsTranscript = (tab: number, page: number) => pages.panelsOf(tab, page).includes("transcript");

  /**
   * Whether Pi's editor has the keys (not a selector or a dialog). The TUI interface
   * Pi passes has no focus query; pi-tui's two screens (both exported) have one.
   */
  const editorFocused = () =>
    editor !== undefined && (tui instanceof TuiAltScreen || tui instanceof TuiMainScreen) && tui.getFocusedComponent() === editor;

  /**
   * A click in a panel gives it the keys, before the panel acts on the click. Its title rule, the handle of a boundary, is
   * not in it.
   */
  const clickedIn = (component: Component) => {
    if (component instanceof TitleLine) return;
    for (const [id, handle] of panelCache) {
      if (!layoutLeaves(handle.component).includes(component)) continue;
      if (!(pages.panelMode() && pages.focusedId() === id)) {
        env.focusPanel(id);
        requestRender();
      }
      return;
    }
  };

  const tabComponent = tabArea(editorFocused, () => screenHost.cancelDrag(), clickedIn);

  const blinkOn = () => state.termAttention && every(480) % 2 === 0;

  const clock = (available: number) => {
    const t = theme();
    const timeNow = now();
    redrawAt((Math.floor(timeNow / 60000) + 1) * 60000);
    const time = new Date(timeNow).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const rad = state.agentRunning ? t.fg(every(360) % 2 === 0 ? "warning" : "muted", "☢") : t.fg("dim", "☢");
    const stamp = `${rad} ${t.fg("muted", time)}`;
    if (radios.get(state)?.data.status !== "playing") return stamp;
    const playing = `${t.fg("accent", "♪")} ${stamp}`;
    return visibleWidth(playing) <= available ? playing : stamp;
  };

  // Every tab has the same two bars.
  const tabBar = new TabBar({
    theme,
    labels: () => tabs.map((tab) => tab.label),
    active: () => pages.activeTab(),
    blinking: (index) => blinkOn() && pages.tabPages[index]!.some((_page, p) => showsTranscript(index, p)),
    right: clock,
    notice: () => editorFocused() ? undefined : theme().fg("warning", "Close Pi dialog"),
    onSelect: (index) => pages.selectTab(index),
    // A resize event alone still sees the previous frame's width. Notify features
    // once shows() sees the new layout, including panels that no longer draw.
    onWidthChange: (previous, width) => {
      if (pages.maximized()) return;
      const layout = arrangementFor(pages.currentKey(), pages.currentPage());
      const before = layout.panelsAt(previous), after = layout.panelsAt(width);
      if (before.length !== after.length || before.some((id) => !after.includes(id))) notifyShown();
    },
  });

  const pageBar = new TabBar({
    theme,
    inner: true,
    anchor: (width) => tabBar.activeMiddle(width),
    labels: () => pages.tabPages[pages.activeTab()]!.map((page) => page.label),
    active: () => pages.activePage(pages.activeTab()),
    blinking: (index) => blinkOn() && showsTranscript(pages.activeTab(), index),
    onSelect: (index) => pages.selectPage(index),
  });

  const imageGuard = toolImageGuard(() => mount.tabsShown(), () => mount.transcript(), () => pi.getSettings().terminal?.showImages ?? true);

  const mount = createMount({
    tui: () => tui,
    shownPage: () => {
      const key = pages.currentKey();
      const max = pages.maximized();
      return {
        key: `${key}|${max ?? ""}`,
        build: (dock) => {
          const body = max ? handleFor(max).component : arrangementFor(key, pages.currentPage()).component;
          return new VStack([
            { component: NO_CONVERSATION, basis: 0, grow: 0, shrink: 0, minSize: 0 },
            { component: imageGuard, basis: 0, grow: 0, shrink: 0, minSize: 0 },
            { component: tabComponent(new VStack([
              { component: tabBar, basis: 1, grow: 0, shrink: 0, minSize: 1 },
              { component: pageBar, basis: 1, grow: 0, shrink: 0, minSize: 1 },
              { component: body, basis: 0, grow: 1, shrink: 1, minSize: 1 },
            ])), basis: 0, grow: 1, shrink: 1, minSize: 3 },
            { component: space.measureDock(dock), basis: "auto", grow: 0, shrink: 1, minSize: 1 },
          ]);
        },
      };
    },
    tabsWork: () => internals?.tabs ?? true,
    notify: (message, type) => ctxRef?.ui.notify(message, type),
    shownChanged: notifyShown,
    piScreenReplaced: () => {
      panelCache.delete("transcript");
      arrangements.clear();
      const transcript = mount.transcript();
      if (!chatTold && transcript && !piChat(transcript)) {
        chatTold = true;
        ctxRef?.ui.notify(`pie-boy: Pi ${VERSION}'s transcript is not shaped as pie-boy knows it; the images of tool results are not hidden`, "warning");
      }
    },
  });

  /**
   * Called on every frame from the editor: keep the terminal's default foreground at
   * the theme's text colour, and the tabs mounted across mode switches.
   */
  const onEditorFrame = () => {
    if (tui) foreground.follow(tui);
    mount.onEditorFrame();
  };

  const onPageChange = () => {
    if (pages.visiblePanels().includes("transcript") && state.termAttention) {
      state.termAttention = false;
      changed(state);
    }
    mount.showPage();
    notifyShown();
  };

  const shell: Shell = {
    tabs, keys,
    state,
    features: {
      state,
      context: () => ctxRef,
      requestRender,
      invalidate: () => {
        tui?.invalidate();
        requestRender();
      },
      changed,
      shows: (panel) => mount.tabsShown() && pages.visiblePanels().includes(panel),
      onShownChange: (listener) => {
        shownListeners.push(listener);
      },
    },
    theme,
    now, every, redrawAt,
    requestRender,
    tabsShown: () => mount.tabsShown(),
    editorFocused,
    editorMenuOpen: () => editor?.isShowingAutocomplete() ?? false,
    panelMode: pages.panelMode,
    setPanelMode: pages.setPanelMode,
    ignoreTyping: () => {
      ignoredAt = Date.now();
      requestRender();
    },
    typingIgnored,
    visiblePanels: pages.visiblePanels,
    focusedId: pages.focusedId,
    handleFor,
    focusPanel: pages.selectPanel,
    toggleMaximized: pages.toggleMaximized,
    selectTab: pages.selectTab,
    stepTab: pages.stepTab,
    stepPage: pages.stepPage,
  };

  /* ------------------------------------------------------------ events */

  pi.registerToolRenderer((toolName, next) => {
    nextRenderers.set(toolName, next);
    mount.takeCarry();
    return mount.tabsShown() ? HIDDEN : next();
  });

  pi.on("session_start", (_event, ctx) => {
    ctxRef = ctx;
    if (ctx.mode !== "tui" || !ctx.hasUI) {
      mount.markHidden();
      return;
    }
    mount.start();
    ctx.ui.setWorkingVisible(false);
    ctx.ui.setEditorComponent((tuiArg, editorTheme, keybindings) => {
      tui = tuiArg;
      if (!internals) {
        internals = internalProblems(tuiArg);
        if (internals.problems.length) {
          ctx.ui.notify([`pie-boy: Pi ${VERSION} has changed where pie-boy reaches into it; these do not work:`, ...internals.problems.map((problem) => "- " + problem)].join("\n"), "warning");
        }
      }
      editor = pieBoyEditor(shell, onEditorFrame, tuiArg, editorTheme, keybindings);
      mount.attach();
      return editor;
    });
  });

  pi.on("session_shutdown", (event) => {
    screenHost.preview(undefined);
    redraw.stop();
    // On quit, Pi exits next.
    foreground.release(event.reason === "quit");
    if (ctxRef?.mode === "tui" && ctxRef.hasUI && editor) {
      ctxRef.ui.setEditorComponent(undefined);
      ctxRef.ui.setWorkingVisible(true);
    }
    editor = undefined;
    mount.detach(event.reason);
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
    const somewhere = pages.tabPages.some((list, t) => list.some((_page, p) => showsTranscript(t, p)));
    if (somewhere && !pages.visiblePanels().includes("transcript")) state.termAttention = true;
    changed(state);
  });

  return shell;
}
