/**
 * Pie-boy entry point. Read config before importing feature and panel implementations.
 * Disabled optional features are not imported or initialized. Shared core data stays
 * active for the panels that still use it (for example TERM LOG and STAT).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readConfig } from "./config.ts";

export default async function (pi: ExtensionAPI): Promise<void> {
  // A config that is not right does not stop Pi: its problems are told as the UI starts.
  const { config, warnings, file } = await readConfig();
  const [layout, input, controller, panels, bindings, context, extensions, git, images,
    inventory, models, sessions, tools, tree, usage, vitals, registry, sizes] = await Promise.all([
    import("./layout.ts"), import("./shell/input.ts"), import("./shell/controller.ts"),
    import("./panels/index.ts"), import("./keybindings.ts"), import("./features/context.ts"),
    import("./features/extensions.ts"), import("./features/git.ts"), import("./features/image.ts"),
    import("./features/inv.ts"), import("./features/models.ts"), import("./features/sessions.ts"),
    import("./features/tools.ts"), import("./features/tree.ts"), import("./features/usage.ts"),
    import("./features/vitals.ts"), import("./panels/registry.ts"), import("./layout-sizes.ts"),
  ]);
  await panels.loadPanels(config);
  let art: import("./panels/status-art.ts").StatusArt | undefined;
  let logo: typeof import("./features/logo.ts") | undefined;
  if (config.stat.art !== "off") {
    const { createStatusArt } = await import("./panels/status-art.ts");
    if (config.stat.art === "auto") logo = await import("./features/logo.ts");
    art = createStatusArt(logo, config.stat.kitty);
  }
  const keys = bindings.createKeybindings(config.keybindings);
  const pageProblems: string[] = [];
  const tabs = layout.createTabs(config, pageProblems, sizes.keptLayouts());
  // Which actions are read where follows the tabs as the config left them.
  const keyUse = bindings.keyUse(tabs, registry.panelActions);
  const keyProblems = bindings.keyProblems(keys, keyUse);
  const shell = controller.createShell(pi, tabs, art, keys, sizes.createSizeStore());
  input.setupInput(pi, shell);
  let told = false;
  pi.on("session_start", (_event, ctx) => {
    if (told) return;
    told = true;
    // Keys Pi takes first depend on Pi's keybindings, which Pi sets up for its full screen
    // only, where pie-boy's keys are used; the config's file is named when there is one.
    const piKeys = ctx.mode === "tui" && ctx.hasUI ? input.piKeyProblems(keys, keyUse) : [];
    const problems = [...warnings, ...[...pageProblems, ...keyProblems, ...piKeys].map((problem) => (file ? file + ": " : "") + problem)];
    if (!problems.length) return;
    const message = ["pie-boy: some settings are not used as written", ...problems.map((problem) => "- " + problem)].join("\n");
    // Without a UI (print mode), notify does nothing: stderr leaves stdout to Pi.
    if (ctx.hasUI) ctx.ui.notify(message, "warning");
    else process.stderr.write(message + "\n");
  });
  const env = shell.features;
  tools.setupTools(pi, env);
  git.setupGit(pi, env);
  context.setupContext(pi, env);
  usage.setupUsage(pi, env);
  vitals.setupVitals(pi, env);
  logo?.setupLogo(pi, env);
  images.setupImages(pi, env);
  sessions.setupSessions(pi, env);
  models.setupModels(pi, env);
  extensions.setupExtensions(pi, env);
  tree.setupTree(pi, env);
  inventory.setupInventory(pi, env);
  if (config.radio.enabled) {
    const { setupRadio } = await import("./features/radio.ts");
    setupRadio(pi, env);
  } else {
    const { stopRadio } = await import("./state/radio-lifetime.ts");
    pi.on("session_start", (_event, ctx) => {
      if (ctx.mode === "tui" && ctx.hasUI) stopRadio();
    });
  }
  if (Object.keys(config.terminals).length) {
    const { setupTerminals } = await import("./features/terminals.ts");
    setupTerminals(pi, env, config.terminals);
  }
  if (config.quest.enabled) {
    const [{ setupQuests }, { createMarkdownQuestStore }] = await Promise.all([
      import("./features/quests.ts"), import("./state/quests.ts"),
    ]);
    setupQuests(pi, env, createMarkdownQuestStore());
  }
}
