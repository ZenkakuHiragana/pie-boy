/**
 * Page layouts: the types layout.ts is written in, and the builder that turns a
 * layout into rows and columns whose boundaries the mouse can move.
 */
import {
  type Component,
  HStack,
  type StackEntry,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  VStack,
} from "@earendil-works/pi-tui";
import { followEntry } from "../pi-internals.ts";
import { Lines, type ThemeRef } from "./lines.ts";
import { allocate, type Arrangement, type LayoutNode, type LayoutPath, layoutPanels, moveBoundary, type Share } from "./layout-rules.ts";

/** The page body's size in cells. */
export interface TerminalSize {
  width: number;
  height: number;
}

export interface PageDef {
  label: string;
  layout: Arrangement;
  /** The built-in layout (layout.ts) that `layout` is, with the sizes moved on it; none when the config's `tabs` give the layout. */
  builtIn?: Arrangement;
}

/** The new `size` of the node at `path` in an arrangement. */
export interface PartSize {
  path: LayoutPath;
  size: Share;
}

/** Told the new sizes of the nodes a moved boundary changes, all at once. */
export type Resized = (sizes: readonly PartSize[]) => void;

/** Where the boundaries the mouse moves on a page are kept (layout-sizes.ts); rejects with why one is not. */
export interface SizeStore {
  resized(tab: string, page: PageDef, sizes: readonly PartSize[]): Promise<void>;
}

/** A tab: its inner tabs (`pages`), each showing one layout. */
export interface TabDef {
  label: string;
  pages: PageDef[];
}

/** Vertical rule between the columns of a row. Taller than any screen; the layout clips it. */
class Divider implements Component {
  constructor(
    private readonly theme: ThemeRef,
    private readonly onMouse: (event: TuiMouseEvent) => TuiMouseEventResult | undefined,
  ) {}
  render(): string[] {
    return new Array<string>(400).fill(this.theme().fg("borderMuted", "│"));
  }
  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    return this.onMouse(event);
  }
  invalidate(): void {}
}

/** A drag may not shrink either neighbour below this many cells. */
const MIN_PART = 3;

/**
 * Where a moved boundary would go: a vertical line (`row`) at column `x` from row
 * `y`, or a horizontal line (`column`) at row `y` from column `x`, `length` cells
 * long. Terminal cells, zero-based.
 */
export interface Guide {
  axis: "row" | "column";
  x: number;
  y: number;
  length: number;
}

/** What the layout needs from the screen it is shown on. */
export interface ScreenHost {
  size(): TerminalSize;
  /** Show or hide the guide. A new drag also gives the host a way to cancel it. */
  preview(guide: Guide | undefined, cancel?: () => void): void;
}

/**
 * A panel's title rule. In a column, the title of every part but the first is
 * the boundary above it, and dragging it moves that boundary.
 */
export class TitleLine extends Lines {
  /** The boundaries this title is the handle of, one per layout tree it is in. */
  private readonly handles: Array<{ split: Split; onMouse: (event: TuiMouseEvent) => TuiMouseEventResult | undefined }> = [];
  private dragging?: (event: TuiMouseEvent) => TuiMouseEventResult | undefined;
  /** A left click at cell `x` of the title (from its left edge); returns whether it changed what the panel shows. */
  onClick?: (x: number) => boolean;

  addHandle(split: Split, boundary: number): void {
    this.handles.push({ split, onMouse: split.dividerMouse(boundary) });
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type === "press" && event.button === "left") {
      // A panel can sit in several layout trees (a page's wide and narrow layouts);
      // the one on screen is the one Pi laid out last.
      const shown = this.handles.reduce<(typeof this.handles)[number] | undefined>(
        (best, handle) => (!best || handle.split.laidOutAt > best.split.laidOutAt ? handle : best),
        undefined,
      );
      this.dragging = shown?.onMouse;
    }
    const result = this.dragging?.(event);
    if (event.type === "release") this.dragging = undefined;
    if (event.type === "click" && event.button === "left" && this.onClick?.(event.x)) return { handled: true, render: true };
    return result;
  }
}

