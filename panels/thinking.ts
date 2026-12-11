/** CHAT's optional THINKING panel. */
import { wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { toolData } from "../features/tools.ts";
import { framed, type SizedView } from "../screen/frame.ts";
import { ItemList } from "../screen/item-list.ts";
import { spinner } from "./common.ts";
import { registerPanel } from "./registry.ts";

registerPanel("thinking", (env) => {
  /**
   * Each line of the text wrapped, by its place: a frame wraps again only the lines
   * on screen that changed, which while thinking streams in is the last one.
   */
  let wrapped: Array<{ text: string; width: number; lines: string[] } | undefined> = [];
  let source: readonly string[] = [];
  const list = new ItemList<string>({
    items: () => {
      const lines = toolData(env.state).thinking;
      if (lines !== source) {
        source = lines;
        wrapped = [];
      }
      return lines;
    },
    draw: (text, index, width) => {
      const inner = Math.max(1, width - 2);
      const done = wrapped[index];
      if (done && done.text === text && done.width === inner) return done.lines;
      const t = env.theme();
      const lines = wrapTextWithAnsi(text, inner).map((line) => ` ${t.fg("thinkingText", line)}`);
      wrapped[index] = { text, width: inner, lines: lines.length ? lines : [""] };
      return wrapped[index]!.lines;
    },
    empty: () => [env.theme().fg("dim", " -- no thinking yet --")],
    follow: "end",
    theme: env.theme,
    invalidate: () => {
      wrapped = [];
    },
  });
  const panel = framed(
    env.theme,
    () => (env.state.agentRunning ? `THINKING ${spinner(env.every(120))}` : "THINKING"),
    list,
    "sized",
    () => env.focused("thinking"),
  );
  list.sized = panel.scroll as SizedView;
  return { ...panel, scroll: list };
});
