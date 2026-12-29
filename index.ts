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
  // One after another: Pi's loader (jiti) hands a module still being loaded to a second
  // import of it made meanwhile, before its exports are set, and two modules imported at
  // the same time can share one (features/git.ts with panels/status.ts).
  const layout = await import("./layout.ts");
  const input = await import("./shell/input.ts");
  const controller = await import("./shell/controller.ts");
  const panels = await import("./panels/index.ts");
  const bindings = await import("./keybindings.ts");
  const context = await import("./features/context.ts");
  const extensions = await import("./features/extensions.ts");
  const git = await import("./features/git.ts");
  const images = await import("./features/image.ts");
  const inventory = await import("./features/inv.ts");
  const models = await import("./features/models.ts");
  const sessions = await import("./features/sessions.ts");
  const tools = await import("./features/tools.ts");
  const tree = await import("./features/tree.ts");
  const usage = await import("./features/usage.ts");
  const vitals = await import("./features/vitals.ts");
  const registry = await import("./panels/registry.ts");
  const sizes = await import("./layout-sizes.ts");
  await panels.loadPanels(config);
  // VITALS' art: the custom image (logo.* in the assets folder) before Pi's logo, as a
  // Kitty image where the terminal shows one with "auto", always in characters with
  // "pixel-art". "off" loads no image; VITALS still shows the state.
  let art: import("./panels/status-art.ts").StatusArt | undefined;
  let logo: typeof import("./features/logo.ts") | undefined;
  if (config.vitals.art !== "off") {
    const { createStatusArt } = await import("./panels/status-art.ts");
    logo = await import("./features/logo.ts");
    art = createStatusArt(logo, config.vitals.art === "auto");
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
  if (config.features.radio) {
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
  if (config.features.quest) {
    const [{ setupQuests }, { createMarkdownQuestStore }] = await Promise.all([
      import("./features/quests.ts"), import("./state/quests.ts"),
    ]);
    setupQuests(pi, env, createMarkdownQuestStore());
  }
}
