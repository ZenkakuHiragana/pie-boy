/**
 * How the tabs are put on Pi's fullscreen screen, and taken off.
 *
 * Pi's fullscreen root is VStack([transcript ScrollView, dock]) (chat-viewport.js in
 * pi-coding-agent). The tabs keep the dock and swap what sits above it: the root of
 * a page is built around the dock in shell/controller.ts (`shownPage`).
 *
 * Depends on Pi's root through piRoot (pi-internals.ts), and on the two-child shape of
 * the root. When either does not match, the extension leaves Pi's screen alone,
 * including the tool calls in the transcript.
 */
import { type Component, isViewportTUI, type TUI } from "@earendil-works/pi-tui";
import { piRoot as piRootOf } from "../pi-internals.ts";

/** On the roots of the tabs: Pi's own root they were built on (found again after /reload). */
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

/**
 * The smallest terminal the tabs are shown in: below it some panels have no row of their
 * own (80 x 14 shows every panel of STAT › DETAIL with a line). In a smaller one, Pi's own
 * screen is shown, so that the chat can still be read, until the terminal is larger.
 */
const MIN_COLUMNS = 80;
const MIN_ROWS = 14;

type RootWithBase = Component & { [BASE]?: Component };

const piRoot = (tui: Parameters<typeof piRootOf>[0]) => piRootOf(tui) as RootWithBase | undefined;

export interface Mount {
  /**
   * The tabs are on screen (fullscreen, root mounted). While they are, tool calls
   * are hidden from the transcript, and the panels take keys in panel mode;
   * otherwise Pi's editor has them. Pi asks for a call's renderers when it creates
   * the call's block, so blocks made in one mode keep that mode's look until Pi
   * rebuilds the transcript (/reload, a session switch).
   */
  tabsShown(): boolean;
  /** Pi's transcript ScrollView, once Pi's root is found. */
  transcript(): Component | undefined;
  /** The session started in the TUI: take the carry over, and follow the terminal's size. */
  start(): void;
  /**
   * Take what the previous instance carried over (CARRY_TABS_SHOWN), once. It sets
   * tabsShown only, without telling shownChanged: it comes before anything is shown.
   */
  takeCarry(): void;
  /**
   * Find Pi's fullscreen root (unwrapping ours after /reload) and show the page.
   * Called when Pi makes the editor, and from onEditorFrame until the root is found.
   */
  attach(): void;
  /**
   * Put the root of the shown page on Pi's screen; in a terminal smaller than
   * MIN_COLUMNS x MIN_ROWS, Pi's own root instead, with the tabs not shown.
   */
  showPage(): void;
  /** Called on every frame the editor draws: keep the tabs mounted across mode switches and resizes. */
  onEditorFrame(): void;
  /** The session has no fullscreen TUI: the tabs are not shown. */
  markHidden(): void;
  /** The session shuts down: carry the tabs over (unless Pi quits), and put Pi's own root back. */
  detach(reason: string): void;
}

