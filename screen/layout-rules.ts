/**
 * What a page layout is (layout.ts, the config's `pages`) and the rules it must
 * keep, apart from the builder (screen/layout.ts) so that config.ts checks the
 * config's layouts while pie-boy loads, without loading the builder.
 */

/** A share of the terminal's width (for a node in a row) or height (in a column), such as "30%". */
export type Share = `${number}%`;

/** Layout description. A string is a panel id. */
export type LayoutNode =
  | string
  | { panel: string; size?: Share }
  | { row: LayoutNode[]; size?: Share }
  | { column: LayoutNode[]; size?: Share };

/**
 * Who has the keys when the user switches to a page: the editor, or the panels
 * (panel mode). Without it, the editor on a page that shows the transcript, else the panels.
 */
export type PageFocus = "editor" | "panels";

/** A layout, or two layouts chosen by the terminal width. */
export type Arrangement = LayoutNode | { minWidth: number; wide: LayoutNode; narrow: LayoutNode };

/** A `size` as a fraction. Throws when it is not a share between 0% and 100%. */
export function shareFraction(size: string): number {
  const match = /^(\d+(?:\.\d+)?)%$/.exec(size);
  const percent = match ? Number(match[1]) : Number.NaN;
  if (!(percent > 0 && percent < 100)) throw new Error(`size "${size}" is not a share between 0% and 100%`);
  return percent / 100;
}

/**
 * The panel ids a layout names, in order, once its rules are checked. Throws when
 * the layout breaks one, with where (`path`, as config.ts names the layout, then
 * .row[1] and so on): a panel named twice (one component is laid out once per
 * frame), a row or column without exactly one part without `size` (Pi's stacks hand
 * spare space to several growing parts unevenly, so one part takes the rest and the
 * others keep their share; see Split in screen/layout.ts), or a size that is not a share.
 */
export function layoutPanels(node: LayoutNode, path = "layout"): string[] {
  const ids: string[] = [];
  const visit = (n: LayoutNode, at: string): void => {
    if (typeof n !== "string" && n.size !== undefined) {
      try {
        shareFraction(n.size);
      } catch (error) {
        throw new Error(`${at}.size: ${(error as Error).message}`);
      }
    }
    if (typeof n === "string" || "panel" in n) {
      const id = typeof n === "string" ? n : n.panel;
      if (ids.includes(id)) throw new Error(`${at}: panel "${id}" appears twice in one layout`);
      ids.push(id);
      return;
    }
    const [axis, parts] = "row" in n ? (["row", n.row] as const) : (["column", n.column] as const);
    const rest = parts.filter((part) => typeof part === "string" || part.size === undefined).length;
    if (rest !== 1) throw new Error(`${at}.${axis}: a ${axis} needs exactly one part without "size", to take the rest (it has ${rest})`);
    parts.forEach((part, index) => visit(part, `${at}.${axis}[${index}]`));
  };
  visit(node, path);
  return ids;
}

/** The panel ids an arrangement names, in both of its layouts, once their rules are checked (layoutPanels). */
export function arrangementPanels(arrangement: Arrangement, path = "layout"): string[] {
  return typeof arrangement === "object" && "minWidth" in arrangement
    ? [...layoutPanels(arrangement.wide, `${path}.wide`), ...layoutPanels(arrangement.narrow, `${path}.narrow`)]
    : layoutPanels(arrangement, path);
}
