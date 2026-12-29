/**
 * The Pi internals pie-boy depends on without a public API, in one place, each with
 * what stops working when it does not match:
 *
 * - The private `layoutRoot` field of the fullscreen TUI (piRoot): the root Pi shows,
 *   which the tabs swap (shell/mount.ts). ViewportTUI offers setLayoutRoot but no
 *   getter; extensions that rearrange the fullscreen screen (pi-split-view,
 *   pi-magi-theme) read the same field, and a public getter was asked for in
 *   earendil-works/pi#9238 (closed unanswered). The tabs.
 * - pi-tui's layout protocol: the LAYOUT_NODE symbol (not exported from the package
 *   entry, which is all the extension loader aliases) and the node types under
 *   dist/. The tab area (screen/tab-area.ts) wraps the page's nodes. The tabs.
 * - A stack's layout node hands out the stack's own entries, and Pi reads their
 *   basis, grow and minSize on every layout (followEntry): the sizes of the parts of
 *   a page and the dragged boundaries (screen/layout.ts).
 * - The private `child` field of a ScrollView, and the transcript's document, whose
 *   last child holds the chat blocks (piChat): hiding the images of tool results
 *   (shell/tool-images.ts).
 * - The private `rendererState` of a ToolExecutionComponent (setStartedAt): the
 *   running time of a call in EXEC LOG (panels/tools.ts).
 *
 * Each of them does nothing, or gives undefined, when the shape does not match, rather
 * than throw while Pi draws. internalProblems tries them on components of its own as
 * the session starts, so that what does not work is told once. The shape of Pi's
 * fullscreen root is checked where the tabs attach (shell/mount.ts).
 *
 * Copies of Pi's code and values, and behaviour relied on, that no check can see go
 * stale; to look over when Pi changes:
 * - The overlap between pages when scrolling (panels/registry.ts).
 * - System prompt section boundaries and skill blocks (features/inv.ts).
 * - Session shutdown before the replacement session starts on reload (shell/mount.ts).
 * - CustomEditor's shortcuts, in shell/editor.ts (piShortcut).
 * - The two columns pi-tui's Image leaves of its width (imageMargin): the size an image
 *   is shrunk to, and the rows kept for it meanwhile (features/image.ts).
 * - pi-tui's renderImage registering nothing for Kitty without an image ID, which
 *   features/image.ts relies on to count an image's rows. Whether the terminal shows
 *   images is not known yet as the session starts, so it cannot be tried then.
 */
import { type Component, isViewportTUI, ScrollView, type TUI, type ViewportTUI, VStack } from "@earendil-works/pi-tui";
import { ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import type { LayoutNode } from "@earendil-works/pi-tui/dist/layout-node.js";

export type { LayoutNode, ScrollLayoutState } from "@earendil-works/pi-tui/dist/layout-node.js";
export type { TuiMouseDispatchResult } from "@earendil-works/pi-tui/dist/tui.js";

export const LAYOUT_NODE = Symbol.for("@earendil-works/pi-tui/layout-node");
/** A component Pi lays out by its node (a stack or a scroll view) rather than by drawing it. */
export type LayoutComponent = Component & { [LAYOUT_NODE]?(): LayoutNode | undefined };

/**
 * The components Pi draws under `component`, through the stacks and scroll views it
 * lays out: `component` itself when it is neither. A node of a shape not known gives none.
 */
export function layoutLeaves(component: Component): Component[] {
  const node = (component as LayoutComponent)[LAYOUT_NODE]?.();
  if (!node) return [component];
  if (node.type === "scroll") return layoutLeaves(node.component);
  return Array.isArray(node.entries) ? node.entries.flatMap((entry) => layoutLeaves(entry.component)) : [];
}

/** Columns of its width that pi-tui's Image leaves empty (components/image.js: width - 2). */
export const imageMargin = 2;

/** The root the fullscreen TUI shows now. */
export function piRoot(tui: ViewportTUI): Component | undefined {
  return (tui as unknown as { layoutRoot?: Component }).layoutRoot;
}

/**
 * The chat blocks of the transcript: the last child of the document in the
 * transcript ScrollView (interactive-mode.js puts the header, the loaded resources
 * and the chat there, in that order). Undefined when the shape does not match.
 */
export function piChat(transcript: Component): readonly Component[] | undefined {
  const document = (transcript as unknown as { child?: { children?: unknown } }).child;
  const parts = document?.children;
  if (!Array.isArray(parts)) return undefined;
  const chat = (parts.at(-1) as { children?: unknown } | undefined)?.children;
  return Array.isArray(chat) ? (chat as Component[]) : undefined;
}

/**
 * Make a stack's entry read its basis, grow and minSize from the getters, on every
 * layout. `entry` is one of the stack's own entries (its protected `entries`).
 */
export function followEntry(entry: object, read: { basis: () => number; grow: () => number; minSize: () => number }): void {
  const live = (get: () => number) => ({ get, enumerable: true, configurable: true });
  Object.defineProperties(entry, { basis: live(read.basis), grow: live(read.grow), minSize: live(read.minSize) });
}

/**
 * Give a call's renderers the time it started, so that a component made after the
 * start counts from it rather than from its first render (Pi's startToolTimer).
 */
export function setStartedAt(component: ToolExecutionComponent, startedAt: number): void {
  const state = (component as unknown as { rendererState?: unknown }).rendererState;
  if (typeof state === "object" && state !== null) (state as { startedAt?: number }).startedAt = startedAt;
}

/** A VStack whose own entries can be compared with those of its layout node. */
class ProbeStack extends VStack {
  ownEntries(): readonly object[] {
    return this.entries;
  }
}

/**
 * What does not work with this Pi, each told as the part of pie-boy it stops, and
 * whether the tabs can be shown at all. Tried on components made here, with `tui`
 * for the one a tool block needs.
 */
export function internalProblems(tui: TUI): { problems: string[]; tabs: boolean } {
  const problems: string[] = [];
  let tabs = true;
  const check = (what: string, works: () => boolean, stopsTabs = false) => {
    let ok: boolean;
    try {
      ok = works();
    } catch {
      ok = false;
    }
    if (ok) return;
    problems.push(what);
    if (stopsTabs) tabs = false;
  };
  // `in`, not an own property: Pi hands extensions a Proxy that follows its current
  // renderer (createInteractiveTuiReference), which answers get, set, has and
  // getPrototypeOf, not what asks for own properties.
  check("the tabs (the fullscreen TUI has no layoutRoot)", () => !isViewportTUI(tui) || "layoutRoot" in tui, true);
  check("the tabs (pi-tui's layout node is not where it was)", () => {
    const node = (new VStack([]) as LayoutComponent)[LAYOUT_NODE]?.();
    return node?.type === "vstack" && Array.isArray(node.entries);
  }, true);
  check("the sizes of the parts of a page", () => {
    const stack = new ProbeStack([{ component: new VStack([]) }]);
    const node = (stack as LayoutComponent)[LAYOUT_NODE]?.();
    return node?.type === "vstack" && node.entries[0] === stack.ownEntries()[0];
  });
  check("hiding the images of tool results", () => {
    const content = new VStack([]);
    return (new ScrollView(content) as unknown as { child?: unknown }).child === content;
  });
  check("the running time of a call in EXEC LOG", () => {
    const block = new ToolExecutionComponent("pie-boy", "pie-boy", {}, { showImages: false }, undefined, tui, process.cwd());
    const state = (block as unknown as { rendererState?: unknown }).rendererState;
    return typeof state === "object" && state !== null;
  });
  return { problems, tabs };
}
