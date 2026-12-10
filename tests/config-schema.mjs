// config.schema.json, for editors, against what pie-boy accepts when it loads: the
// same settings, keybinding actions, panel ids, and the same verdict on names, keys
// and sizes. No JSON Schema validator is used; the schema's patterns are compared
// with pie-boy's checks on the same values.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { load, root } from './support.mjs';

export default async function () {
  const schema = JSON.parse(readFileSync(join(root, 'config.schema.json'), 'utf8'));
  const { DEFAULT_CONFIG, parseConfig } = await load('config.ts');
  const { PIE_BOY_BINDINGS } = await load('keybindings.ts');
  // The built-in panels, every optional one loaded, in a process of their own (other tests register panels of theirs).
  const listing = spawnSync(process.execPath, ['--input-type=module', '-e', `
    const { load } = await import(${JSON.stringify(pathToFileURL(join(root, 'tests/support.mjs')).href)});
    const { parseConfig } = await load('config.ts');
    await (await load('panels/index.ts')).loadPanels(parseConfig({ quest: { enabled: true } }).config);
    console.log(JSON.stringify([...(await load('panels/registry.ts')).PANELS.keys()]));
  `], { encoding: 'utf8', timeout: 60000 });
  assert.equal(listing.status, 0, listing.stderr);
  const builtIn = JSON.parse(listing.stdout.trim().split('\n').at(-1));
  // pie-boy uses a setting as written when it tells no problem with it.
  const accepts = (config) => parseConfig(config).problems.length === 0;
  const matches = (pattern, value) => new RegExp(pattern, 'u').test(value);

  assert.deepEqual(Object.keys(schema.properties).sort(), ['$schema', ...Object.keys(DEFAULT_CONFIG)].sort());
  for (const [name, part] of Object.entries(schema.properties)) {
    if (part.type !== 'object' || !part.properties) continue;
    assert.deepEqual(Object.keys(part.properties).sort(), Object.keys(DEFAULT_CONFIG[name]).sort(), name);
  }
  assert.deepEqual(schema.properties.keybindings.propertyNames.enum, Object.keys(PIE_BOY_BINDINGS));
  assert.deepEqual(schema.$defs.panel.anyOf[0].enum.slice().sort(), ['transcript', ...builtIn].sort());
  assert.deepEqual(Object.keys(schema.properties.pages.items.properties).sort(), ['focus', 'label', 'layout', 'tab']);
  const { createTabs } = await load('layout.ts');
  assert.deepEqual(schema.properties.pages.items.properties.tab.enum, createTabs(DEFAULT_CONFIG).map((tab) => tab.label));
  // Each enumerated value, and a value next to them, gets the same verdict from pie-boy.
  const enums = [
    [schema.properties.pages.items.properties.focus.enum, (focus) => ({ pages: [{ tab: 'DATA', label: 'GIT', focus }] })],
    [schema.properties.terminals.additionalProperties.properties.theme.enum, (theme) => ({ terminals: { x: { command: 'x', theme } } })],
    [schema.properties.stat.properties.art.enum, (art) => ({ stat: { art } })],
  ];
  for (const [values, config] of enums) {
    for (const value of values) assert.ok(accepts(config(value)), value);
    for (const value of ['other', 'Panels', '']) assert.ok(!accepts(config(value)), value);
  }
  assert.deepEqual(Object.keys(schema.properties.terminals.additionalProperties.properties).sort(), ['args', 'command', 'theme']);

  // Each row and column has exactly one part without a size, as screen/layout-rules.ts checks.
  for (const kind of ['row', 'column']) {
    const parts = schema.$defs.node.anyOf.find((option) => option.properties?.[kind]).properties[kind];
    assert.equal(parts.minContains, 1);
    assert.equal(parts.maxContains, 1);
    assert.deepEqual(parts.contains, { anyOf: [{ type: 'string' }, { type: 'object', not: { required: ['size'] } }] });
  }
  for (const [layout, ok] of [[{ row: ['git', { panel: 'gitlog', size: '30%' }] }, true], [{ row: ['git', 'gitlog'] }, false], [{ column: [{ panel: 'git', size: '50%' }, { panel: 'gitlog', size: '50%' }] }, false]]) {
    assert.equal(accepts({ pages: [{ tab: 'DATA', label: 'X', layout }] }), ok, JSON.stringify(layout));
  }
  const namePattern = schema.properties.terminals.propertyNames.pattern;
  for (const name of ['lazygit', 'a-b_c', 'A1', '0x', '-x', '_x', 'é', 'a.b', 'a b', 'ターミナル', '']) {
    assert.equal(matches(namePattern, name), accepts({ terminals: { [name]: { command: 'x' } } }), 'terminal name ' + JSON.stringify(name));
    if (name) assert.equal(matches(schema.$defs.panel.anyOf[1].pattern, 'term:' + name), matches(namePattern, name), 'panel id of ' + name);
  }
  const sizePattern = schema.$defs.node.anyOf[1].properties.size.pattern;
  for (const size of ['30%', '0.5%', '99.9%', '05%', '1%', '0%', '100%', '150%', '30', 'abc', '-5%', '.5%', '50.%']) {
    const config = { pages: [{ tab: 'DATA', label: 'X', layout: { row: ['git', { panel: 'gitlog', size }] } }] };
    assert.equal(matches(sizePattern, size), accepts(config), 'size ' + size);
  }
  const keyPattern = schema.$defs.key.pattern;
  for (const key of ['x', 'alt+o', 'ctrl++', 'ctrl+shift+alt+super+pageUp', 'f12', '\\', '+', 'shift+tab', 'hyper+x', 'ctrl+', 'X', 'f13', 'alt+ctrl+x', 'escape', 'esc', 'ctrl+ctrl+x', 'shift+ctrl+shift+x', 'alt+alt++', 'super+shift+alt+ctrl+x']) {
    // Only how the key is written: two actions on one key is told apart (keybindings: ...), and no schema can see it.
    const written = !parseConfig({ keybindings: { 'pieBoy.panel.up': key } }).problems.some((problem) => problem.startsWith('keybindings.pieBoy.panel.up:'));
    assert.equal(matches(keyPattern, key), written, 'key ' + key);
  }
}
