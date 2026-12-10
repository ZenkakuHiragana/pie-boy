import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { load, plain, tui, theme, themes } from './support.mjs';

export default async function () {
  themes.setThemeInstance(theme);
  const { DEFAULT_CONFIG, parseConfig, readConfig } = await load('config.ts');
  const { PIE_BOY_BINDINGS, createKeybindings, bindingHint, keyProblems, keyUse } = await load('keybindings.ts');
  const { parseJsonText } = await load('jsonc.ts');
  const { piKeyProblems } = await load('shell/input.ts');
  assert.ok(process.env.PI_SCRATCHPAD, 'PI_SCRATCHPAD is required for config tests');
  const dir = mkdtempSync(join(process.env.PI_SCRATCHPAD, 'pie-boy-config-'));
  /** The settings of a value, which must have no problems. */
  const settings = (value) => {
    const { config, problems } = parseConfig(value);
    assert.deepEqual(problems, [], JSON.stringify(value));
    return config;
  };
  try {
    // Settings, as before.
    assert.deepEqual(settings({}), DEFAULT_CONFIG);
    const fresh = settings({});
    fresh.chat.thinking = false;
    assert.equal(settings({}).chat.thinking, true);
    assert.deepEqual(settings({ stat: { art: 'pixel-art' }, radio: { enabled: false }, chat: { toolLog: false }, quest: { enabled: true } }), {
      stat: { art: 'pixel-art', kitty: true }, radio: { enabled: false }, chat: { thinking: true, toolLog: false }, quest: { enabled: true }, keybindings: {}, terminals: {}, pages: [],
    });
    assert.deepEqual(settings({ stat: { kitty: false } }).stat, { art: 'auto', kitty: false });
    for (const art of ['auto', 'pixel-art', 'off']) for (const kitty of [true, false]) assert.deepEqual(settings({ stat: { art, kitty } }).stat, { art, kitty });
    assert.deepEqual(settings({ $schema: 'https://example.com/schema.json' }), DEFAULT_CONFIG, '$schema is for editors');

    // A setting that is not right keeps its default; the others are used; each problem says what.
    const mixed = parseConfig({ stat: { art: 'big', kitty: false }, radio: { enabled: 'no' }, chat: null, quest: { enabled: true, extra: 1 }, colour: 'red' });
    assert.deepEqual(mixed.config, { ...DEFAULT_CONFIG, stat: { art: 'auto', kitty: false }, quest: { enabled: true } });
    assert.deepEqual(mixed.problems, [
      'colour: no such setting; ignored',
      'stat.art: must be "auto", "pixel-art" or "off"; the default, "auto", is used',
      'radio.enabled: must be true or false; the default, true, is used',
      'chat: must be an object; its settings keep their defaults',
      'quest.extra: no such setting; ignored',
    ]);
    for (const kitty of ['false', null, 0, [], {}]) assert.match(parseConfig({ stat: { kitty } }).problems.join(), /stat\.kitty: must be true or false/);
    for (const invalid of [null, [], 1, 'x', new Date()]) {
      const { config, problems } = parseConfig(invalid);
      assert.deepEqual(config, DEFAULT_CONFIG);
      assert.deepEqual(problems, ['the file must hold an object; the defaults are used'], String(invalid));
    }
    assert.deepEqual(parseConfig(parseJsonText('{"__proto__": 1}', false)).problems, ['__proto__: no such setting; ignored']);

    // Keybindings.
    const global = tui.getKeybindings();
    const defaults = createKeybindings();
    for (const [id, definition] of Object.entries(PIE_BOY_BINDINGS)) assert.deepEqual(defaults.getKeys(id), [].concat(definition.defaultKeys));
    // Where the keys are read: the tabs a config gives, with the actions the panels say they read.
    await (await load('panels/index.ts')).loadPanels(parseConfig({ quest: { enabled: true } }).config);
    const { panelActions } = await load('panels/registry.ts');
    const { createTabs } = await load('layout.ts');
    const useOf = (value) => keyUse(createTabs(parseConfig(value).config), panelActions);
    const all = useOf({ quest: { enabled: true } });
    assert.deepEqual(keyProblems(defaults, all), [], 'the default keys have no problems');
    assert.equal(defaults.matches('\x1b1', 'pieBoy.tab.term'), true);
    assert.equal(defaults.matches('j', 'pieBoy.panel.down'), true);
    const panelDefaults = {
      'pieBoy.radio.next': ['n'], 'pieBoy.radio.volumeUp': ['+', '='], 'pieBoy.radio.volumeDown': ['-'],
      'pieBoy.radio.deleteStation': ['d'], 'pieBoy.radio.addPlaylist': ['a'], 'pieBoy.models.toggleScope': ['s'],
      'pieBoy.tree.help': ['?'], 'pieBoy.tree.previousBranch': ['['], 'pieBoy.tree.nextBranch': [']'],
      'pieBoy.tree.here': ['.'], 'pieBoy.field.cancel': ['escape', 'tab'],
    };
    for (const [id, expected] of Object.entries(panelDefaults)) {
      assert.deepEqual(defaults.getKeys(id), expected);
      assert.deepEqual(createKeybindings(settings({ keybindings: { [id]: [] } }).keybindings).getKeys(id), []);
      assert.deepEqual(createKeybindings(settings({ keybindings: { [id]: 'ctrl+q' } }).keybindings).getKeys(id), ['ctrl+q']);
    }
    const keys = createKeybindings(settings({ keybindings: {
      'pieBoy.tab.term': ['ctrl++', 'super+shift+alt+ctrl+x'],
      'pieBoy.panel.down': 'ctrl+j', 'pieBoy.quest.complete': [],
    } }).keybindings);
    assert.equal(tui.getKeybindings(), global);
    assert.deepEqual(keys.getKeys('pieBoy.tab.term'), ['ctrl++', 'super+shift+alt+ctrl+x']);
    assert.equal(keys.matches('\x1b1', 'pieBoy.tab.term'), false);
    assert.equal(keys.matches('\x1b[43;5u', 'pieBoy.tab.term'), true);
    assert.equal(keys.matches('j', 'pieBoy.panel.down'), false);
    assert.equal(keys.matches('\n', 'pieBoy.panel.down'), true);
    assert.deepEqual(keys.getKeys('pieBoy.quest.complete'), []);
    assert.equal(bindingHint(keys, 'pieBoy.quest.complete', 'complete'), '');
    const hint = plain(bindingHint(keys, 'pieBoy.tab.term', 'term'));
    assert.ok(hint.includes('ctrl++') && !hint.includes('alt+1'));
    assert.ok(plain(bindingHint(defaults, 'pieBoy.tab.term', 'term')).includes('alt+1'));
    for (const key of ['+', 'ctrl++', 'ctrl+shift+alt+super+pageUp', 'alt+ctrl+x', '\\', 'f12', 'shift+tab']) {
      assert.deepEqual(parseConfig({ keybindings: { 'pieBoy.panel.up': key } }).problems.filter((p) => p.startsWith('keybindings.pieBoy.panel.up')), [], key);
    }
    // A key that is not right: the action keeps its default keys, and the others are used.
    for (const key of ['', 'ctrl+', 'ctrl+ctrl+x', 'hyper+x', 'ctrl++x', 'f13', 'A', 'pageup', 'x+y', ' ']) {
      const { config, problems } = parseConfig({ keybindings: { 'pieBoy.panel.up': key, 'pieBoy.panel.down': 'ctrl+n' } });
      assert.deepEqual(config.keybindings, { 'pieBoy.panel.down': 'ctrl+n' }, key);
      assert.deepEqual(problems, ['keybindings.pieBoy.panel.up: ' + JSON.stringify(key) + ' is not a key; its default keys are used'], key);
    }
    for (const binding of [[1], null, Array(1), undefined]) {
      assert.deepEqual(parseConfig({ keybindings: { 'pieBoy.panel.up': binding } }).problems, ['keybindings.pieBoy.panel.up: must be a key or a list of keys; its default keys are used']);
    }
    assert.deepEqual(parseConfig({ keybindings: { unknown: 'x' } }).problems, ['keybindings.unknown: no such action; ignored']);
    assert.deepEqual(parseConfig({ keybindings: [] }).problems, ['keybindings: must be an object of actions and keys; every action keeps its default keys']);
    assert.deepEqual(parseConfig(parseJsonText('{"keybindings":{"__proto__":"x"}}', false)).problems, ['keybindings.__proto__: no such action; ignored']);
    // YAML's tags give a Map, a Set or a Date for a mapping or a scalar; none of them is an object of settings.
    const { parseDocument } = await import('yaml');
    assert.deepEqual(parseConfig(parseDocument('keybindings: !!omap [pieBoy.panel.up: x]\nstat: !!set {art}\nchat: !!timestamp 2001-12-14').toJS()).problems, [
      'stat: must be an object; its settings keep their defaults',
      'chat: must be an object; its settings keep their defaults',
      'keybindings: must be an object of actions and keys; every action keeps its default keys',
    ]);

    // Keys two actions share where both are read, and global keys that type a character.
    const odd = createKeybindings({ 'pieBoy.tab.stat': 'a', 'pieBoy.radio.next': 'j', 'pieBoy.tab.term': 'alt+j', 'pieBoy.field.cancel': 'alt+o', 'pieBoy.models.toggleScope': 'n' });
    assert.deepEqual(keyProblems(odd, all), [
      'keybindings: pieBoy.tab.term and pieBoy.tab.next both use alt+j; only one of them works',
      'keybindings: pieBoy.panel.down and pieBoy.radio.next both use j in stations (RADIO › STATIONS), in nowplaying (RADIO › STATIONS, RADIO › SEARCH, RADIO › OUTPUT), in radiosearch (RADIO › SEARCH), in radiooutput (RADIO › OUTPUT); only one of them works',
      'keybindings: pieBoy.tab.stat and pieBoy.radio.addPlaylist both use a in radiosearch (RADIO › SEARCH); only one of them works',
      'keybindings: pieBoy.focus.toggle and pieBoy.field.cancel both use alt+o while a text field is typed into; only one of them works',
      'keybindings.pieBoy.tab.stat: a types a character; in Pi\'s editor it runs the action instead',
    ], 'n for MODELS and RADIO is no problem: they are read on different panels');
    assert.deepEqual(keyProblems(createKeybindings({ 'pieBoy.panel.up': 'esc', 'pieBoy.panel.down': 'escape' }), all).filter((p) => p.includes('panel.up')), ['keybindings: pieBoy.panel.down and pieBoy.panel.up both use escape while the panels have the keys; only one of them works']);
    assert.deepEqual(keyProblems(createKeybindings({ 'pieBoy.tab.stat': 'alt+1' }), all), ['keybindings: pieBoy.tab.term and pieBoy.tab.stat both use alt+1; only one of them works']);
    // A panel's own keys are read where the panel is: on a config's inner tab too, and nowhere when no inner tab has it.
    const scope = createKeybindings({ 'pieBoy.models.toggleScope': 'j' });
    assert.deepEqual(keyProblems(scope, useOf({ pages: [{ tab: 'TERM', label: 'M', layout: 'modellist' }] })), ['keybindings: pieBoy.panel.down and pieBoy.models.toggleScope both use j in modellist (TERM › M, DATA › MODELS); only one of them works']);
    assert.deepEqual(keyProblems(scope, useOf({ pages: [{ tab: 'DATA', label: 'MODELS', layout: 'git' }] })), []);
    // The same key written another way; keys that type a character, + among them; a text field's.
    assert.deepEqual(keyProblems(createKeybindings({ 'pieBoy.tab.term': 'alt+ctrl+x', 'pieBoy.tab.stat': 'ctrl+alt+x' }), all), ['keybindings: pieBoy.tab.term and pieBoy.tab.stat both use ctrl+alt+x; only one of them works']);
    for (const key of ['+', 'shift++', 'shift+a', 'space', '=']) assert.deepEqual(keyProblems(createKeybindings({ 'pieBoy.tab.term': key }), all).filter((p) => p.includes('types a character')), ['keybindings.pieBoy.tab.term: ' + key + ' types a character; in Pi\'s editor it runs the action instead'], key);
    assert.deepEqual(keyProblems(createKeybindings({ 'pieBoy.field.cancel': ['escape', 'q'] }), all), ['keybindings.pieBoy.field.cancel: q types a character; in a text field it runs the action instead']);
    // The text fields are RADIO › SEARCH's and TREE's: without both, a text field's key is not read.
    assert.deepEqual(keyProblems(createKeybindings({ 'pieBoy.field.cancel': 'q' }), useOf({ radio: { enabled: false }, pages: [{ tab: 'MAP', label: 'TREE', layout: 'sessions' }] })), []);
    assert.deepEqual(keyProblems(createKeybindings({ 'pieBoy.field.cancel': 'q' }), useOf({ radio: { enabled: false } })), ['keybindings.pieBoy.field.cancel: q types a character; in a text field it runs the action instead']);
    // A feature that is off reads none of its keys.
    assert.deepEqual(keyProblems(createKeybindings({ 'pieBoy.tab.radio': 'a', 'pieBoy.radio.next': 'j', 'pieBoy.quest.complete': 'k' }), useOf({ radio: { enabled: false } })), []);
    assert.deepEqual(keyProblems(createKeybindings({ 'pieBoy.tab.radio': 'alt+1' }), useOf({ radio: { enabled: false } })), []);
    // $schema tells an editor the schema of the whole file, so it is only at the top.
    assert.deepEqual(parseConfig({ keybindings: { $schema: 'https://example.com/keybindings.json' } }).problems, ['keybindings.$schema: no such action; ignored']);

    // Keys Pi takes first, by Pi's keybindings.
    assert.deepEqual(piKeyProblems(defaults, all), []);
    tui.setKeybindings(new tui.KeybindingsManager({ ...Object.fromEntries(Object.keys(global.getResolvedBindings()).map((id) => [id, global.getDefinition(id)])), 'app.clear': { defaultKeys: 'ctrl+l', description: 'Clear' } }));
    try {
      assert.deepEqual(piKeyProblems(createKeybindings({ 'pieBoy.tab.term': 'ctrl+l', 'pieBoy.panel.maximize': 'escape', 'pieBoy.panel.end': 'pageUp', 'pieBoy.field.cancel': 'ctrl+c' }), all), [
        'keybindings.pieBoy.panel.end: pageUp is Pi\'s tui.altScreen.pageUp, which scrolls Pi or the panels; the action does not run',
        'keybindings.pieBoy.tab.term: ctrl+l is also Pi\'s app.clear; Pi runs its own when it keeps the key for itself, else pie-boy\'s runs (Pi says which as it starts)',
        'keybindings.pieBoy.panel.maximize: escape always goes on to Pi; the action does not run',
        'keybindings.pieBoy.field.cancel: ctrl+c always goes on to Pi; the action does not run',
      ]);
      // A global action on a scrolling key scrolls; Pi's full screen takes its search key before any.
      const search = global.getKeys('tui.altScreen.search')[0];
      assert.deepEqual(piKeyProblems(createKeybindings({ 'pieBoy.tab.term': 'pageUp', 'pieBoy.tab.stat': search, 'pieBoy.quest.complete': search }), all), [
        'keybindings.pieBoy.tab.term: pageUp is Pi\'s tui.altScreen.pageUp, which scrolls Pi or the panels; the action does not run',
        'keybindings.pieBoy.tab.stat: ' + search + ' is Pi\'s tui.altScreen.search, which Pi\'s full screen takes first; the action does not run',
        'keybindings.pieBoy.quest.complete: ' + search + ' is Pi\'s tui.altScreen.search, which Pi\'s full screen takes first; the action does not run',
      ]);
    } finally { tui.setKeybindings(global); }

    // JSON and JSONC text: a key written twice, and where an error is.
    assert.deepEqual(parseJsonText('{"a": [1, "x\\n", true, null], "b": {"c": -1.5e2}}', false), { a: [1, 'x\n', true, null], b: { c: -150 } });
    assert.ok(Object.hasOwn(parseJsonText('{"__proto__": {}}', false), '__proto__'), '__proto__ is a key, as in JSON.parse');
    const notes = [];
    assert.equal(parseJsonText('{"a": 1,\n "a": 2}', false, (note) => notes.push(note)).a, 2, 'the later one, as JSON.parse');
    assert.deepEqual(notes, ['line 2, column 2: "a" is written twice; the later one is used']);
    assert.throws(() => parseJsonText('{"a": 1,}', false), /^Error: line 1, column 9: property name expected$/);
    assert.throws(() => parseJsonText('// x\n{}', false), /^Error: line 1, column 1: invalid comment token$/);
    assert.deepEqual({ ...parseJsonText('// x\n{"a": [1, /* y */ 2,],}\n', true) }, { a: [1, 2] });
    assert.throws(() => parseJsonText('{"a": 1 /* open', true), /^Error: line 1, column 9: unexpected end of comment$/);
    assert.throws(() => parseJsonText('{"a": 1} x', true), /^Error: line 1, column 10: invalid symbol$/);
    assert.throws(() => parseJsonText('{"a": 1} {}', true), /^Error: line 1, column 10: end of file expected$/);
    assert.throws(() => parseJsonText('', false), /^Error: line 1, column 1: value expected$/);
    assert.equal(parseJsonText('{"n": ' + '1'.repeat(70) + '}', false).n, Number('1'.repeat(70)), 'a number of any length');

    // Files: config.json, config.jsonc, config.yaml or config.yml; a BOM; the first of more.
    assert.deepEqual(await readConfig(dir), { config: DEFAULT_CONFIG, warnings: [] }, 'no folder');
    const folder = join(dir, 'pie-boy');
    mkdirSync(folder);
    assert.deepEqual(await readConfig(dir), { config: DEFAULT_CONFIG, warnings: [] }, 'no file');
    const write = (name, text) => writeFileSync(join(folder, name), text);
    const only = async (name, text) => {
      for (const other of ['config.json', 'config.jsonc', 'config.yaml', 'config.yml']) rmSync(join(folder, other), { force: true, recursive: true });
      write(name, text);
      return readConfig(dir);
    };
    assert.deepEqual(await only('config.json', '\uFEFF{"stat": {"art": "off"}}'), { config: { ...DEFAULT_CONFIG, stat: { art: 'off', kitty: true } }, warnings: [], file: join(folder, 'config.json') });
    assert.equal((await only('config.yaml', '\uFEFFstat:\n  art: off\n')).config.stat.art, 'off', 'a BOM in YAML');
    assert.deepEqual((await only('config.jsonc', '{\n  // no logo\n  "stat": {"art": "off",},\n}\n')).config.stat.art, 'off');
    assert.deepEqual((await only('config.yaml', '# settings\nstat:\n  art: off\nquest: { enabled: true }\n')).config, { ...DEFAULT_CONFIG, stat: { art: 'off', kitty: true }, quest: { enabled: true } });
    assert.deepEqual((await only('config.yml', 'radio:\n  enabled: false\n')).config.radio.enabled, false);
    let read;
    assert.deepEqual(await only('config.yaml', '# nothing yet\n'), { config: DEFAULT_CONFIG, warnings: [], file: join(folder, 'config.yaml') });
    assert.deepEqual((await only('config.yaml', 'null\n')).warnings, [join(folder, 'config.yaml') + ': the file must hold an object; the defaults are used'], 'null is no object, as in JSON');
    write('config.yml', 'radio: { enabled: false }\n');
    read = await readConfig(dir);
    assert.deepEqual([read.file, read.config.radio.enabled], [join(folder, 'config.yaml'), true], 'config.yaml before config.yml');
    rmSync(join(folder, 'config.yml'));
    write('config.json', '{"radio": {"enabled": false}}');
    write('config.jsonc', '{}');
    read = await readConfig(dir);
    assert.equal(read.config.radio.enabled, false);
    assert.deepEqual(read.warnings, [join(folder, 'config.jsonc') + ': not read; ' + join(folder, 'config.json') + ' is used', join(folder, 'config.yaml') + ': not read; ' + join(folder, 'config.json') + ' is used']);

    // A file that cannot be read or parsed gives the defaults, and says why and where.
    // A key written twice: the later one is used, and the warning says where.
    read = await only('config.json', '{"stat": {"art": "off"},\n "stat": {"art": "pixel-art"}, "radio": {"enabled": false}}');
    assert.deepEqual(read, { config: { ...DEFAULT_CONFIG, stat: { art: 'pixel-art', kitty: true }, radio: { enabled: false } }, warnings: [join(folder, 'config.json') + ': line 2, column 2: "stat" is written twice; the later one is used'], file: join(folder, 'config.json') });
    read = await only('config.yaml', 'stat:\n  art: off\n  art: pixel-art\nquest:\n  enabled: true\n');
    assert.deepEqual(read.config, { ...DEFAULT_CONFIG, stat: { art: 'pixel-art', kitty: true }, quest: { enabled: true } });
    assert.deepEqual(read.warnings, [join(folder, 'config.yaml') + ': line 3, column 3: "art" is written twice; the later one is used']);
    read = await only('config.yaml', 'stat: [\n');
    assert.match(read.warnings[0], /config\.yaml: .*line \d+, column \d+.*; the defaults are used$/);
    read = await only('config.json', '{"radio": {"enabled": "no"}}');
    assert.deepEqual(read, { config: DEFAULT_CONFIG, warnings: [join(folder, 'config.json') + ': radio.enabled: must be true or false; the default, true, is used'], file: join(folder, 'config.json') });
    rmSync(join(folder, 'config.json'));
    mkdirSync(join(folder, 'config.json'));
    read = await readConfig(dir);
    assert.deepEqual(read.config, DEFAULT_CONFIG);
    assert.match(read.warnings[0], /config\.json: cannot be read \(.*\); the defaults are used$/);
    // pie-boy is not a folder: said, and the defaults are used.
    rmSync(folder, { recursive: true });
    writeFileSync(folder, '{"quest": {"enabled": true}}');
    assert.deepEqual(await readConfig(dir), { config: DEFAULT_CONFIG, warnings: [folder + ': not a folder, so no config file is read; the defaults are used'] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
