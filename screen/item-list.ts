/**
 * A list drawn item by item for the height it is given: a frame draws the items on
 * screen, and a scroll the items it passes, however long the list is.
 *
 * It scrolls by lines as a ScrollView does, but keeps its place as an item and a line
 * in it, so it never needs the height of the items off screen. Its scrollbar is placed
 * by items rather than lines. Put it in a "sized" frame and give it the SizedView.
 */
import { type Component, truncateToWidth, type TuiMouseEvent, type TuiMouseEventResult, visibleWidth } from "@earendil-works/pi-tui";
import type { SizedView } from "./frame.ts";
import type { ThemeRef } from "./lines.ts";

/** Line `offset` of item `index`, whose key (ItemListOptions.key) was `key`. */
interface Place {
  index: number;
  offset: number;
  key?: unknown;
}

export interface ItemListOptions<T> {
  items: () => readonly T[];
  /**
   * An item's lines, no wider than `width`. Called for the items on screen, and for
   * items off screen when a scroll or the end of the list is measured, again on every
   * frame: keep what costs to make. A call does not tell that the item is seen; `seen` does.
   */
  draw: (item: T, index: number, width: number) => readonly string[];
  /** What a list without items shows. */
  empty?: (width: number) => string[];
  /** Where the list starts; at "end" the newest item stays in view as items come, until it is scrolled up. */
  follow: "start" | "end";
  theme: ThemeRef;
  /** Before a frame is drawn, at its width. */
  begin?: (width: number) => void;
  /**
   * What tells an item apart, so that the view stays on the item at its top when
   * items before it come or go; without it, on the index.
   */
  key?: (item: T) => unknown;
  /** Each item drawn, at its first row (negative when its top is above the view). */
  placed?: (index: number, top: number, height: number) => void;
  /** After each frame: the items with a row on screen, in order. */
  seen?: (indices: readonly number[]) => void;
  /** The rows of a frame, before the scrollbar goes on them. */
  decorate?: (rows: string[]) => string[];
  /** A left click on an item. */
  click?: (index: number) => void;
  invalidate?: () => void;
}

export class ItemList<T> implements Component {
  sized?: SizedView;
  /** The top of the view, or the end while the list follows its end. */
  private anchor: Place | "end";
  private width = 0;
  /** The items drawn last, by row. */
  private shown: Array<{ index: number; top: number; height: number }> = [];

  constructor(private readonly options: ItemListOptions<T>) {
    this.anchor = options.follow === "end" ? "end" : { index: 0, offset: 0 };
  }

  get viewportHeight(): number {
    return Math.max(1, this.sized?.viewportHeight ?? 1);
  }

