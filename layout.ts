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
 *   "panel-id"                    a panel
 *   { panel: "panel-id", size? }  a panel with a size
 *   { row: [nodes], size? }       side by side, divided by a rule
 *   { column: [nodes], size? }    stacked top to bottom
 *
 * `size` is a share of the terminal's width for a node in a row, or of its
 * height for a node in a column, such as "30%". The nodes of a row or column
 * without `size` share what the others leave equally; if every node has one, the
 * last takes the rest. A sized node shrinks when the screen is too small for it.
 * Moving a boundary with the mouse (a row's rule, or in a column the title of the
 * part below it) writes the new shares to the layout of the config's `pages` it came
 * from, or keeps them for the built-in layout (layout-sizes.ts).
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
 * else after the last one. What an entry leaves out (`layout`, `focus`, `primary`)
 * is kept from the inner tab it replaces; `primary` names the panels to look for in
 * order, so one that the new layout has not is passed over. A panel that is not there
 * (a term:<name> whose name is not among the config's terminals, or another panel that
 * is not registered; the built-in panels are registered by then, as index.ts loads them
 * first) is shown as NO PANEL in its place, and one in `primary` drops it. A new inner
 * tab without a layout shows LAYOUT ERROR. An entry for a tab that is not there and a
 * second entry for the same inner tab are not used. Each is told to `problems`, but
 * entries for the tabs `off` (features turned off) wait untold. An inner tab whose
 * layout an entry gives has no `builtIn`.
 */
function applyPages(tabs: TabDef[], pages: readonly PageConfig[], terminals: Readonly<Record<string, unknown>>, off: readonly string[], problems: string[]): TabDef[] {
  /** The entry used for each inner tab, by tab and label: the first. */
  const used = new Map<string, number>();
  return pages.reduce((current, page) => {
    const { index } = page;
    const skip = (why: string) => {
      problems.push(`pages[${index}]${why}; this inner tab is not used`);
      return current;
    };
    if (off.includes(page.tab)) return current;
    const key = page.tab + "\0" + page.label;
    const first = used.get(key);
    if (first !== undefined) return skip(`: ${page.tab} > ${page.label} is set by pages[${first}] already`);
    used.set(key, index);
    const at = current.findIndex((tab) => tab.label === page.tab);
    if (at < 0) return skip(`.tab: no tab "${page.tab}" (tabs: ${current.map((tab) => tab.label).join(", ")})`);
    // A term: panel registered by an earlier instance in this process may be one the config no longer has.
    const known = (id: string) => {
      const terminal = terminalName(id);
      return terminal !== undefined ? Object.hasOwn(terminals, terminal) : id === "transcript" || PANELS.has(id);
    };
    // Told once for each panel, also when both layouts of the arrangement have it.
    const missing = new Set<string>();
    const layout = page.layout && mapArrangement(page.layout, (part) => {
      const id = typeof part === "string" ? part : "panel" in part ? part.panel : undefined;
      if (id === undefined || known(id)) return part;
      if (!missing.has(id)) problems.push(`pages[${index}].layout: no panel "${id}"; shown as NO PANEL`);
      missing.add(id);
      return { error: `NO PANEL: ${id}`, raw: part, ...(typeof part === "object" && part.size ? { size: part.size } : {}) };
    });
    let primary = page.primary;
    const unknown = (primary === undefined ? [] : Array.isArray(primary) ? primary : [primary]).find((id) => !known(id));
    if (unknown !== undefined) {
      problems.push(`pages[${index}].primary: no panel "${unknown}"; ignored`);
      primary = undefined;
    }
    const tab = current[at]!;
    const existing = tab.pages.find((other) => other.label === page.label);
    let fallback: PageDef["layout"] | undefined = existing?.layout;
    if (!layout && !fallback) {
      const why = `: a new inner tab "${page.label}" needs a layout`;
      problems.push(`pages[${index}].layout${why}; shown as LAYOUT ERROR`);
      fallback = { error: `LAYOUT ERROR: pages[${index}]${why}`, raw: undefined };
    }
    const added: PageDef = {
      ...existing,
      label: page.label,
      layout: layout ?? fallback!,
      ...(page.focus ? { focus: page.focus } : {}),
      ...(primary ? { primary } : {}),
    };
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
  return applyPages(tabs.filter((tab) => config.radio.enabled || tab.label !== "RADIO").map((tab): TabDef => {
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
  }).map((tab) => ({
    ...tab,
    pages: tab.pages.map((page) => ({ ...page, layout: kept?.(tab.label, page.label, page.layout) ?? page.layout, builtIn: page.layout })),
  })), config.pages, config.terminals, config.radio.enabled ? [] : ["RADIO"], problems);
}

export default tabs;
