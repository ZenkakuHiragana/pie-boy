/**
 * Tabs, inner tabs and panel placement.
 *
 * A tab has inner tabs (`pages`), each with a `label` and a `layout`, so every tab
 * has the same two tab bars.
 *
 * A layout is a layout node, or two of them chosen by the terminal width:
 *   { minWidth: 160, wide: node, narrow: node }
 * uses `wide` when the terminal is at least `minWidth` columns wide.
 *
 * A layout node is one of:
 *   "panel-id"                          a panel
 *   { panel: "panel-id", size? }        a panel with a size
 *   { leftToRight: [nodes], size? }     side by side, divided by a rule
 *   { topToBottom: [nodes], size? }     stacked top to bottom
 *
 * `size` is a share of the room its parent lays its parts out in, such as "30%":
 * of the width in leftToRight, of the height in topToBottom. The parts without
 * `size` share what the others leave equally; which sizes a split can have,
 * shareProblem (screen/layout-rules.ts) says. A sized node shrinks when the screen is
 * too small for it. Moving a boundary with the mouse resizes the two parts beside it,
 * and writes the new shares to the layout of the config's `tabs` it came from, or
 * keeps them for the built-in layout (layout-sizes.ts).
 * Each panel can appear at most once per layout node tree (`wide` and `narrow`
 * may both use it).
 *
 * Panels: transcript, thinking, tools, toollog, vitals, context, usage, history,
 * effectlist, effectdetail, promptparts, prompttext, toollist, tooldetail,
 * skilllist, skilltext, modellist, modeldetail, extensions, tree, location, sessions,
 * stations, radiosearch, radiooutput, nowplaying, nosignal, questlist, questdetail,
 * and terminal:<name> for each of the config's terminals
 *
 * The config's `tabs` are written in the same way and applied last (applyPages).
 *
 * Tabs that show "transcript" at the current width blink when the agent finishes
 * while none of them is shown. When the transcript is narrower than the
 * terminal, Pi does not draw an image whose top row has scrolled out of view,
 * and Mermaid diagrams wider than the transcript fall back to source code.
 */
import { DEFAULT_CONFIG, type PageConfig, type PieBoyConfig, terminalName } from "./config.ts";
import { PANELS } from "./panels/registry.ts";
import { type Arrangement, mapArrangement } from "./screen/layout-rules.ts";
import type { PageDef, TabDef } from "./screen/layout.ts";

const tabs: TabDef[] = [
  {
    label: "TERM",
    pages: [
      {
        label: "CHAT",
        layout: {
          minWidth: 160,
          wide: {
            leftToRight: [
              { topToBottom: [{ panel: "thinking", size: "20%" }, "transcript"] },
              { panel: "toollog", size: "43%" },
            ],
          },
          narrow: {
            topToBottom: [{ leftToRight: ["thinking", { panel: "tools", size: "34%" }], size: "20%" }, "transcript"],
          },
        },
      },
      { label: "LOG", layout: "toollog" },
    ],
  },
  {
    label: "STAT",
    pages: [
      { label: "STATUS", layout: "vitals" },
      {
        label: "DETAIL",
        layout: {
          minWidth: 120,
          wide: { topToBottom: [{ leftToRight: ["context", { panel: "usage", size: "45%" }], size: "45%" }, "history"] },
          narrow: { topToBottom: [{ panel: "context", size: "35%" }, { panel: "usage", size: "20%" }, "history"] },
        },
      },
      {
        label: "EFFECTS",
        layout: {
          minWidth: 120,
          wide: { leftToRight: [{ panel: "effectlist", size: "32%" }, "effectdetail"] },
          narrow: { topToBottom: [{ panel: "effectlist", size: "35%" }, "effectdetail"] },
        },
      },
    ],
  },
  {
    label: "INV",
    pages: [
      {
        label: "PROMPT",
        layout: {
          minWidth: 120,
          wide: { leftToRight: [{ panel: "promptparts", size: "31%" }, "prompttext"] },
          narrow: { topToBottom: [{ panel: "promptparts", size: "25%" }, "prompttext"] },
        },
      },
      {
        label: "TOOLS",
        layout: {
          minWidth: 120,
          wide: { leftToRight: [{ panel: "toollist", size: "31%" }, "tooldetail"] },
          narrow: { topToBottom: [{ panel: "toollist", size: "25%" }, "tooldetail"] },
        },
      },
      {
        label: "SKILLS",
        layout: {
          minWidth: 120,
          wide: { leftToRight: [{ panel: "skilllist", size: "31%" }, "skilltext"] },
          narrow: { topToBottom: [{ panel: "skilllist", size: "25%" }, "skilltext"] },
        },
      },
    ],
  },
  {
    label: "DATA",
    pages: [
      {
        label: "MODELS",
        layout: {
          minWidth: 120,
          wide: { leftToRight: [{ panel: "modellist", size: "40%" }, "modeldetail"] },
          narrow: { topToBottom: [{ panel: "modellist", size: "50%" }, "modeldetail"] },
        },
      },
      { label: "EXTENSIONS", layout: "extensions" },
    ],
  },
  {
    label: "MAP",
    pages: [
      {
        label: "TREE",
        layout: {
          minWidth: 120,
          wide: { leftToRight: ["tree", { panel: "location", size: "36%" }] },
          narrow: { topToBottom: ["tree", { panel: "location", size: "40%" }] },
        },
      },
      { label: "SESSIONS", layout: "sessions" },
    ],
  },
  {
    label: "RADIO",
    pages: [
      {
        label: "STATIONS",
        layout: {
          minWidth: 100,
          wide: { leftToRight: [{ panel: "stations", size: "32%" }, "nowplaying"] },
          narrow: { topToBottom: [{ panel: "stations", size: "40%" }, "nowplaying"] },
        },
      },
      {
        label: "SEARCH",
        layout: {
          minWidth: 100,
          wide: { leftToRight: [{ panel: "radiosearch", size: "32%" }, "nowplaying"] },
          narrow: { topToBottom: [{ panel: "radiosearch", size: "50%" }, "nowplaying"] },
        },
      },
      {
        label: "OUTPUT",
        layout: {
          minWidth: 100,
          wide: { leftToRight: [{ panel: "radiooutput", size: "32%" }, "nowplaying"] },
          narrow: { topToBottom: [{ panel: "radiooutput", size: "40%" }, "nowplaying"] },
        },
      },
    ],
  },
];

