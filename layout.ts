/**
 * Tabs, inner tabs and panel placement.
 *
 * A tab has either one layout (`layout`) or inner tabs (`pages`), each with a
 * `label` and a `layout`. A tab with one layout shows its label as its only
 * inner tab, so every tab has the same two tab bars.
 *
 * A layout is a layout node, or two of them chosen by the terminal width:
 *   { minWidth: 160, wide: node, narrow: node }
 * uses `wide` when the terminal is at least `minWidth` columns wide.
 *
 * A layout node is one of:
 *   "panel-id"                    a panel
 *   { panel: "panel-id", size? }  a panel with a size
 *   { row: [nodes], size? }       side by side, divided by a rule
 *   { column: [nodes], size? }    stacked top to bottom
 *
 * `size` is a share of the terminal's width for a node in a row, or of its
 * height for a node in a column, such as "30%". In each row and column exactly
 * one node has no `size`; it takes the rest. A sized node shrinks when the
 * screen is too small for it. `size` is the starting share: moving a boundary
 * with the mouse (a row's rule, or in a column the title of the part below it)
 * changes the share until pie-boy is loaded again.
 * Each panel can appear at most once per layout node tree (`wide` and `narrow`
 * may both use it).
 *
 * `primary` names the panel that Pi's viewport keys (PageUp / PageDown and the rest)
 * scroll while you type (in panel mode they scroll the selected panel); with a list,
 * the first one present in the current layout is used.
 * It defaults to the transcript, then to the first panel that scrolls, then to
 * the first panel. Panel mode on a page starts on the panel last selected there
 * while that panel is still on screen, else on the first panel that lists things
 * (the arrow keys move in it), else on `primary`.
 *
 * `focus` ("editor" or "panels") says who has the keys when the user switches to
 * the page. Without it, the editor has them on a page that shows the transcript,
 * and the panels (panel mode) on any other page.
 *
 * Panels: transcript, thinking, tools, toollog, vitals, context, usage, history, git,
 * gitfiles, gitdiff, gitlog, promptparts, prompttext, toollist, tooldetail,
 * skilllist, skilltext, modellist, modeldetail, extensions, tree, location, sessions,
 * stations, radiosearch, radiooutput, nowplaying, nosignal, questlist, questdetail,
 * and term:<name> for each of the config's terminals
 *
 * The config's `pages` are written in the same way and applied last (applyPages).
 *
 * Tabs that show "transcript" at the current width blink when the agent finishes
 * while none of them is shown. When the transcript is narrower than the
 * terminal, Pi does not draw an image whose top row has scrolled out of view,
 * and Mermaid diagrams wider than the transcript fall back to source code.
 */
import { DEFAULT_CONFIG, type PageConfig, type PieBoyConfig, terminalName } from "./config.ts";
import { PANELS } from "./panels/registry.ts";
import { arrangementPanels } from "./screen/layout-rules.ts";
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
            row: [
              { column: [{ panel: "thinking", size: "20%" }, "transcript"] },
              { panel: "toollog", size: "43%" },
            ],
          },
          narrow: {
            column: [{ row: ["thinking", { panel: "tools", size: "34%" }], size: "20%" }, "transcript"],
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
          wide: { column: [{ row: ["context", { panel: "usage", size: "45%" }], size: "45%" }, "history"] },
          narrow: { column: [{ panel: "context", size: "35%" }, { panel: "usage", size: "20%" }, "history"] },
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
          wide: { row: [{ panel: "promptparts", size: "31%" }, "prompttext"] },
          narrow: { column: [{ panel: "promptparts", size: "25%" }, "prompttext"] },
        },
        primary: "prompttext",
      },
      {
        label: "TOOLS",
        layout: {
          minWidth: 120,
          wide: { row: [{ panel: "toollist", size: "31%" }, "tooldetail"] },
          narrow: { column: [{ panel: "toollist", size: "25%" }, "tooldetail"] },
        },
        primary: "tooldetail",
      },
      {
        label: "SKILLS",
        layout: {
          minWidth: 120,
          wide: { row: [{ panel: "skilllist", size: "31%" }, "skilltext"] },
          narrow: { column: [{ panel: "skilllist", size: "25%" }, "skilltext"] },
        },
        primary: "skilltext",
      },
    ],
  },
  {
    label: "DATA",
    pages: [
      {
        label: "GIT",
        layout: {
          minWidth: 120,
          wide: { row: [{ column: ["gitfiles", { panel: "gitlog", size: "30%" }], size: "31%" }, "gitdiff"] },
          narrow: { column: ["git", { panel: "gitlog", size: "20%" }] },
        },
        primary: ["gitdiff", "git"],
      },
      {
        label: "MODELS",
        layout: {
          minWidth: 120,
          wide: { row: [{ panel: "modellist", size: "40%" }, "modeldetail"] },
          narrow: { column: [{ panel: "modellist", size: "50%" }, "modeldetail"] },
        },
        primary: "modellist",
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
          wide: { row: ["tree", { panel: "location", size: "36%" }] },
          narrow: { column: ["tree", { panel: "location", size: "40%" }] },
        },
        primary: "tree",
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
          wide: { row: [{ panel: "stations", size: "32%" }, "nowplaying"] },
          narrow: { column: [{ panel: "stations", size: "40%" }, "nowplaying"] },
        },
        primary: "stations",
      },
      {
        label: "SEARCH",
        layout: {
          minWidth: 100,
          wide: { row: [{ panel: "radiosearch", size: "32%" }, "nowplaying"] },
          narrow: { column: [{ panel: "radiosearch", size: "50%" }, "nowplaying"] },
        },
        primary: "radiosearch",
      },
      {
        label: "OUTPUT",
        layout: {
          minWidth: 100,
          wide: { row: [{ panel: "radiooutput", size: "32%" }, "nowplaying"] },
          narrow: { column: [{ panel: "radiooutput", size: "40%" }, "nowplaying"] },
        },
        primary: "radiooutput",
      },
    ],
  },
];