/** The title rules at the top edge of a component: of a panel, of each part of a row, of a column's first part. */
const topTitles = new WeakMap<Component, TitleLine[]>();

/** Record `title` as the title rule at the top edge of `component` (a framed panel). */
export function setTopTitle(component: Component, title: TitleLine): void {
  topTitles.set(component, [title]);
}

/** A split receives the box allocated to it, not the terminal dimensions. */
type Box = () => TerminalSize;
type Axis = "leftToRight" | "topToBottom";

class Split {
  laidOutAt = 0;
  private cached?: { available: number; cells: number[] };

  constructor(
    private readonly axis: Axis,
    private sizes: (Share | undefined)[],
    private readonly box: Box,
    private readonly host: ScreenHost,
    private readonly at: LayoutPath,
    private readonly resized?: Resized,
  ) {}

  private measure({ width, height } = this.box()) {
    const available = this.axis === "leftToRight" ? Math.max(0, width - this.sizes.length + 1) : height;
    if (this.cached?.available !== available) this.cached = { available, cells: allocate(this.sizes, available) };
    return this.cached;
  }

  child(index: number): TerminalSize {
    const box = this.box();
    const size = this.measure(box).cells[index]!;
    return this.axis === "leftToRight" ? { ...box, width: size } : { ...box, height: size };
  }

  follow(entries: ReadonlyArray<object>): void {
    this.sizes.forEach((_, part) => {
      const entry = entries[this.axis === "leftToRight" ? part * 2 : part];
      if (!entry) return;
      followEntry(entry, {
        basis: () => {
          this.laidOutAt = performance.now();
          return this.measure().cells[part]!;
        },
        grow: () => 0,
        minSize: () => 0,
      });
    });
  }

  /** Only the guide moves during a drag: rewrapping a long transcript on every step is expensive. */
  dividerMouse(boundary: number): (event: TuiMouseEvent) => TuiMouseEventResult | undefined {
    let drag: { from: number; delta: number; start: ReturnType<Split["measure"]>; guide: Guide } | undefined;
    return (event) => {
      const horizontal = this.axis === "leftToRight";
      const at = horizontal ? event.screenX : event.screenY;
      if (event.type === "press" && event.button === "left") {
        if (this.measure().available < this.sizes.length) return undefined;
        const guide: Guide = horizontal
          ? { axis: "row", x: event.screenX, y: event.screenY - event.y, length: event.height }
          : { axis: "column", x: event.screenX - event.x, y: event.screenY, length: event.width };
        drag = { from: at, start: this.measure(), delta: 0, guide };
        this.host.preview(guide, () => {
          drag = undefined;
          this.host.preview(undefined);
        });
        return { capture: true };
      }
      if (!drag) return undefined;
      if (event.type === "drag") {
        const { cells } = drag.start;
        const low = Math.min(0, MIN_PART - cells[boundary]!);
        const high = Math.max(0, cells[boundary + 1]! - MIN_PART);
        drag.delta = Math.max(low, Math.min(high, at - drag.from));
        const { guide, delta } = drag;
        this.host.preview(horizontal ? { ...guide, x: guide.x + delta } : { ...guide, y: guide.y + delta });
        return { handled: true };
      }
      if (event.type === "release") {
        if (drag.delta && drag.start === this.measure()) {
          const next = moveBoundary(this.sizes, drag.start.available, boundary, drag.delta);
          const changes = next.flatMap((size, i) => size && size !== this.sizes[i] ? [{ path: [...this.at, this.axis, i], size }] : []);
          this.sizes = next;
          this.cached = undefined;
          if (changes.length) this.resized?.(changes);
        }
        drag = undefined;
        this.host.preview(undefined);
        return { handled: true, render: true };
      }
      return undefined;
    };
  }
}

/** A row whose sized parts follow a Split. */
class SplitRow extends HStack {
  constructor(children: StackEntry[], split: Split) {
    super(children);
    split.follow(this.entries);
    topTitles.set(
      this,
      children.flatMap((child) => (child.component instanceof Divider ? [] : (topTitles.get(child.component) ?? []))),
    );
  }
}

