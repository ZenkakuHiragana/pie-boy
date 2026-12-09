import type { OverlayHandle, TUI, Component } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Guide, ScreenHost } from "../screen/layout.ts";

export interface ShellScreenHost extends ScreenHost {
  /** Cancel the drag of a boundary going on, if any. */
  cancelDrag(): void;
}

/**
 * The layout's view of the screen: the terminal size that the shares in layout.ts
 * are taken of, and a guide line drawn as a non-capturing overlay while a
 * boundary is dragged, so the panels are not laid out again on every step.
 */
export function createScreenHost(tui: () => TUI | undefined, theme: () => Theme): ShellScreenHost {
  /** Pi's overlay showing where a dragged boundary would go. */
  let guideOverlay: OverlayHandle | undefined;
  let cancelDividerDrag: (() => void) | undefined;
  return {
    size: () => ({ width: tui()?.terminal.columns ?? 0, height: tui()?.terminal.rows ?? 0 }),
    preview: (guide: Guide | undefined, cancel?: () => void) => {
      if (cancel || !guide) cancelDividerDrag = cancel;
      guideOverlay?.hide();
      guideOverlay = undefined;
      const ui = tui();
      if (!guide || !ui) return;
      const line = guide.axis === "row" ? "\u2503" : "\u2501".repeat(guide.length);
      const rows = guide.axis === "row" ? guide.length : 1;
      const component: Component = {
        render: () => Array.from({ length: rows }, () => theme().fg("borderAccent", line)),
        invalidate: () => {},
      };
      guideOverlay = ui.showOverlay(component, {
        row: guide.y,
        col: guide.x,
        width: guide.axis === "row" ? 1 : guide.length,
        maxHeight: rows,
        nonCapturing: true,
      });
    },
    cancelDrag: () => cancelDividerDrag?.(),
  };
}
