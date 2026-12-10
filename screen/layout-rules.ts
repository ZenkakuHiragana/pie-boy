/**
 * What a page layout is (layout.ts, the config's `pages`), apart from the builder
 * (screen/layout.ts) so that config.ts reads the config's layouts while pie-boy
 * loads, without loading the builder.
 */

/** A share of the terminal's width (for a node in a row) or height (in a column), such as "30%". */
export type Share = `${number}%`;

/** Layout description. A string is a panel id. */
export type LayoutNode =
  | string
  | { panel: string; size?: Share }
  | { row: LayoutNode[]; size?: Share }
  | { column: LayoutNode[]; size?: Share }
  | LayoutError;

/**
 * A part of a config's layout that cannot be shown as written (config.ts, layout.ts):
 * the builder shows `error` in its place. `raw` is what the file has there.
 */
export interface LayoutError {
  error: string;
  raw: unknown;
  size?: Share;
}

/**
 * Who has the keys when the user switches to a page: the editor, or the panels
 * (panel mode). Without it, the editor on a page that shows the transcript, else the panels.
 */
export type PageFocus = "editor" | "panels";

/** A layout, or two layouts chosen by the terminal width. */
export type Arrangement = LayoutNode | { minWidth: number; wide: LayoutNode; narrow: LayoutNode };

/** Where a node is in an arrangement, as keys and indexes from its top: ["wide", "row", 1]. */
export type LayoutPath = Array<string | number>;

/** The cells a part with `share` (a fraction) of `dimension` cells gets: rounded, at least one. */
export function cellsOf(share: number, dimension: number): number {
  return Math.max(1, Math.round(share * dimension));
}

/**
 * The share of `dimension` cells that gives a part `cells` cells (cellsOf), with as
 * few decimals as can: "30%" for 71 of 237 cells,
 * "30.5%" for 61 of 200. One decimal is enough up to 1000 cells. `cells` is more than
 * zero and less than `dimension`.
 */
export function shortestShare(cells: number, dimension: number): Share {
  const exact = (cells / dimension) * 100;
  for (let digits = 0; digits < 10; digits++) {
    const percent = Number(exact.toFixed(digits));
    if (percent > 0 && percent < 100 && cellsOf(percent / 100, dimension) === cells) return `${percent}%`;
  }
  return `${exact}%`;
}

/** A `size` as a fraction. Throws when it is not a share between 0% and 100%. */
export function shareFraction(size: string): number {
  const match = /^(\d+(?:\.\d+)?)%$/.exec(size);
  const percent = match ? Number(match[1]) : Number.NaN;
  if (!(percent > 0 && percent < 100)) throw new Error(`size "${size}" is not a share between 0% and 100%`);
  return percent / 100;
}

/**
 * Each part of a layout, in order: `visit` gives the part to put in its place. A row's
 * or column's parts are visited before it.
 */
export function mapLayout(node: LayoutNode, visit: (part: LayoutNode) => LayoutNode): LayoutNode {
  if (typeof node === "object" && "row" in node) return visit({ ...node, row: node.row.map((part) => mapLayout(part, visit)) });
  if (typeof node === "object" && "column" in node) return visit({ ...node, column: node.column.map((part) => mapLayout(part, visit)) });
  return visit(node);
}

/** Both layouts of an arrangement, mapped as mapLayout maps them. */
export function mapArrangement(arrangement: Arrangement, visit: (part: LayoutNode) => LayoutNode): Arrangement {
  return typeof arrangement === "object" && "minWidth" in arrangement
    ? { ...arrangement, wide: mapLayout(arrangement.wide, visit), narrow: mapLayout(arrangement.narrow, visit) }
    : mapLayout(arrangement, visit);
}

/** The panel ids a layout names, in order; a part that cannot be shown names none. */
export function layoutPanels(node: LayoutNode): string[] {
  const ids: string[] = [];
  mapLayout(node, (part) => {
    if (typeof part === "string") ids.push(part);
    else if ("panel" in part) ids.push(part.panel);
    return part;
  });
  return ids;
}

/** The panel ids an arrangement names, in both of its layouts. */
export function arrangementPanels(arrangement: Arrangement): string[] {
  return typeof arrangement === "object" && "minWidth" in arrangement
    ? [...layoutPanels(arrangement.wide), ...layoutPanels(arrangement.narrow)]
    : layoutPanels(arrangement);
}