/**
 * The config's pages, each in its tab: in place of the inner tab of the same label,
 * else after the last one. An entry without a layout keeps the layout of the inner
 * tab it replaces. A tab that is not there (RADIO turned off, for one), a new inner
 * tab without a layout, a term:<name> whose name is not among the config's terminals,
 * or another panel that is not registered makes the entry unused, and `problems` is
 * told why; the built-in panels are registered by then (index.ts loads them first).
 * The rules of each layout were checked when the config was read (config.ts).
 */
function applyPages(tabs: TabDef[], pages: readonly PageConfig[], terminals: Readonly<Record<string, unknown>>, problems: string[]): TabDef[] {
  return pages.reduce((current, page, index) => {
    const skip = (why: string) => {
      problems.push(`pages[${index}]${why}; this inner tab is not used`);
      return current;
    };
    const at = current.findIndex((tab) => tab.label === page.tab);
    if (at < 0) return skip(`.tab: no tab "${page.tab}" (tabs: ${current.map((tab) => tab.label).join(", ")})`);
    for (const id of page.layout ? arrangementPanels(page.layout) : []) {
      // A term: panel registered by an earlier instance in this process may be one the config no longer has.
      const terminal = terminalName(id);
      const known = terminal !== undefined ? Object.hasOwn(terminals, terminal) : id === "transcript" || PANELS.has(id);
      if (!known) return skip(`.layout: no panel "${id}"`);
    }
    const tab = current[at]!;
    const own: PageDef[] = "pages" in tab ? tab.pages : [{ label: tab.label, layout: tab.layout, primary: tab.primary }];
    const existing = own.find((other) => other.label === page.label);
    const focus = page.focus ? { focus: page.focus } : {};
    let added: PageDef;
    if (page.layout) added = { label: page.label, layout: page.layout, ...focus };
    else if (existing) added = { ...existing, ...focus };
    else return skip(`.layout: a new inner tab "${page.label}" needs a layout`);
    const pagesOfTab = existing ? own.map((other) => (other === existing ? added : other)) : [...own, added];
    return current.map((other, i) => (i === at ? { label: tab.label, pages: pagesOfTab } : other));
  }, tabs);
}

/**
 * Select optional pages and CHAT panels before the shell is constructed, then apply the
 * config's pages; `problems` is told of the config's inner tabs that are not used.
 */
export function createTabs(config: PieBoyConfig = DEFAULT_CONFIG, problems: string[] = []): TabDef[] {
  const { thinking, toolLog } = config.chat;
  const left = thinking ? { column: [{ panel: "thinking", size: "20%" as const }, "transcript"] } : "transcript";
  const top = [thinking ? "thinking" : undefined, toolLog ? "tools" : undefined].filter((id): id is string => id !== undefined);
  const wide = toolLog ? { row: [left, { panel: "toollog", size: "43%" as const }] } : left;
  const narrow = top.length ? { column: [
    top.length === 2 ? { row: ["thinking", { panel: "tools", size: "34%" as const }], size: "20%" as const } : { panel: top[0]!, size: "20%" as const },
    "transcript",
  ] } : "transcript";
  return applyPages(tabs.filter((tab) => config.radio.enabled || tab.label !== "RADIO").map((tab) => {
    if (!("pages" in tab)) return tab;
    if (tab.label === "TERM") return { ...tab, pages: tab.pages.map((page) => page.label === "CHAT" ? {
      ...page, layout: { minWidth: 160, wide, narrow },
    } : page) };
    if (tab.label === "DATA" && config.quest.enabled) return { ...tab, pages: [{
      label: "QUEST",
      layout: {
        minWidth: 120,
        wide: { row: [{ panel: "questlist", size: "31%" }, "questdetail"] },
        narrow: { column: [{ panel: "questlist", size: "25%" }, "questdetail"] },
      },
      primary: "questdetail",
    }, ...tab.pages] };
    return tab;
  }), config.pages, config.terminals, problems);
}

export default tabs;
