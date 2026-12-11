/** CHAT's compact optional TOOL LOG, used in narrow layouts. */
import { truncateToWidth } from "@earendil-works/pi-tui";
import { toolData } from "../features/tools.ts";
import type { ToolEntry } from "../state/tools.ts";
import { framed, type SizedView } from "../screen/frame.ts";
import { ItemList } from "../screen/item-list.ts";
import { spinner } from "./common.ts";
import { type PanelEnv, registerPanel } from "./registry.ts";

registerPanel("tools", (env) => {
  /** Each call's line, made again when the call, the width or a running call's spinner changes. */
  const made = new WeakMap<ToolEntry, { key: string; line: string[] }>();
  const list = new ItemList<ToolEntry>({
    items: () => toolData(env.state).tools,
    draw: (tool, _index, width) => {
      // Spinners of running tools move only while the agent runs.
      const tick = tool.status === "running" && env.state.agentRunning ? env.every(120) : -1;
      const key = `${tool.status} ${tool.durationMs} ${width} ${tick}`;
      let entry = made.get(tool);
      if (entry?.key !== key) {
        entry = { key, line: [truncateToWidth(toolLine(env, tool), width)] };
        made.set(tool, entry);
      }
      return entry.line;
    },
    empty: () => [env.theme().fg("dim", " -- no tool calls yet --")],
    follow: "end",
    theme: env.theme,
  });
  const panel = framed(
    env.theme,
    () => {
      const data = toolData(env.state);
      return `TOOL LOG  ✓ ${data.ok} ✗ ${data.failed}`;
    },
    list,
    "sized",
    () => env.focused("tools"),
  );
  list.sized = panel.scroll as SizedView;
  return { ...panel, scroll: list };
});

function toolLine(env: PanelEnv, tool: ToolEntry): string {
  const t = env.theme();
  const mark =
    tool.status === "running"
      ? t.fg("warning", spinner(env.every(120)))
      : tool.status === "ok"
        ? t.fg("success", "✓")
        : t.fg("error", "✗");
  const indent = tool.nested ? "  ↳" : "";
  const time = tool.durationMs === undefined ? "" : t.fg("dim", ` ${(tool.durationMs / 1000).toFixed(1)}s`);
  return ` ${indent}${mark} ${t.fg("toolTitle", tool.name)} ${t.fg("muted", tool.summary)}${time}`;
}