/**
 * The config's inner tabs, each in its tab: in place of the inner tab of the same label,
 * else after the last one, in the order the config has them. An entry without a layout
 * keeps the layout of the inner tab it replaces. A panel that is not there (a
 * terminal:<name> whose name is not among the config's terminals, or another panel
 * that is not registered; the built-in panels are registered by then, as index.ts
 * loads them first) is shown as NO PANEL in its place. A new inner tab without a
 * layout shows LAYOUT ERROR. The entries for a tab that is not there are not used.
 * Each is told to `problems`, but entries for the tabs `off` (features turned off)
 * wait untold. An inner tab whose layout an entry gives has no `builtIn`.
 */
function applyPages(tabs: TabDef[], pages: readonly PageConfig[], terminals: Readonly<Record<string, unknown>>, off: readonly string[], problems: string[]): TabDef[] {
  /** The tabs that are not there, told once each. */
  const absent = new Set<string>();
  return pages.reduce((current, page) => {
    const path = `tabs.${page.tab}.${page.label}`;
    if (off.includes(page.tab)) return current;
    const at = current.findIndex((tab) => tab.label === page.tab);
    if (at < 0) {
      if (!absent.has(page.tab)) problems.push(`tabs.${page.tab}: no such tab (tabs: ${current.map((tab) => tab.label).join(", ")}); its inner tabs are not used`);
      absent.add(page.tab);
      return current;
    }
    // A terminal: panel registered by an earlier instance in this process may be one the config no longer has.
    const known = (id: string) => {
      const terminal = terminalName(id);
      return terminal !== undefined ? Object.hasOwn(terminals, terminal) : id === "transcript" || PANELS.has(id);
    };
    // Told once for each panel, also when both layouts of the arrangement have it.
    const missing = new Set<string>();
    const layout = page.layout && mapArrangement(page.layout, (part) => {
      const id = typeof part === "string" ? part : "panel" in part ? part.panel : undefined;
      if (id === undefined || known(id)) return part;
      if (!missing.has(id)) problems.push(`${path}.layout: no panel "${id}"; shown as NO PANEL`);
      missing.add(id);
      return { error: `NO PANEL: ${id}`, raw: part, ...(typeof part === "object" && part.size ? { size: part.size } : {}) };
    });
    const tab = current[at]!;
    const existing = tab.pages.find((other) => other.label === page.label);
    let fallback: PageDef["layout"] | undefined = existing?.layout;
    if (!layout && !fallback) {
      const why = `: a new inner tab "${page.label}" needs a layout`;
      problems.push(`${path}.layout${why}; shown as LAYOUT ERROR`);
      fallback = { error: `LAYOUT ERROR: ${path}${why}`, raw: undefined };
    }
    const added: PageDef = { ...existing, label: page.label, layout: layout ?? fallback! };
    if (layout) delete added.builtIn;
    const pagesOfTab = existing ? tab.pages.map((other) => (other === existing ? added : other)) : [...tab.pages, added];
    return current.map((other, i) => (i === at ? { label: tab.label, pages: pagesOfTab } : other));
  }, tabs);
}

/** The layout kept for an inner tab with the sizes moved on its built-in layout `builtIn` (layout-sizes.ts), if any. */
export type KeptLayout = (tab: string, label: string, builtIn: Arrangement) => Arrangement | undefined;

/**
 * Select optional pages before the shell is constructed, each with its built-in layout
 * (`builtIn`) and showing what `kept` has for it, then apply the config's pages;
 * `problems` is told of the config's inner tabs that are not used.
 */
export function createTabs(config: PieBoyConfig = DEFAULT_CONFIG, problems: string[] = [], kept?: KeptLayout): TabDef[] {
  return applyPages(tabs.filter((tab) => config.features.radio || tab.label !== "RADIO").map((tab): TabDef => {
    if (tab.label === "DATA" && config.features.quest) return { ...tab, pages: [{
      label: "QUEST",
      layout: {
        minWidth: 120,
        wide: { leftToRight: [{ panel: "questlist", size: "31%" }, "questdetail"] },
        narrow: { topToBottom: [{ panel: "questlist", size: "25%" }, "questdetail"] },
      },
    }, ...tab.pages] };
    return tab;
  }).map((tab) => ({
    ...tab,
    pages: tab.pages.map((page) => ({ ...page, layout: kept?.(tab.label, page.label, page.layout) ?? page.layout, builtIn: page.layout })),
  })), config.pages, config.terminals, config.features.radio ? [] : ["RADIO"], problems);
}

export default tabs;
