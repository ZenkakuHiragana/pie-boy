import { after, test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.PI_SCRATCHPAD) {
  const scratch = mkdtempSync(join(tmpdir(), 'pie-boy-tests-'));
  process.env.PI_SCRATCHPAD = scratch;
  after(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }));
}

// Share Pi and its TypeScript loader. Import only the suites selected by --test-name-pattern.
function suite(file) {
  return async () => {
    const { default: run } = await import(file);
    await run();
  };
}

test('context: Only the latest model input belongs to the current observation', () => import('./context.mjs'));
test('regressions: A discarded input cannot reappear when deferred work finishes', () => import('./regressions.mjs'));
test('behavior: Count the recorded branch separately from the input sent to the model', suite('./behavior.mjs'));
test('contribution-contract: Round each message separately and count every message projected from a record', suite('./contribution-contract.mjs'));
test('retention: Keep the latest changed text, not metadata or a previous session', suite('./retention.mjs'));
test('ctok: Match ctok counts for the bundled vocabularies', suite('./ctok.mjs'));
test('tokenizers: Choose the counter for the model preparing the input', suite('./tokenizers.mjs'));
test('tokenizer-runtime: Keep the tokenizer cache private and fall back on counting errors', suite('./tokenizer-runtime.mjs'));
test('tokenizer-panels: Show the sum of the measured parts against the context window', suite('./tokenizer-panels.mjs'));

test('panels: Panel rows fit the available width', suite('./panels.mjs'));
test('tool-definition: INV and EFFECTS show tool arguments and changes under the right fields', suite('./tool-definition.mjs'));
test('inventory: Show the current loadout even after the last call', suite('./inventory.mjs'));
test('effects: Show what changed in one call, even when the token delta is zero', suite('./effects.mjs'));
test('effects: Pause during a large edit within one message and resume without losing changes', suite('./effects-turns.mjs'));
test('effects: Replaying the changed lines reconstructs the new text', async () => {
  const { replayChanges } = await import('./effects-properties.mjs');
  await replayChanges();
});
test('effects: Count every unchanged message between a removal and an addition', async () => {
  const { countUnchanged } = await import('./effects-properties.mjs');
  await countUnchanged();
});
test('model-input: Changing active tools after a reply does not rewrite the observed input', suite('./model-input.mjs'));
test('context-layout: Keep context headings and the gauge aligned as the layout changes', suite('./context-layout.mjs'));
test('context-counting: Count long branches in slices and discard stale work on a session change', suite('./context-counting.mjs'));

test('skills: List skills and show their loaded state', suite('./skills.mjs'));
test('skill-preview: Preview the skill body without repeating its description', suite('./skill-preview.mjs'));
test('foreground: Leave the foreground alone when the theme uses the terminal default', suite('./foreground.mjs'));

test('radio-stations: Preserve station identity and concurrent edits when changing the list', suite('./radio-stations.mjs'));
test('radio-panels: Removing a station takes two presses without selecting another station', suite('./radio-panels.mjs'));
test('radio-retry: Decode stereo audio and reset retry delays after recovery', suite('./radio-retry.mjs'));
test('radio-queue: Avoid consecutive repeats across playlist passes and skip played songs on radio', suite('./radio-queue.mjs'));
test('radio-search: An older search cannot overwrite a newer one', suite('./radio-search.mjs'));
test('radio-pages: Reuse pages already fetched for a search', suite('./radio-pages.mjs'));

test('quota-bin: Resolve the quota command from the installed package', suite('./quota-bin.mjs'));
test('usage: Read usage and allowances from quota reports', suite('./usage.mjs'));
test('history: Show one history column per response on the branch', suite('./history.mjs'));
test('image-links: Reserve image rows without registering a Kitty image before it is drawn', suite('./image-links.mjs'));
test('extensions: Do not report a count when reading the extensions list fails', suite('./extensions.mjs'));
test('git-refresh: Refresh git line counts while visible and after edits', suite('./git-refresh.mjs'));
test('sessions-list: Read session titles as their rows come into view', suite('./sessions-list.mjs'));
test('sessions: List sessions for the current folder with the active one first', suite('./sessions.mjs'));
test('models: Start with scoped models when the session has a scope', suite('./models.mjs'));
test('list-defaults: Select an item when a list first opens', suite('./list-defaults.mjs'));
test('exec-log-timer: Count elapsed time from the start of the call, not the first render', suite('./exec-log-timer.mjs'));
test('tool-counts: Count every tool call on the branch', suite('./tool-counts.mjs'));
test('item-list: Scroll variable-height items by line', suite('./item-list.mjs'));
test('thinking: Keep the whole thought while rewrapping only the changed text', suite('./thinking.mjs'));
test('logo-assets: Read logo assets from the agent directory', suite('./logo-assets.mjs'));

test('config: Validate settings and apply defaults', suite('./config.mjs'));
test('status-art: Keep status information visible with artwork disabled', suite('./status-art.mjs'));

test('quests: Read and complete quests and subgoals in Markdown', suite('./quests.mjs'));
test('quest-ui: Align the quest list and detail with the inventory layout', suite('./quest-ui.mjs'));
test('quest-context: Include the quest provider instructions in context', suite('./quest-context.mjs'));
test('quest-store: Preserve the original task file when a write fails', suite('./quest-store.mjs'));
test('panel-keys: Show and accept the configured panel shortcuts', suite('./panel-keys.mjs'));
test('tree-navigation: Jump to and label the chosen branch only when idle', suite('./tree-navigation.mjs'));
test('detail: Keep LOADOUT, CONTEXT and LAST INPUT distinct', suite('./detail.mjs'));
test('config-startup: Apply startup settings in a fresh Pi process', suite('./config-startup.mjs'));

test('input: Respect Pi shortcuts without editing the draft from a panel', suite('./input.mjs'));
test('tab-area: Route mouse input in the fullscreen tab area', suite('./tab-area.mjs'));
test('shell-pages: Choose the visible page when navigating tabs', suite('./shell-pages.mjs'));
test('shell-parts: Keep shell panels and chat images in sync on redraw', suite('./shell-parts.mjs'));
test('terminal: Deliver keys, pasted text and mouse input to the terminal program', suite('./terminal.mjs'));

test('layout-sizes: Keep panel shares when moving layout boundaries', suite('./layout-sizes.mjs'));
test('native-copy: Copy native package files into a versioned directory on Windows', suite('./native-copy.mjs'));
test('pi-internals: Check the Pi internals used by the shell', suite('./pi-internals.mjs'));
test('pi-chat: The tabs hide tool result images in the transcript built by Pi', suite('./pi-chat.mjs'));
test('config-schema: Keep the editor schema in sync with accepted settings', suite('./config-schema.mjs'));
