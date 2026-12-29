// On each supported Node line, let Pi import pie-boy and run its extension factory.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('Pi loads pie-boy with default settings and registers the TREE command', async () => {
  const dir = mkdtempSync(join(process.env.PI_SCRATCHPAD ?? tmpdir(), 'pie-boy-load-'));
  const original = process.env.PI_CODING_AGENT_DIR;
  try {
    process.env.PI_CODING_AGENT_DIR = dir;
    const { DefaultResourceLoader, SettingsManager } = await import('@earendil-works/pi-coding-agent');
    const entry = fileURLToPath(new URL('../index.ts', import.meta.url));
    const loader = new DefaultResourceLoader({
      cwd: dir, agentDir: dir, settingsManager: SettingsManager.inMemory(),
      noExtensions: true, additionalExtensionPaths: [entry],
      noSkills: true, noPromptTemplates: true, noThemes: true,
      agentsFilesOverride: () => ({ agentsFiles: [] }),
    });
    await loader.reload();
    const { errors, extensions } = loader.getExtensions();
    assert.deepEqual(errors, []);
    assert.ok(extensions.some(extension => extension.commands.has('pie-boy-tree')),
      `No pie-boy-tree command registered on Node ${process.version}`);
  } finally {
    if (original === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = original;
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