/** A column whose sized parts follow a Split; the title of each part but the first moves the boundary above it. */
class SplitColumn extends VStack {
  constructor(children: StackEntry[], split: Split) {
    super(children);
    split.follow(this.entries);
    topTitles.set(this, topTitles.get(children[0]!.component) ?? []);
    children.forEach((child, index) => {
      if (index > 0) for (const title of topTitles.get(child.component) ?? []) title.addHandle(split, index - 1);
    });
  }
}

/** What a part that cannot be shown shows instead: its LayoutError's text. */
export type Placeholder = (text: string) => Component;

/**
 * Build the component tree for one layout and list its panels in order.
 * `resolve` returns the component of a panel id, and `placeholder` the one of a part
 * that cannot be shown; `at` is where the layout is in its arrangement. Throws when
 * `resolve` does.
 */
function buildLayout(
  node: LayoutNode,
  resolve: (id: string) => Component,
  theme: ThemeRef,
  host: ScreenHost,
  at: LayoutPath,
  resized: Resized | undefined,
  placeholder: Placeholder,
): { component: Component; ids: string[] } {
  const ids = layoutPanels(node);
  const build = (n: LayoutNode, path: LayoutPath, box: Box): Component => {
    if (typeof n === "string" || "panel" in n) return resolve(typeof n === "string" ? n : n.panel);
    if ("error" in n) return placeholder(n.error);
    if ("leftToRight" in n) return split("leftToRight", n.leftToRight, path, box);
    if ("topToBottom" in n) return split("topToBottom", n.topToBottom, path, box);
    throw new Error(`unknown layout node ${JSON.stringify(n)}`);
  };
  const split = (axis: Axis, parts: LayoutNode[], path: LayoutPath, box: Box): Component => {
    const sizes = new Split(axis, parts.map(part => typeof part === "string" ? undefined : part.size), box, host, path, resized);
    const entries: StackEntry[] = [];
    parts.forEach((part, index) => {
      if (axis === "leftToRight" && index > 0) {
        entries.push({ component: new Divider(theme, sizes.dividerMouse(index - 1)), basis: 1, grow: 0, shrink: 0, minSize: 1 });
      }
      const component = build(part, [...path, axis, index], () => sizes.child(index));
      // Basis, grow and minSize follow the Split (Split.follow).
      entries.push({ component, shrink: 1 });
    });
    return axis === "leftToRight" ? new SplitRow(entries, sizes) : new SplitColumn(entries, sizes);
  };
  return { component: build(node, at, () => host.size()), ids };
}

export interface BuiltArrangement {
  component: Component;
  /** Panels shown at a terminal width, in layout order. */
  panelsAt(width: number): string[];
}

/**
 * Build a page body. A width-dependent arrangement holds both layouts and lets
 * the stack's `visible` test pick one from the terminal width each frame; the
 * hidden one takes no part in layout, so both may name the same panels. `resized`
 * is told each boundary the mouse moves.
 */
export function buildArrangement(
  arrangement: Arrangement,
  resolve: (id: string) => Component,
  placeholder: Placeholder,
  theme: ThemeRef,
  host: ScreenHost,
  resized?: Resized,
): BuiltArrangement {
  if (typeof arrangement === "object" && "minWidth" in arrangement) {
    const { minWidth } = arrangement;
    const wide = buildLayout(arrangement.wide, resolve, theme, host, ["wide"], resized, placeholder);
    const narrow = buildLayout(arrangement.narrow, resolve, theme, host, ["narrow"], resized, placeholder);
    return {
      component: new VStack([
        { component: wide.component, basis: 0, grow: 1, shrink: 1, minSize: 1, visible: (viewport) => viewport.width >= minWidth },
        { component: narrow.component, basis: 0, grow: 1, shrink: 1, minSize: 1, visible: (viewport) => viewport.width < minWidth },
      ]),
      panelsAt: (width) => (width >= minWidth ? wide.ids : narrow.ids),
    };
  }
  const single = buildLayout(arrangement, resolve, theme, host, [], resized, placeholder);
  return { component: single.component, panelsAt: () => single.ids };
}