export function createMount(options: {
  tui: () => TUI | undefined;
  /**
   * The shown page: `key` names its root (the page and its maximized panel), which
   * `build` makes around Pi's dock the first time. Roots are kept until Pi's root
   * is replaced or the session shuts down.
   */
  shownPage: () => { key: string; build: (dock: Component) => Component };
  /** Whether this Pi has what the tabs need (internalProblems); without it they are not shown, and it is told elsewhere. */
  tabsWork: () => boolean;
  notify: (message: string, type: "info" | "warning") => void;
  /** tabsShown changed. */
  shownChanged: () => void;
  /** Pi's root, and so its transcript and dock, was replaced: drop what was built on the old ones. */
  piScreenReplaced: () => void;
}): Mount {
  const { tui, shownPage, tabsWork, notify, shownChanged, piScreenReplaced } = options;
  /** Pi's root and its two children, found together by attach. */
  let pi: { base: Component; transcript: Component; dock: Component } | undefined;
  /** The roots of the pages built on Pi's root, by shownPage's key. */
  const roots = new Map<string, { root: Component; refresh: () => void }>();
  // Pi invalidates only the mounted root (e.g. on a theme change). Hidden
  // pages catch up on return. An ordinary switch must not evict Pi's cached
  // Markdown for every message in the transcript.
  let generation = 0;
  let tabsShown = false;
  let carryTaken = false;
  let warnedShape = false;
  /** Whether the tabs stepped aside for a small terminal, so that it is told once each time. */
  let small = false;

  const setTabsShown = (shown: boolean) => {
    if (shown === tabsShown) return;
    tabsShown = shown;
    shownChanged();
  };
  const takeCarry = () => {
    if (carryTaken) return;
    carryTaken = true;
    if (carried[CARRY_TABS_SHOWN] === true) tabsShown = true;
    delete carried[CARRY_TABS_SHOWN];
  };
  const tooSmall = () => {
    const ui = tui();
    return !!ui && (ui.terminal.columns < MIN_COLUMNS || ui.terminal.rows < MIN_ROWS);
  };
  /** Whether a root is Pi's own or one of the tabs': another extension's is left alone. */
  const ours = (root: Component | undefined) => !!root && (root === pi?.base || [...roots.values()].some((page) => page.root === root));

  const attach = () => {
    const ui = tui();
    if (!ui) return;
    if (!isViewportTUI(ui) || !tabsWork()) {
      setTabsShown(false);
      return;
    }
    const current = piRoot(ui);
    const base = current?.[BASE] ?? current;
    const children = (base as { children?: Component[] } | undefined)?.children;
    const first = children?.[0] as { scrollTo?: unknown } | undefined;
    if (!base || children?.length !== 2 || typeof first?.scrollTo !== "function") {
      setTabsShown(false);
      if (!warnedShape) {
        warnedShape = true;
        notify("pie-boy: Pi's fullscreen layout has an unexpected shape; tabs are disabled", "warning");
      }
      return;
    }
    setTabsShown(true);
    if (base !== pi?.base) {
      pi = { base, transcript: children[0]!, dock: children[1]! };
      roots.clear();
      piScreenReplaced();
    }
    showPage();
  };

  const showPage = () => {
    const ui = tui();
    if (!ui || !isViewportTUI(ui) || !pi) return;
    if (tooSmall()) {
      setTabsShown(false);
      if (!small) {
        small = true;
        notify("pie-boy: the terminal is " + ui.terminal.columns + " x " + ui.terminal.rows + ", smaller than " + MIN_COLUMNS + " x " + MIN_ROWS + "; the tabs come back when it is larger", "info");
      }
      if (piRoot(ui) !== pi.base) {
        pi.base.invalidate();
        ui.setLayoutRoot(pi.base);
        ui.requestRender();
      }
      return;
    }
    small = false;
    setTabsShown(true);
    // While Pi owned the screen we could not observe its invalidations.
    if (piRoot(ui) === pi.base) generation++;
    const page = shownPage();
    let mounted = roots.get(page.key);
    if (!mounted) {
      const root = page.build(pi.dock);
      (root as RootWithBase)[BASE] = pi.base;
      // Only wrap the page we built, never Pi's transcript or dock. Catching
      // up a hidden page must not invalidate the page we just left.
      const invalidate = root.invalidate.bind(root);
      let seen = -1;
      const refresh = () => {
        if (seen === generation) return;
        invalidate();
        seen = generation;
      };
      root.invalidate = () => {
        generation++;
        refresh();
      };
      mounted = { root, refresh };
      roots.set(page.key, mounted);
    }
    mounted.refresh();
    ui.setLayoutRoot(mounted.root);
    // Not a forced render: that clears the screen (ESC[2J), and terminals built on
    // libghostty-vt (herdr, Ghostty) then free every Kitty image without a placement,
    // while pi-tui still counts it as sent and only places it again; the image of a
    // page left and come back to would stay blank. The changed rows are drawn anyway.
    ui.requestRender();
  };

  /**
   * The terminal was resized: step aside, or come back. The editor's frames do it too
   * (onEditorFrame), but a Pi dialog in its place draws no editor.
   */
  const onResize = () => {
    const ui = tui();
    if (ui && isViewportTUI(ui) && pi && ours(piRoot(ui))) queueMicrotask(showPage);
  };

  return {
    tabsShown: () => tabsShown,
    transcript: () => pi?.transcript,
    start: () => {
      takeCarry();
      process.stdout.off("resize", onResize);
      process.stdout.on("resize", onResize);
    },
    takeCarry,
    attach,
    showPage,
    onEditorFrame: () => {
      const ui = tui();
      // `tui` follows Pi's current renderer. Switching to fullscreen mounts Pi's own
      // root again; put the tabs back, or attach for the first time when the
      // session started in regular mode.
      if (ui && isViewportTUI(ui)) {
        const live = piRoot(ui);
        if (!pi) queueMicrotask(attach);
        // Pi's own root: put the tabs back (showPage keeps it in a small terminal). The
        // tabs in a terminal made small: step aside.
        else if (live === pi.base || (tooSmall() && ours(live))) queueMicrotask(showPage);
      } else {
        // Regular mode has no execution log; leave new tool calls in the transcript.
        setTabsShown(false);
      }
    },
    markHidden: () => setTabsShown(false),
    detach: (reason) => {
      if (reason !== "quit" && tabsShown) carried[CARRY_TABS_SHOWN] = true;
      process.stdout.off("resize", onResize);
      const ui = tui();
      if (ui && isViewportTUI(ui) && pi) {
        ui.setLayoutRoot(pi.base);
        ui.requestRender(true);
      }
      roots.clear();
    },
  };
}
