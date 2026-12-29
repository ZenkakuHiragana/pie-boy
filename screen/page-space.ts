import type { Component } from "@earendil-works/pi-tui";
import { LAYOUT_NODE, type LayoutComponent } from "../pi-internals.ts";
import type { ScreenHost } from "./layout.ts";

/**
 * Pi measures the auto-sized dock before laying out the page. Observe that
 * render rather than drawing the editor twice or using the previous frame.
 * Keep the dock's own layout node so its children still receive mouse events.
 */
export function pageSpace(screen: ScreenHost) {
  let dockRows = 1;
  const body: ScreenHost = {
    size: () => {
      const { width, height } = screen.size();
      return { width, height: Math.max(1, height - dockRows - 2) }; // two tab bars
    },
    preview: (guide, cancel) => screen.preview(guide, cancel),
  };
  function measureDock(dock: LayoutComponent): Component {
    const adapter: LayoutComponent = {
      render(width) {
        const lines = dock.render(width);
        dockRows = Math.max(1, lines.length);
        return lines;
      },
      invalidate: () => dock.invalidate(),
      [LAYOUT_NODE]: () => dock[LAYOUT_NODE]?.(),
    };
    return adapter;
  }
  return { body, measureDock };
}
