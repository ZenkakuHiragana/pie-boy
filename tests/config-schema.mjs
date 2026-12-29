// config.schema.json, for editors, against what pie-boy accepts when it loads: the
// same settings, keybinding actions, tabs, inner tabs, panel ids, and the same verdict
// on names, keys and sizes. No JSON Schema validator is used; the schema's patterns are
// compared with pie-boy's checks on the same values.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { load, root } from './support.mjs';

export default async function () {
  const schema = JSON.parse(readFileSync(join(root, 'config.schema.json'), 'utf8'));
  const { DEFAULT_CONFIG, parseConfig } = await load('config.ts');
  const { PIE_BOY_BINDINGS, createKeybindings } = await load('keybindings.ts');
  const withQuest = parseConfig({ features: { quest: true } }).config;
  // The built-in panels, every optional one loaded, in a process of their own (other tests register panels of theirs).
  const listing = spawnSync(process.execPath, ['--input-type=module', '-e', `
    const { load } = await import(${JSON.stringify(pathToFileURL(join(root, 'tests/support.mjs')).href)});
    const { parseConfig } = await load('config.ts');
    await (await load('panels/index.ts')).loadPanels(parseConfig({ features: { quest: true } }).config);
    console.log(JSON.stringify([...(await load('panels/registry.ts')).PANELS.keys()]));
  `], { encoding: 'utf8', timeout: 60000 });
  assert.equal(listing.status, 0, listing.stderr);
  const builtIn = JSON.parse(listing.stdout.trim().split('\n').at(-1));
  // pie-boy uses a setting as written when it tells no problem with it.
  const problemsOf = (config) => parseConfig(config).problems;
  const accepts = (config) => problemsOf(config).length === 0;
  const matches = (pattern, value) => new RegExp(pattern, 'u').test(value);
  const inner = (layout) => ({ tabs: { DATA: { X: { layout } } } });

  // The file's sections are pie-boy's settings; the file's tabs are what pie-boy reads into its pages.
  assert.deepEqual(Object.keys(schema.properties).sort(), ['$schema', ...Object.keys(DEFAULT_CONFIG).map((key) => (key === 'pages' ? 'tabs' : key))].sort());
  for (const name of ['features', 'vitals']) {
    assert.deepEqual(Object.keys(schema.properties[name].properties).sort(), Object.keys(DEFAULT_CONFIG[name]).sort(), name);
  }
  for (const feature of Object.keys(schema.properties.features.properties)) {
    for (const value of [true, false]) assert.equal(parseConfig({ features: { [feature]: value } }).config.features[feature], value, feature);
    assert.ok(!accepts({ features: { [feature]: 'on' } }), feature + ': "on"');
  }
  // RADIO is on and QUEST off unless the file says otherwise.
  assert.deepEqual(DEFAULT_CONFIG.features, { radio: true, quest: false });

  // Actions are written without the "pieBoy." of pie-boy's own names, which a written action does not take.
  const actions = Object.keys(PIE_BOY_BINDINGS).map((action) => action.replace(/^pieBoy\./, ''));
  assert.deepEqual(schema.properties.keybindings.propertyNames.enum, actions);
  assert.deepEqual(Object.keys(schema.properties.keybindings.properties), actions);
  for (const [action, { defaultKeys }] of Object.entries(PIE_BOY_BINDINGS)) {
    const written = action.replace(/^pieBoy\./, '');
    // Each action tells what it does and its default keys, for the editor to show.
    const part = schema.properties.keybindings.properties[written];
    assert.ok(part?.description, written);
    assert.deepEqual(part.default, defaultKeys, written);
    assert.deepEqual(createKeybindings(parseConfig({ keybindings: { [written]: 'f9' } }).config.keybindings).getKeys(action), ['f9'], written);
    assert.ok(!accepts({ keybindings: { [action]: 'f9' } }), action);
  }

  // Every key of a terminal, an inner tab and a layout tells what it is, for the editor to show.
  const described = {
    terminal: schema.properties.terminals.additionalProperties.properties,
    page: schema.$defs.page.properties,
    split: schema.$defs.arrangement.anyOf[1].properties,
    ...Object.fromEntries(schema.$defs.node.anyOf.slice(1).map((part, index) => ['node' + index, part.properties])),
  };
  for (const [where, properties] of Object.entries(described)) {
    for (const [key, part] of Object.entries(properties)) assert.ok(part.description, where + '.' + key);
  }
  assert.deepEqual(schema.$defs.panel.anyOf[0].enum.slice().sort(), ['transcript', ...builtIn].sort());
  assert.deepEqual(Object.keys(schema.$defs.page.properties), ['layout']);
  for (const gone of ['focus', 'primary']) assert.ok(!accepts({ tabs: { TERM: { CHAT: { layout: 'transcript', [gone]: 'transcript' } } } }), gone);

  // The editor offers each tab, and in it each inner tab pie-boy has, QUEST too; any other name adds one.
  const { createTabs } = await load('layout.ts');
  // createTabs resolves user layouts against the registry in this process, not the listing child.
  await (await load('panels/index.ts')).loadPanels(withQuest);
  const tabs = createTabs(withQuest);
  assert.deepEqual(schema.properties.tabs.propertyNames.enum, tabs.map((tab) => tab.label));
  for (const tab of tabs) {
    const part = schema.properties.tabs.properties[tab.label];
    assert.deepEqual(Object.keys(part.properties), tab.pages.map((page) => page.label), tab.label);
    assert.ok(part.additionalProperties, tab.label);
  }
  // An existing inner tab gets the layout written; a new one comes after the last.
  const term = createTabs(parseConfig({ tabs: { TERM: { NEW: { layout: 'thinking' }, CHAT: { layout: 'transcript' } } } }).config).find((tab) => tab.label === 'TERM');
  assert.deepEqual(term.pages.map((page) => [page.label, page.layout]), [['CHAT', 'transcript'], ['LOG', 'toollog'], ['NEW', 'thinking']]);
  assert.ok(!accepts({ tabs: { TERM: [] } }));

  // The example the README's layouts follow: nested parts, terminal panels and a wide and a narrow layout.
  assert.deepEqual(problemsOf({
    terminals: { git: { command: 'lazygit' } },
    tabs: {
      TERM: { WORK: { layout: {
        minWidth: 160,
        wide: { leftToRight: [{ topToBottom: [{ panel: 'usage', size: '20%' }, 'transcript'] }, { panel: 'terminal:git', size: '45%' }] },
        narrow: { topToBottom: [{ panel: 'usage', size: '20%' }, 'terminal:git'] },
      } } },
      DATA: { GIT: { layout: 'terminal:git' } },
    },
  }), []);
  for (const gone of ['row', 'column']) assert.ok(!accepts(inner({ [gone]: ['context', 'usage'] })), gone);

  const enums = [
    [schema.properties.terminals.additionalProperties.properties.theme.enum, (theme) => ({ terminals: { x: { command: 'x', theme } } })],
    [schema.properties.vitals.properties.art.enum, (art) => ({ vitals: { art } })],
  ];
  // Each enumerated value, and a value next to them, gets the same verdict from pie-boy.
  for (const [values, config] of enums) {
    for (const value of values) assert.ok(accepts(config(value)), value);
    for (const value of ['other', 'Auto', '']) assert.ok(!accepts(config(value)), value);
  }
  assert.deepEqual(Object.keys(schema.properties.terminals.additionalProperties.properties).sort(), ['args', 'command', 'theme']);
  // command may be left out (the user's shell), but not when there are args.
  assert.equal(schema.properties.terminals.additionalProperties.required, undefined);
  assert.deepEqual(schema.properties.terminals.additionalProperties.dependentRequired, { args: ['command'] });
  assert.ok(accepts({ terminals: { x: {} } }));
  assert.ok(!accepts({ terminals: { x: { args: [] } } }));

  // Parts side by side or stacked may have any number of parts without a size, in the schema and to pie-boy.
  for (const kind of ['leftToRight', 'topToBottom']) {
    const parts = schema.$defs.node.anyOf.find((option) => option.properties?.[kind]).properties[kind];
    assert.deepEqual([parts.contains, parts.minContains, parts.maxContains], [undefined, undefined, undefined]);
  }
  const sized = (...sizes) => sizes.map((size, index) => (size ? { panel: ['context', 'usage', 'history'][index], size } : ['context', 'usage', 'history'][index]));
  // Sizes are shares of one parent: all of them make 100%, rounding such as 3 × 33.333333% included; some of them, less.
  for (const [parts, ok] of [
    [sized(undefined, undefined), true], [sized(undefined, '30%'), true], [sized('50%', '50%'), true], [sized('33.333333%', '33.333333%', '33.333333%'), true],
    [sized('30%', '30%'), false], [sized('60%', '50%'), false], [sized('50%', '50%', undefined), false], [sized('60%', '50%', undefined), false], [[], false],
  ]) {
    for (const kind of ['leftToRight', 'topToBottom']) assert.equal(accepts(inner({ [kind]: parts })), ok, kind + ' ' + JSON.stringify(parts));
  }
  // A part's size is a share of its own parent, whatever share the parent has of its parent.
  assert.ok(accepts(inner({ leftToRight: [{ topToBottom: sized('40%', '60%'), size: '30%' }, { panel: 'history', size: '70%' }] })));

  const namePattern = schema.properties.terminals.propertyNames.pattern;
  for (const name of ['lazygit', 'a-b_c', 'A1', '0x', '-x', '_x', 'é', 'a.b', 'a b', 'ターミナル', '']) {
    assert.equal(matches(namePattern, name), accepts({ terminals: { [name]: { command: 'x' } } }), 'terminal name ' + JSON.stringify(name));
    if (name) assert.equal(matches(schema.$defs.panel.anyOf[1].pattern, 'terminal:' + name), matches(namePattern, name), 'panel id of ' + name);
  }
  assert.ok(!matches(schema.$defs.panel.anyOf[1].pattern, 'term:lazygit'));
  const sizePattern = schema.$defs.node.anyOf[1].properties.size.pattern;
  for (const size of ['30%', '0.5%', '99.9%', '05%', '1%', '0%', '100%', '150%', '30', 'abc', '-5%', '.5%', '50.%']) {
    assert.equal(matches(sizePattern, size), accepts(inner({ leftToRight: ['context', { panel: 'usage', size }] })), 'size ' + size);
  }
  const keyPattern = schema.$defs.key.pattern;
  for (const key of ['x', 'alt+o', 'ctrl++', 'ctrl+shift+alt+super+pageUp', 'f12', '\\', '+', 'shift+tab', 'hyper+x', 'ctrl+', 'X', 'f13', 'alt+ctrl+x', 'escape', 'esc', 'ctrl+ctrl+x', 'shift+ctrl+shift+x', 'alt+alt++', 'super+shift+alt+ctrl+x']) {
    // Only how the key is written: two actions on one key is told apart (keybindings: ...), and no schema can see it.
    const written = !problemsOf({ keybindings: { 'panel.up': key } }).some((problem) => problem.startsWith('keybindings.panel.up:'));
    assert.equal(matches(keyPattern, key), written, 'key ' + key);
  }
}