  render(width: number): string[] {
    const sized = this.sized;
    const height = sized && sized.viewportHeight > 0 ? sized.viewportHeight : 0;
    if (sized) sized.drawnFor = sized.viewportHeight;
    this.options.begin?.(width);
    this.shown = [];
    this.width = width;
    if (!height || width < 1) return [];
    const items = this.options.items();
    let rows: string[] = [];
    if (!items.length) rows = this.options.empty?.(width) ?? [];
    else {
      let { index, offset } = this.top(items, height);
      while (rows.length < height && index < items.length) {
        const lines = this.lines(items, index);
        this.shown.push({ index, top: rows.length - offset, height: lines.length });
        this.options.placed?.(index, rows.length - offset, lines.length);
        for (let line = offset; line < lines.length && rows.length < height; line++) rows.push(lines[line]!);
        index++;
        offset = 0;
      }
    }
    this.options.seen?.(this.shown.map((item) => item.index));
    rows = this.options.decorate ? this.options.decorate(rows) : rows;
    rows = rows.slice(0, height);
    while (rows.length < height) rows.push("");
    return this.withScrollbar(rows, items.length, width);
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type === "wheel") {
      const lines = Math.trunc(event.wheelDelta ?? 0);
      if (lines) this.scrollBy(lines);
      return { handled: true };
    }
    if (event.type !== "click" || event.button !== "left" || !this.options.click) return undefined;
    const index = this.itemAtRow(event.y);
    if (index < 0) return undefined;
    this.options.click(index);
    return { handled: true };
  }

  invalidate(): void {
    this.options.invalidate?.();
  }

  /** Scroll by `lines` (up when negative); returns the lines it could not scroll, with their sign. */
  scrollBy(lines: number): number {
    const items = this.options.items();
    const height = this.viewportHeight;
    if (!items.length || !this.width || !lines) return lines;
    let { index, offset } = this.top(items, height);
    let left = Math.abs(lines);
    if (lines > 0) {
      const end = this.endTop(items, height);
      while (left > 0 && (index < end.index || (index === end.index && offset < end.offset))) {
        const limit = index === end.index ? end.offset : this.lines(items, index).length;
        const step = Math.min(left, limit - offset);
        offset += step;
        left -= step;
        if (index < end.index && offset >= this.lines(items, index).length) {
          index++;
          offset = 0;
        }
      }
      this.anchor = this.options.follow === "end" && index === end.index && offset === end.offset ? "end" : this.place(items, index, offset);
    } else {
      while (left > 0 && (index > 0 || offset > 0)) {
        if (offset === 0) {
          index--;
          offset = this.lines(items, index).length;
          continue;
        }
        const step = Math.min(left, offset);
        offset -= step;
        left -= step;
      }
      this.anchor = this.place(items, index, offset);
    }
    return left === 0 ? 0 : Math.sign(lines) * left;
  }

  scrollToStart(): void {
    this.anchor = { index: 0, offset: 0 };
  }

  scrollToEnd(): void {
    this.anchor = "end";
  }

  /** Scroll so that an item is in view: its bottom at the bottom when it is below, its top when it is above or taller than the view. */
  reveal(index: number): void {
    const items = this.options.items();
    const height = this.viewportHeight;
    if (index < 0 || index >= items.length) return;
    const drawn = this.shown.find((item) => item.index === index);
    if (drawn && drawn.top >= 0 && drawn.top + drawn.height <= height) return;
    const first = this.shown[0];
    if (!first || index <= first.index || this.lines(items, index).length >= height) {
      this.anchor = this.place(items, index, 0);
      return;
    }
    const top = this.endTop(items, height, index);
    this.anchor = this.options.follow === "end" && index === items.length - 1 ? "end" : this.place(items, top.index, top.offset);
  }

  /** The item at the top or bottom row of the view where it is now (after a scroll, before it is drawn), or -1. */
  itemAt(edge: "top" | "bottom"): number {
    const items = this.options.items();
    const height = this.viewportHeight;
    if (!items.length || !this.width) return -1;
    const { index, offset } = this.top(items, height);
    if (edge === "top") return index;
    let room = -offset;
    for (let at = index; at < items.length; at++) {
      room += this.lines(items, at).length;
      if (room >= height) return at;
    }
    return items.length - 1;
  }

  /** The item drawn at a row of the view, or -1. */
  itemAtRow(row: number): number {
    return this.shown.find((item) => row >= item.top && row < item.top + item.height)?.index ?? -1;
  }

  private lines(items: readonly T[], index: number): readonly string[] {
    return this.options.draw(items[index]!, index, this.width);
  }

  /** The place at the top of the view: the anchor, or the end when there is not a view of lines from it to the end. */
  private top(items: readonly T[], height: number): Place {
    let anchor = this.anchor;
    if (anchor !== "end") anchor = this.refind(items, anchor);
    if (anchor !== "end" && anchor.index < items.length) {
      // An item that got shorter (collapsed) keeps the place of its last line.
      const lines = this.lines(items, anchor.index).length;
      if (anchor.offset >= lines) anchor = this.anchor = { ...anchor, offset: Math.max(0, lines - 1) };
      let room = -anchor.offset;
      for (let index = anchor.index; index < items.length && room < height; index++) room += this.lines(items, index).length;
      if (room >= height) return anchor;
    }
    const end = this.endTop(items, height);
    // At the end a list that follows it keeps following, as a ScrollView does.
    this.anchor = this.options.follow === "end" ? "end" : this.place(items, end.index, end.offset);
    return end;
  }

  /**
   * The anchor at its item's index now, when items before it came or went. When its item
   * is gone, the place stays and takes the item now there, so that it is searched for once.
   */
  private refind(items: readonly T[], anchor: Place): Place {
    const key = this.options.key;
    if (!key || anchor.key === undefined) return anchor;
    if (anchor.index < items.length && key(items[anchor.index]!) === anchor.key) return anchor;
    const at = items.findIndex((item) => key(item) === anchor.key);
    if (at >= 0) return (this.anchor = { ...anchor, index: at });
    const index = Math.min(anchor.index, items.length - 1);
    return (this.anchor = index < 0 ? { index: 0, offset: 0 } : { index, offset: 0, key: key(items[index]!) });
  }

  /** A place with the key of its item. */
  private place(items: readonly T[], index: number, offset: number): Place {
    const key = this.options.key;
    return { index, offset, key: key && index < items.length ? key(items[index]!) : undefined };
  }

  /** The top of a view whose last row is the last line of item `last` (the list's last by default). */
  private endTop(items: readonly T[], height: number, last = items.length - 1): Place {
    let room = 0;
    for (let index = last; index >= 0; index--) {
      room += this.lines(items, index).length;
      if (room >= height) return { index, offset: room - height };
    }
    return { index: 0, offset: 0 };
  }

  /** A scrollbar on the last column while not every item is in view, placed by items. */
  private withScrollbar(rows: string[], count: number, width: number): string[] {
    const shown = this.shown;
    const height = rows.length;
    if (!shown.length || width < 2) return rows;
    const first = shown[0]!;
    const last = shown[shown.length - 1]!;
    const all = first.index === 0 && first.top >= 0 && last.index === count - 1 && last.top + last.height <= height;
    if (all) return rows;
    const t = this.options.theme();
    const thumb = Math.max(1, Math.min(height, Math.round((height * shown.length) / count)));
    const scrolled = count - shown.length > 0 ? first.index / (count - shown.length) : 0;
    const thumbTop = Math.round(Math.min(1, scrolled) * (height - thumb));
    return rows.map((row, at) => {
      const text = truncateToWidth(row, width - 1, "");
      const bar = at >= thumbTop && at < thumbTop + thumb ? t.fg("scrollbarThumb", "┃") : t.fg("scrollbarTrack", "│");
      return text + " ".repeat(Math.max(0, width - 1 - visibleWidth(text))) + bar;
    });
  }
}
