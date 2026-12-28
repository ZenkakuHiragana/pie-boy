/**
 * Which tab, inner tab (page) and panel are shown, and whether the panels or Pi's
 * editor have the keys. It knows the pages' layouts only by the panels they show,
 * and nothing of Pi's screen (shell/mount.ts).
 */
import type { PanelHandle } from "../panels/registry.ts";
import type { PageDef, TabDef } from "../screen/layout.ts";

export interface Pages {
  /** The pages of each tab. */
  readonly tabPages: readonly (readonly PageDef[])[];
  activeTab(): number;
  /** The page a tab shows (kept while another tab is shown). */
  activePage(tab: number): number;
  /** The key of the shown page, for what is kept per page. */
  currentKey(): string;
  currentPage(): PageDef;
  /** The panel the shown page has maximized, if any. */
  maximized(): string | undefined;
  /** How many times another page than the one shown has been shown (PanelEnv.pageEntries). */
  entries(): number;
  /** Panels a page shows at the current width (or its maximized panel), in layout order. */
  panelsOf(tab: number, page: number): string[];
  /** Panels of the shown page. */
  visiblePanels(): string[];
  /** The panels have the keys: as chosen since the page was shown, else as the page asks (PageDef.focus), else when the page does not show the transcript. */
  panelMode(): boolean;
  setPanelMode(on: boolean): void;
  /**
   * The panel the panel-mode keys act on: the one selected on the page, else the first
   * list or terminal, else the primary panel.
   */
  focusedId(): string | undefined;
  /** The page's `primary` panel present now, else the transcript, else the first scrollable panel. */
  primaryPanel(): string | undefined;
  /** Select a panel of the shown page (kept per page). Who has the keys stays. */
  selectPanel(id: string): void;
  /** Maximize the selected panel, or put the page back. Who has the keys stays. */
  toggleMaximized(): void;
  /** Show a tab; out of range is ignored. Another tab than the one shown drops the choice of who has the keys. */
  selectTab(index: number): void;
  /** Show a page of the shown tab; out of range is ignored. Another page drops the choice of who has the keys. */
  selectPage(index: number): void;
  /** Show the next (step 1) or previous (step -1) tab, wrapping around. */
  stepTab(step: number): void;
  /** Show the next (step 1) or previous (step -1) page of the shown tab, wrapping around. */
  stepPage(step: number): void;
}


/**
 * `layoutPanels` gives the panels a page's layout shows at the current width, and
 * `panel` what a panel offers the keys. `onPageChange` is called after each
 * selectTab and selectPage in range (the page shown chosen again too) and each
 * toggleMaximized.
 */
export function createPages(
  tabs: readonly TabDef[],
  layoutPanels: (key: string, page: PageDef) => string[],
  panel: (id: string) => Pick<PanelHandle, "list" | "scroll" | "terminal">,
  onPageChange: () => void,
): Pages {
  const tabPages = tabs.map((tab) => tab.pages);
  let activeTab = 0;
  const activePage = tabs.map(() => 0);
  /** Whether the panels have the keys, as chosen since the page was shown; undefined: by the page. */
  let panelChoice: boolean | undefined;
  /** Selected panel and maximized panel, per page. */
  const focus = new Map<string, string>();
  const maximized = new Map<string, string>();
  let entries = 0;

  const pageKey = (tab: number, page: number) => `${tab}:${page}`;
  const currentKey = () => pageKey(activeTab, activePage[activeTab]!);
  const panelsOf = (tab: number, page: number): string[] => {
    const key = pageKey(tab, page);
    const max = maximized.get(key);
    if (max) return [max];
    return layoutPanels(key, tabPages[tab]![page]!);
  };
  const visiblePanels = (): string[] => panelsOf(activeTab, activePage[activeTab]!);
  const panelMode = () => {
    if (panelChoice !== undefined) return panelChoice;
    const pageFocus = tabPages[activeTab]![activePage[activeTab]!]?.focus;
    return pageFocus ? pageFocus === "panels" : !visiblePanels().includes("transcript");
  };
  const primaryPanel = (): string | undefined => {
    const ids = visiblePanels();
    const wanted = tabPages[activeTab]![activePage[activeTab]!]?.primary;
    for (const id of wanted === undefined ? [] : Array.isArray(wanted) ? wanted : [wanted]) if (ids.includes(id)) return id;
    if (ids.includes("transcript")) return "transcript";
    return ids.find((id) => panel(id).scroll) ?? ids[0];
  };
  const focusedId = (): string | undefined => {
    const ids = visiblePanels();
    const chosen = focus.get(currentKey());
    if (chosen && ids.includes(chosen)) return chosen;
    return ids.find((id) => {
      if (id === "transcript") return false;
      const handle = panel(id);
      return handle.list !== undefined || handle.terminal !== undefined;
    }) ?? primaryPanel();
  };
  const selectTab = (index: number) => {
    if (index < 0 || index >= tabs.length) return;
    if (index !== activeTab) panelChoice = undefined;
    const before = currentKey();
    activeTab = index;
    if (currentKey() !== before) entries++;
    onPageChange();
  };
  const selectPage = (index: number) => {
    const count = tabPages[activeTab]!.length;
    if (index < 0 || index >= count) return;
    if (index !== activePage[activeTab]) {
      panelChoice = undefined;
      entries++;
    }
    activePage[activeTab] = index;
    onPageChange();
  };

  return {
    tabPages,
    activeTab: () => activeTab,
    activePage: (tab) => activePage[tab]!,
    currentKey,
    currentPage: () => tabPages[activeTab]![activePage[activeTab]!]!,
    maximized: () => maximized.get(currentKey()),
    entries: () => entries,
    panelsOf,
    visiblePanels,
    panelMode,
    setPanelMode: (on) => {
      panelChoice = on;
    },
    focusedId,
    primaryPanel,
    selectPanel: (id) => {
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
    selectPage,
    stepTab: (step) => selectTab((activeTab + step + tabs.length) % tabs.length),
    stepPage: (step) => {
      const count = tabPages[activeTab]!.length;
      selectPage((activePage[activeTab]! + step + count) % count);
    },
  };
}
