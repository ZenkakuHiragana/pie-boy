/**
 * Core panels plus the optional panels selected by the startup configuration.
 */
import "./common.ts";
import "./tools.ts";
import "./status.ts";
import "./history.ts";
import "./inv.ts";
import "./effects.ts";
import "./sessions.ts";
import "./models.ts";
import "./extensions.ts";
import "./tree.ts";
import "./thinking.ts";
import "./tool-list.ts";
import type { PieBoyConfig } from "../config.ts";

export async function loadPanels(config: PieBoyConfig): Promise<void> {
  // One after another, as index.ts imports: a module loading meanwhile is not shared half done.
  if (config.features.radio) await import("./radio.ts");
  if (config.features.quest) await import("./quests.ts");
  if (Object.keys(config.terminals).length) (await import("./terminal.ts")).registerTerminalPanels(config.terminals);
}
