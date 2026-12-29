// Validate settings and key conflicts against the panels each configuration enables.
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
    // Without settings: RADIO is on (it is fun), QUEST is off (it changes what the agent does),
    // and VITALS shows the custom image, else Pi's logo.
    assert.deepEqual(settings({}), DEFAULT_CONFIG);
    assert.deepEqual([DEFAULT_CONFIG.features, DEFAULT_CONFIG.vitals], [{ radio: true, quest: false }, { art: 'auto' }]);
    const fresh = settings({});
    fresh.features.radio = false;
    assert.equal(settings({}).features.radio, true, 'a config read does not share its values with the next');
    assert.deepEqual(settings({ features: { radio: false, quest: true } }).features, { radio: false, quest: true });
    assert.deepEqual(settings({ features: { quest: true } }).features, { radio: true, quest: true }, 'a feature left out keeps its default');
    for (const art of ['auto', 'pixel-art', 'off']) assert.deepEqual(settings({ vitals: { art } }).vitals, { art });
    assert.deepEqual(settings({ $schema: 'https://example.com/schema.json' }), DEFAULT_CONFIG, '$schema is for editors');

    // A setting that is not right keeps its default; the others are used; each problem names it.
    const mixed = parseConfig({ vitals: { art: 'big' }, features: { radio: 'no', quest: true, extra: 1 }, chat: { thinking: false }, colour: 'red' });
    assert.deepEqual(mixed.config, { ...DEFAULT_CONFIG, features: { radio: true, quest: true } });
    const named = (problems, paths) => assert.deepEqual(problems.map((problem) => problem.slice(0, problem.indexOf(':'))).sort(), [...paths].sort(), problems.join('\n'));
    named(mixed.problems, ['chat', 'colour', 'vitals.art', 'features.radio', 'features.extra']);
    for (const radio of ['false', null, 0, [], {}]) assert.match(parseConfig({ features: { radio } }).problems.join(), /^features\.radio: must be true or false/, JSON.stringify(radio));
    // The settings before this config format are not read: each is told, and changes nothing.
    const legacy = parseConfig({
      stat: { art: 'off', kitty: false }, radio: { enabled: false }, quest: { enabled: true },
      pages: [{ tab: 'DATA', label: 'X', layout: 'usage' }], vitals: { kitty: false },
    });
    assert.deepEqual(legacy.config, DEFAULT_CONFIG);
    named(legacy.problems, ['stat', 'radio', 'quest', 'pages', 'vitals.kitty']);

    // tabs: inner tabs by the names on the screen, laid out leftToRight and topToBottom; a
    // terminal is the panel terminal:<name>. Shares that add up to 100% as written (three
    // 33.333333%) are no problem.
    const work = settings({
      terminals: { git: { command: 'lazygit' } },
      tabs: {
        TERM: { WORK: { layout: {
          minWidth: 160,
          wide: { leftToRight: [{ topToBottom: [{ panel: 'usage', size: '20%' }, 'transcript'] }, { panel: 'terminal:git', size: '45%' }] },
          narrow: { topToBottom: [{ panel: 'usage', size: '20%' }, 'terminal:git'] },
        } } },
        DATA: { GIT: { layout: 'terminal:git' }, THIRDS: { layout: { leftToRight: ['usage', 'context', 'toollog'].map((panel) => ({ panel, size: '33.333333%' })) } } },
      },
    });
    assert.deepEqual(work.pages.map(({ tab, label, layout }) => ({ tab, label, layout })), [
      { tab: 'TERM', label: 'WORK', layout: {
        minWidth: 160,
        wide: { leftToRight: [{ topToBottom: [{ panel: 'usage', size: '20%' }, 'transcript'] }, { panel: 'terminal:git', size: '45%' }] },
        narrow: { topToBottom: [{ panel: 'usage', size: '20%' }, 'terminal:git'] },
      } },
      { tab: 'DATA', label: 'GIT', layout: 'terminal:git' },
      { tab: 'DATA', label: 'THIRDS', layout: { leftToRight: ['usage', 'context', 'toollog'].map((panel) => ({ panel, size: '33.333333%' })) } },
    ]);
    const unnamed = parseConfig({ tabs: { TERM: { '': { layout: 'usage' }, READ: { layout: 'transcript' } } } });
    assert.deepEqual(unnamed.config.pages, [{ tab: 'TERM', label: 'READ', layout: 'transcript' }]);
    assert.match(unnamed.problems[0], /tabs\.TERM: .*non-empty name/);
    // An inner tab has only its layout now: who has the keys and what scrolls follow from it.
    named(parseConfig({ tabs: { DATA: { X: { layout: 'usage', focus: 'panels', primary: 'usage' } } } }).problems, ['tabs.DATA.X.focus', 'tabs.DATA.X.primary']);
    named(parseConfig({ tabs: { DATA: { X: { layout: { row: ['usage', 'context'] } } } } }).problems, ['tabs.DATA.X.layout']);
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
    await (await load('panels/index.ts')).loadPanels(parseConfig({ features: { quest: true } }).config);
    const { panelActions } = await load('panels/registry.ts');
    const { createTabs } = await load('layout.ts');
    const useOf = (value) => keyUse(createTabs(parseConfig(value).config), panelActions);
    // Loading a feature for another session must not enable it in this one.
    for (const panel of ['questlist', 'questdetail', 'stations', 'radiosearch', 'radiooutput', 'nowplaying']) {
      const tabs = { TERM: { EXTRA: { layout: panel } } };
      const problems = [];
      const disabled = createTabs(settings({ features: { radio: false, quest: false }, tabs }), problems);
      const extra = (pages) => pages.find(tab => tab.label === 'TERM').pages.find(page => page.label === 'EXTRA');
      assert.equal(extra(disabled).layout.error, 'NO PANEL: ' + panel, panel);
      assert.deepEqual(problems, ['tabs.TERM.EXTRA.layout: no panel "' + panel + '"; shown as NO PANEL']);
      const enabled = createTabs(settings({ features: { radio: true, quest: true }, tabs }));
      assert.equal(extra(enabled).layout, panel, 'the other session can still show ' + panel);
    }
    const all = useOf({ features: { quest: true } });
    assert.deepEqual(keyProblems(defaults, all), [], 'the default keys have no problems');
    assert.equal(defaults.matches('\x1b1', 'pieBoy.tab.term'), true);
    // The file names an action without the pieBoy. prefix; the problems name it so too.
    assert.deepEqual(settings({ keybindings: { 'tab.term': 'alt+t', 'quest.complete': [] } }).keybindings, { 'pieBoy.tab.term': 'alt+t', 'pieBoy.quest.complete': [] });
    assert.deepEqual(parseConfig({ keybindings: { 'pieBoy.tab.term': 'alt+t' } }), { config: DEFAULT_CONFIG, problems: ['keybindings.pieBoy.tab.term: no such action; ignored'] });
    assert.equal(defaults.matches('j', 'pieBoy.panel.down'), true);
    const panelDefaults = {
      'pieBoy.radio.next': ['n'], 'pieBoy.radio.volumeUp': ['+', '='], 'pieBoy.radio.volumeDown': ['-'],
      'pieBoy.radio.deleteStation': ['d'], 'pieBoy.radio.addPlaylist': ['a'], 'pieBoy.models.toggleScope': ['s'],
      'pieBoy.tree.help': ['?'], 'pieBoy.tree.previousBranch': ['['], 'pieBoy.tree.nextBranch': [']'],
      'pieBoy.tree.here': ['.'], 'pieBoy.field.cancel': ['escape', 'tab'],
    };
    for (const [id, expected] of Object.entries(panelDefaults)) {
      assert.deepEqual(defaults.getKeys(id), expected);
      const name = id.replace('pieBoy.', '');
      assert.deepEqual(createKeybindings(settings({ keybindings: { [name]: [] } }).keybindings).getKeys(id), []);
      assert.deepEqual(createKeybindings(settings({ keybindings: { [name]: 'ctrl+q' } }).keybindings).getKeys(id), ['ctrl+q']);
    }
    const keys = createKeybindings(settings({ keybindings: {
      'tab.term': ['ctrl++', 'super+shift+alt+ctrl+x'],
      'panel.down': 'ctrl+j', 'quest.complete': [],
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
      assert.deepEqual(parseConfig({ keybindings: { 'panel.up': key } }).problems.filter((p) => p.startsWith('keybindings.panel.up')), [], key);
    }
    // A key that is not right: the action keeps its default keys, and the others are used.
    for (const key of ['', 'ctrl+', 'ctrl+ctrl+x', 'hyper+x', 'ctrl++x', 'f13', 'A', 'pageup', 'x+y', ' ']) {
      const { config, problems } = parseConfig({ keybindings: { 'panel.up': key, 'panel.down': 'ctrl+n' } });
      assert.deepEqual(config.keybindings, { 'pieBoy.panel.down': 'ctrl+n' }, key);
      assert.deepEqual(problems, ['keybindings.panel.up: ' + JSON.stringify(key) + ' is not a key; its default keys are used'], key);
    }
    for (const binding of [[1], null, Array(1), undefined]) {
      assert.deepEqual(parseConfig({ keybindings: { 'panel.up': binding } }).problems, ['keybindings.panel.up: must be a key or a list of keys; its default keys are used']);
    }
    assert.deepEqual(parseConfig({ keybindings: { unknown: 'x' } }).problems, ['keybindings.unknown: no such action; ignored']);
    assert.deepEqual(parseConfig({ keybindings: [] }).problems, ['keybindings: must be an object of actions and keys; every action keeps its default keys']);
    assert.deepEqual(parseConfig(parseJsonText('{"keybindings":{"__proto__":"x"}}', false)).problems, ['keybindings.__proto__: no such action; ignored']);
    // YAML's tags give a Map, a Set or a Date for a mapping or a scalar; none of them is an object of settings.
    const { parseDocument } = await import('yaml');
    const tagged = parseConfig(parseDocument('keybindings: !!omap [panel.up: x]\nvitals: !!set {art}\nfeatures: !!timestamp 2001-12-14').toJS());
    assert.deepEqual(tagged.config, DEFAULT_CONFIG);
    named(tagged.problems, ['vitals', 'features', 'keybindings']);

    // Keys two actions share where both are read, and global keys that type a character.
    const odd = createKeybindings({ 'pieBoy.tab.stat': 'a', 'pieBoy.radio.next': 'j', 'pieBoy.tab.term': 'alt+j', 'pieBoy.field.cancel': 'alt+o', 'pieBoy.models.toggleScope': 'n' });
    assert.deepEqual(keyProblems(odd, all), [
      'keybindings: tab.term and tab.next both use alt+j; only one of them works',
      'keybindings: panel.down and radio.next both use j in stations (RADIO › STATIONS), in nowplaying (RADIO › STATIONS, RADIO › SEARCH, RADIO › OUTPUT), in radiosearch (RADIO › SEARCH), in radiooutput (RADIO › OUTPUT); only one of them works',
      'keybindings: tab.stat and radio.addPlaylist both use a in radiosearch (RADIO › SEARCH); only one of them works',
      'keybindings: focus.toggle and field.cancel both use alt+o while a text field is typed into; only one of them works',
      'keybindings.tab.stat: a types a character; in Pi\'s editor it runs the action instead',
    ], 'n for MODELS and RADIO is no problem: they are read on different panels');
    assert.deepEqual(keyProblems(createKeybindings({ 'pieBoy.panel.up': 'esc', 'pieBoy.panel.down': 'escape' }), all).filter((p) => p.includes('panel.up')), ['keybindings: panel.down and panel.up both use escape while the panels have the keys; only one of them works']);
    assert.deepEqual(keyProblems(createKeybindings({ 'pieBoy.tab.stat': 'alt+1' }), all), ['keybindings: tab.term and tab.stat both use alt+1; only one of them works']);
    // A panel's own keys are read where the panel is: on a config's inner tab too, and nowhere when no inner tab has it.
    const scope = createKeybindings({ 'pieBoy.models.toggleScope': 'j' });
    assert.deepEqual(keyProblems(scope, useOf({ tabs: { TERM: { M: { layout: 'modellist' } } } })), ['keybindings: panel.down and models.toggleScope both use j in modellist (TERM › M, DATA › MODELS); only one of them works']);
    assert.deepEqual(keyProblems(scope, useOf({ tabs: { DATA: { MODELS: { layout: 'context' } } } })), []);
    // The same key written another way; keys that type a character, + among them; a text field's.
    assert.deepEqual(keyProblems(createKeybindings({ 'pieBoy.tab.term': 'alt+ctrl+x', 'pieBoy.tab.stat': 'ctrl+alt+x' }), all), ['keybindings: tab.term and tab.stat both use ctrl+alt+x; only one of them works']);
    for (const key of ['+', 'shift++', 'shift+a', 'space', '=']) assert.deepEqual(keyProblems(createKeybindings({ 'pieBoy.tab.term': key }), all).filter((p) => p.includes('types a character')), ['keybindings.tab.term: ' + key + ' types a character; in Pi\'s editor it runs the action instead'], key);
    assert.deepEqual(keyProblems(createKeybindings({ 'pieBoy.field.cancel': ['escape', 'q'] }), all), ['keybindings.field.cancel: q types a character; in a text field it runs the action instead']);
    // The text fields are RADIO › SEARCH's and TREE's: without both, a text field's key is not read.
    assert.deepEqual(keyProblems(createKeybindings({ 'pieBoy.field.cancel': 'q' }), useOf({ features: { radio: false }, tabs: { MAP: { TREE: { layout: 'sessions' } } } })), []);
    assert.deepEqual(keyProblems(createKeybindings({ 'pieBoy.field.cancel': 'q' }), useOf({ features: { radio: false } })), ['keybindings.field.cancel: q types a character; in a text field it runs the action instead']);
    // A feature that is off reads none of its keys.
    assert.deepEqual(keyProblems(createKeybindings({ 'pieBoy.tab.radio': 'a', 'pieBoy.radio.next': 'j', 'pieBoy.quest.complete': 'k' }), useOf({ features: { radio: false } })), []);
    assert.deepEqual(keyProblems(createKeybindings({ 'pieBoy.tab.radio': 'alt+1' }), useOf({ features: { radio: false } })), []);
    // $schema tells an editor the schema of the whole file, so it is only at the top.
    assert.deepEqual(parseConfig({ keybindings: { $schema: 'https://example.com/keybindings.json' } }).problems, ['keybindings.$schema: no such action; ignored']);

    // Keys Pi takes first, by Pi's keybindings.
    assert.deepEqual(piKeyProblems(defaults, all), []);
    tui.setKeybindings(new tui.KeybindingsManager({ ...Object.fromEntries(Object.keys(global.getResolvedBindings()).map((id) => [id, global.getDefinition(id)])), 'app.clear': { defaultKeys: 'ctrl+l', description: 'Clear' } }));
    try {
      assert.deepEqual(piKeyProblems(createKeybindings({ 'pieBoy.tab.term': 'ctrl+l', 'pieBoy.panel.maximize': 'escape', 'pieBoy.panel.end': 'pageUp', 'pieBoy.field.cancel': 'ctrl+c' }), all), [
        'keybindings.panel.end: pageUp is Pi\'s tui.altScreen.pageUp, which scrolls Pi or the panels; the action does not run',
        'keybindings.tab.term: ctrl+l is also Pi\'s app.clear; Pi runs its own when it keeps the key for itself, else pie-boy\'s runs (Pi says which as it starts)',
        'keybindings.panel.maximize: escape always goes on to Pi; the action does not run',
        'keybindings.field.cancel: ctrl+c always goes on to Pi; the action does not run',
      ]);
      // A global action on a scrolling key scrolls; Pi's full screen takes its search key before any.
      const search = global.getKeys('tui.altScreen.search')[0];
      assert.deepEqual(piKeyProblems(createKeybindings({ 'pieBoy.tab.term': 'pageUp', 'pieBoy.tab.stat': search, 'pieBoy.quest.complete': search }), all), [
        'keybindings.tab.term: pageUp is Pi\'s tui.altScreen.pageUp, which scrolls Pi or the panels; the action does not run',
        'keybindings.tab.stat: ' + search + ' is Pi\'s tui.altScreen.search, which Pi\'s full screen takes first; the action does not run',
        'keybindings.quest.complete: ' + search + ' is Pi\'s tui.altScreen.search, which Pi\'s full screen takes first; the action does not run',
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
    assert.deepEqual(await only('config.json', '\uFEFF{"vitals": {"art": "off"}}'), { config: { ...DEFAULT_CONFIG, vitals: { art: 'off' } }, warnings: [], file: join(folder, 'config.json') });
    assert.equal((await only('config.yaml', '\uFEFFvitals:\n  art: off\n')).config.vitals.art, 'off', 'a BOM in YAML');
    assert.deepEqual((await only('config.jsonc', '{\n  // no logo\n  "vitals": {"art": "off",},\n}\n')).config.vitals.art, 'off');
    assert.deepEqual((await only('config.yaml', '# settings\nvitals:\n  art: off\nfeatures: { quest: true }\n')).config, { ...DEFAULT_CONFIG, vitals: { art: 'off' }, features: { radio: true, quest: true } });
    assert.deepEqual((await only('config.yml', 'features:\n  radio: false\n')).config.features.radio, false);
    let read;
    assert.deepEqual(await only('config.yaml', '# nothing yet\n'), { config: DEFAULT_CONFIG, warnings: [], file: join(folder, 'config.yaml') });
    assert.deepEqual((await only('config.yaml', 'null\n')).warnings, [join(folder, 'config.yaml') + ': the file must hold an object; the defaults are used'], 'null is no object, as in JSON');
    write('config.yml', 'features: { radio: false }\n');
    read = await readConfig(dir);
    assert.deepEqual([read.file, read.config.features.radio], [join(folder, 'config.yaml'), true], 'config.yaml before config.yml');
    rmSync(join(folder, 'config.yml'));
    write('config.json', '{"features": {"radio": false}}');
    write('config.jsonc', '{}');
    read = await readConfig(dir);
    assert.equal(read.config.features.radio, false);
    assert.deepEqual(read.warnings, [join(folder, 'config.jsonc') + ': not read; ' + join(folder, 'config.json') + ' is used', join(folder, 'config.yaml') + ': not read; ' + join(folder, 'config.json') + ' is used']);

    // A file that cannot be read or parsed gives the defaults, and says why and where.
    // A key written twice: the later one is used, and the warning says where.
    read = await only('config.json', '{"vitals": {"art": "off"},\n "vitals": {"art": "pixel-art"}, "features": {"radio": false}}');
    assert.deepEqual(read, { config: { ...DEFAULT_CONFIG, vitals: { art: 'pixel-art' }, features: { radio: false, quest: false } }, warnings: [join(folder, 'config.json') + ': line 2, column 2: "vitals" is written twice; the later one is used'], file: join(folder, 'config.json') });
    read = await only('config.yaml', 'vitals:\n  art: off\n  art: pixel-art\nfeatures:\n  quest: true\n');
    assert.deepEqual(read.config, { ...DEFAULT_CONFIG, vitals: { art: 'pixel-art' }, features: { radio: true, quest: true } });
    assert.deepEqual(read.warnings, [join(folder, 'config.yaml') + ': line 3, column 3: "art" is written twice; the later one is used']);
    // Distinct mapping keys both become the label "{}" in a string-keyed layout.
    read = await only('config.yaml', 'tabs: { TERM: { {a: 1}: {layout: vitals}, {b: 2}: {layout: toollog} } }');
    assert.equal(read.warnings.length, 1);
    assert.match(read.warnings[0], /"{}" is written twice/);
    assert.equal(read.config.pages[0].layout, 'toollog');
    read = await only('config.yaml', 'vitals: [\n');
    assert.match(read.warnings[0], /config\.yaml: .*line \d+, column \d+.*; the defaults are used$/);
    read = await only('config.json', '{"features": {"radio": "no"}}');
    assert.deepEqual([read.config, read.file], [DEFAULT_CONFIG, join(folder, 'config.json')]);
    assert.equal(read.warnings.length, 1);
    assert.ok(read.warnings[0].startsWith(join(folder, 'config.json') + ': features.radio: must be true or false'), read.warnings[0]);
    rmSync(join(folder, 'config.json'));
    mkdirSync(join(folder, 'config.json'));
    read = await readConfig(dir);
    assert.deepEqual(read.config, DEFAULT_CONFIG);
    assert.match(read.warnings[0], /config\.json: cannot be read \(.*\); the defaults are used$/);
    // pie-boy is not a folder: said, and the defaults are used.
    rmSync(folder, { recursive: true });
    writeFileSync(folder, '{"features": {"quest": true}}');
    assert.deepEqual(await readConfig(dir), { config: DEFAULT_CONFIG, warnings: [folder + ': not a folder, so no config file is read; the defaults are used'] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
