/**
 * A panel's frame: its title rule above its body, and how the body scrolls.
 */
import {
  type Component,
  ScrollView,
  type ScrollViewOptions,
  type TUI,
  VStack,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { setTopTitle, TitleLine } from "./layout.ts";
import type { ThemeRef } from "./lines.ts";

/** What a title rule shows instead of the title in its own colours, and what clicks on it do. */
export interface Heading {
  /** The heading, coloured, at most `width` cells wide. */
  render(width: number): string;
  /** A left click at cell `x` of the heading as last drawn; returns whether it changed anything. */
  click?(x: number): boolean;
}

export interface Framed {
  component: Component;
  scroll?: ScrollView;
  /** The title the rule shows: the panel's name, then two spaces before what it shows now. */
  title?: () => string;
}

/**
 * A panel: one title rule above its body. Scrollable bodies get a ScrollView.
 * A sized body reads its height from the returned SizedView. A body taller than
 * that height scrolls, with the scrollbar shown while it moves.
 * The focused panel's rule is drawn in the accent colour.
 * A `footer` stays on the panel's last rows, under the body and outside its scrolling,
 * as tall as the lines it draws. A `heading` is drawn in the rule instead of `title`,
 * which still names the panel elsewhere (the editor border).
 */
export function framed(
  theme: ThemeRef,
  title: () => string,
  body: Component,
  scroll: "none" | "top" | "end" | { sized: () => TUI | undefined },
  focused: () => boolean,
  footer?: Component,
  heading?: Heading,
): Framed {
  /** Where the heading starts on the rule, as last drawn. */
  let headingAt = 0;
  const titleLine = new TitleLine((width) => {
    const t = theme();
    const on = focused();
    const mark = on ? " ◆ " : " ";
    headingAt = 2 + visibleWidth(mark);
    const label = heading
      ? t.fg("accent", t.bold(mark)) + heading.render(Math.max(0, width - headingAt - 1)) + " "
      : t.fg("accent", t.bold(`${mark}${title()} `));
    const rest = Math.max(0, width - 2 - visibleWidth(label));
    const rule = on ? "borderAccent" : "borderMuted";
    return [t.fg(rule, on ? "━━" : "──") + label + t.fg(rule, (on ? "━" : "─").repeat(rest))];
  });
  if (heading?.click) titleLine.onClick = (x) => x >= headingAt && heading.click!(x - headingAt);
  const options: ScrollViewOptions = {
    primary: false,
    follow: scroll === "end" ? "end" : "none",
    overscroll: "contain",
    scrollbar: "auto",
    scrollbarTrackStyle: (text) => theme().fg("scrollbarTrack", text),
    scrollbarThumbStyle: (text) => theme().fg("scrollbarThumb", text),
  };
  const scrollView =
    scroll === "none"
      ? undefined
      : typeof scroll === "object"
        ? new SizedView(body, options, scroll.sized)
        : new ScrollView(body, options);
  const component = new VStack([
    { component: titleLine, basis: 1, grow: 0, shrink: 0, minSize: 1 },
    { component: scrollView ?? body, basis: 0, grow: 1, shrink: 1, minSize: 0 },
    ...(footer ? [{ component: footer, basis: "auto" as const, grow: 0, shrink: 0 }] : []),
  ]);
  setTopTitle(component, titleLine);
  return { component, scroll: scrollView, title };
}

/**
 * A ScrollView whose content is drawn for its height. Pi's stacks hand spare rows
 * to earlier entries first, so two equal halves around a box do not come out
 * equal; a ScrollView is Pi's way to learn the height. The content is drawn
 * before the layout tells the height, so a change of height draws once more.
 */
export class SizedView extends ScrollView {
  constructor(body: Component, options: ScrollViewOptions, private readonly tui: () => TUI | undefined) {
    super(body, options);
  }

  override updateLayout(contentHeight: number, viewportHeight: number, requestRender: () => void): void {
    const previous = this.viewportHeight;
    super.updateLayout(contentHeight, viewportHeight, requestRender);
    if (this.viewportHeight === previous) return;
    // Pi’s layout callback reuses the old lines. A new height needs new content.
    const ui = this.tui?.();
    if (ui) ui.requestRender();
    else requestRender();
  }
}
