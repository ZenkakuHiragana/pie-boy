/**
 * What a page layout is (layout.ts, the config's `tabs`), apart from the builder
 * (screen/layout.ts) so that config.ts reads the config's layouts while pie-boy
 * loads, without loading the builder.
 */

/** A share of the parent's usable width (for a node in a row) or height (in a column), such as "30%". */
export type Share = `${number}%`;

/** Layout description. A string is a panel id. */
export type LayoutNode =
  | string
  | { panel: string; size?: Share }
  | { leftToRight: LayoutNode[]; size?: Share }
  | { topToBottom: LayoutNode[]; size?: Share }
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

/** A layout, or two layouts chosen by the terminal width. */
export type Arrangement = LayoutNode | { minWidth: number; wide: LayoutNode; narrow: LayoutNode };

/** Where a node is in an arrangement, as keys and indexes from its top: ["wide", "leftToRight", 1]. */
export type LayoutPath = Array<string | number>;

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
  if (typeof node === "object" && "leftToRight" in node) return visit({ ...node, leftToRight: node.leftToRight.map((part) => mapLayout(part, visit)) });
  if (typeof node === "object" && "topToBottom" in node) return visit({ ...node, topToBottom: node.topToBottom.map((part) => mapLayout(part, visit)) });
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

/** Accept rounded totals only when normalizing them still explains every written digit. */
export function shareProblem(parts: readonly LayoutNode[]): string | undefined {
  return totalProblem(parts.map(part => typeof part === "string" ? undefined : part.size));
}

function totalProblem(parts: readonly (Share | undefined)[]): string | undefined {
  const sizes = parts.filter(size => size !== undefined);
  const total = sizes.reduce((sum, size) => sum + shareFraction(size), 0);
  const epsilon = Number.EPSILON * parts.length;
  if (sizes.length < parts.length) return total < 1 - epsilon ? undefined : "sizes must leave room for unsized parts";
  if (Math.abs(total - 1) <= epsilon) return undefined;
  for (const size of sizes) {
    const digits = size.slice(0, -1).split(".")[1]?.length ?? 0;
    const percent = shareFraction(size) * 100;
    if (Math.abs(percent / total - percent) > 0.5 * 10 ** -digits) return "sizes must add up to 100%";
  }
  return undefined;
}

export function fractions(sizes: readonly (Share | undefined)[]): number[] {
  const values = sizes.map(size => size && shareFraction(size));
  const total = values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  const free = values.filter(value => value === undefined).length;
  return values.map(value => free ? (value ?? (1 - total) / free) : value! / total);
}

/** Round boundaries rather than individual widths so rounding never creates a gap. */
export function allocate(sizes: readonly (Share | undefined)[], available: number): number[] {
  let end = 0;
  let used = 0;
  return fractions(sizes).map((fraction, index) => {
    end += fraction;
    const remaining = sizes.length - index - 1;
    const limit = available < sizes.length ? Math.min(available, used + 1) : available - remaining;
    const next = remaining === 0 ? available : Math.min(limit, Math.max(used + 1, Math.round(end * available + 1e-9)));
    const cells = next - used;
    used = next;
    return cells;
  });
}

/**
 * Keep the other shares (including omissions) whenever the two neighbours
 * can express the new split. A single omitted neighbour can still take the
 * rest; with several omissions, moving one usually gives it an explicit size.
 */
export function moveBoundary(sizes: readonly (Share | undefined)[], available: number, before: number, delta: number): (Share | undefined)[] {
  const after = before + 1;
  const wanted = allocate(sizes, available);
  wanted[before] += delta;
  wanted[after] -= delta;
  const matches = (candidate: (Share | undefined)[]) =>
    !totalProblem(candidate) &&
    allocate(candidate, available).every((cells, i) => cells === wanted[i]);

  const shares = fractions(sizes);
  const free = sizes.filter(size => !size).length;
  const implicit = free === 1 ? sizes.indexOf(undefined) : free === 2 && !sizes[before] && !sizes[after] ? after : -1;
  // The old boundary may be clamped to leave one cell for each part.
  // Aim for the dropped cell itself, not an offset from the unclamped boundary.
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
  const edge = sum(wanted.slice(0, after)) / available;
  const left = edge - sum(shares.slice(0, before));
  const right = shares[before]! + shares[after]! - left;
  const percent = (value: number, digits: number): Share => `${Number((100 * value).toFixed(digits))}%`;
  for (let digits = 0; digits <= 10; digits++) {
    const next = sizes.slice();
    if (before !== implicit) next[before] = percent(left, digits);
    if (after !== implicit) next[after] = percent(right, digits);
    if (next.some(size => size && !(parseFloat(size) > 0 && parseFloat(size) < 100))) continue;
    if (matches(next)) return next;
  }

  // A rounded total may require more digits in all shares. Preserve the
  // proportions of the other parts instead of freezing their rounded cells.
  if (left > 0 && right > 0) {
    shares[before] = left;
    shares[after] = right;
    const precise = shares.map(value => percent(value, 10));
    if (precise.every(size => parseFloat(size) > 0 && parseFloat(size) < 100) && matches(precise)) return precise;
  }

  // Clamping may leave the original pair too small for the new boundary.
  // Encode the measured boundaries together in that case, not independently.
  let end = 0;
  let previous = 0;
  const scale = 1e10;
  return wanted.map<Share>(cells => {
    end += cells;
    const edge = Math.round(end / available * scale);
    const size = (edge - previous) / (scale / 100);
    previous = edge;
    return `${size}%`;
  });
}
