/**
 * Hiding a tool call does not hide the images of its result: Pi's
 * ToolExecutionComponent draws them itself, and a renderer cannot turn them off.
 * The component's public setShowImages(false) can, but Pi hands extensions no
 * block, so they are looked up through Pi internals (piChat in pi-internals.ts).
 * When those do not match, the images stay. A zero-row
 * component at the top of each page stops them before the page is drawn; this
 * also depends on pi-tui drawing a vertical stack from the top (`toolImageGuard`).
 */
import type { Component } from "@earendil-works/pi-tui";
import { ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import { piChat } from "../pi-internals.ts";

/**
 * A zero-row component at the top of every page, so it is drawn on every frame
 * before the page's panels: pi-tui lays a vertical stack out from the top, and only
 * measures the entries whose size is "auto" first (the dock, which holds no chat).
 * Drawn on every frame, whether the page shows the transcript or not, it reads Pi's
 * Show images setting (`showImagesSetting`) on each frame.
 *
 * While the tabs are shown, each frame turns off the result images of the tool
 * blocks added to the transcript since the last frame. Pi appends blocks to the end
 * of the chat, so the pass walks back from the end and stops at the first block
 * already checked; after Pi rebuilds the chat (/tree, or the first pass of an
 * instance) it walks the whole chat once.
 */
export function toolImageGuard(
  shown: () => boolean,
  transcript: () => Component | undefined,
  showImagesSetting: () => boolean,
): Component {
  /** Chat blocks already checked for tool result images. */
  let imagesChecked = new WeakSet<Component>();
  let lastSetting: boolean | undefined;
  const hideToolImages = () => {
    const view = transcript();
    if (!shown() || !view) return;
    const chat = piChat(view);
    if (!chat) return;
    const setting = showImagesSetting();
    if (setting !== lastSetting) {
      lastSetting = setting;
      imagesChecked = new WeakSet();
    }
    for (let i = chat.length - 1; i >= 0; i--) {
      const block = chat[i];
      if (imagesChecked.has(block)) break;
      imagesChecked.add(block);
      if (block instanceof ToolExecutionComponent) block.setShowImages(false);
    }
  };
  return {
    render: () => {
      hideToolImages();
      return [];
    },
    invalidate: () => {},
  };
}
