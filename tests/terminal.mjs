// Terminal panels: config, pages, key encoding, colours, the session's life, and the
// panels in a real shell with real input routing. A fake pty stands for node-pty; the
// emulator is the real @xterm/headless.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { load, piScreen, root, theme, themes, plain, tui, renderLayoutFrame } from './support.mjs';

const write = (term, data) => new Promise((resolve) => term.write(data, resolve));
const tick = () => new Promise((resolve) => setImmediate(resolve));
const until = async (condition, what) => {
  for (let i = 0; i < 200 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(condition(), what);
};

/** A fake node-pty process: records writes, sizes, pauses and kills; data() and exit() play the program. */
function fakePty() {
  const pty = {
    dataListener: undefined, exitListener: undefined, writes: [], sizes: [], killed: 0, paused: 0, resumed: 0, throwOnResize: false,
    onData(fn) { pty.dataListener = fn; return { dispose() { pty.dataListener = undefined; } }; },
    onExit(fn) { pty.exitListener = fn; return { dispose() { pty.exitListener = undefined; } }; },
    write(d) { pty.writes.push(d); },
    resize(c, r) { if (pty.throwOnResize) throw new Error('Cannot resize a pty that has already exited'); pty.sizes.push([c, r]); },
    pause() { pty.paused++; }, resume() { pty.resumed++; }, kill() { pty.killed++; },
    data(d) { pty.dataListener?.(d); }, exit(event) { pty.exitListener?.(event); },
  };
  return pty;
}

/** A loader whose spawn records each start; `fail` makes the next spawns throw. */
function fakeLoader() {
  const spawned = [];
  const control = { spawned, fail: undefined, gate: undefined };
  control.load = async () => {
    if (control.gate) await control.gate;
    return (file, args, options) => {
      if (control.fail) throw new Error(control.fail + file);
      const pty = fakePty(); spawned.push({ file, args, options, pty }); return pty;
    };
  };
  return control;
}

export default async function () {
  themes.setThemeInstance(theme);
  const { parseConfig, DEFAULT_CONFIG } = await load('config.ts');
  const { encodeKey } = await load('state/terminal-keys.ts');
  const { renderRow, nearestAnsi, meaningOfRgb } = await load('state/terminal-render.ts');
  const { TerminalSession, defaultShell, resolveCommand } = await load('state/terminal.ts');
  const { setupTerminals, terminalSession } = await load('features/terminals.ts');
  const { sessionSpawn } = await load('features/node-pty.ts');
  const { registerTerminalPanels } = await load('panels/terminal.ts');
  const { createTabs } = await load('layout.ts');
  const { PANELS } = await load('panels/registry.ts');
  await load('panels/index.ts'); // the built-in panels a layout names
  const xterm = createRequire(join(root, 'package.json'))('@xterm/headless');

  // --- config
  assert.deepEqual(DEFAULT_CONFIG.terminals, {});
  assert.deepEqual(DEFAULT_CONFIG.pages, []);
  /** The config of a value with no problem in it. */
  const settings = (value) => {
    const { config, problems } = parseConfig(value);
    assert.deepEqual(problems, [], JSON.stringify(value));
    return config;
  };
  /** The tabs of a config, with the problems reading the file and createTabs tell, in that order. */
  const tabsOf = (value) => {
    const { config: read, problems } = parseConfig(value);
    return { tabs: createTabs(read, problems), problems };
  };
  const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  /**
   * Checks that `problems` are, in order, one for each [path, consequence, detail]: each
   * names where in the file, says `detail` if given, and ends with what is done about it.
   */
  const told = (problems, expected, what) => {
    assert.equal(problems.length, expected.length, what + ': ' + JSON.stringify(problems));
    expected.forEach(([path, consequence, detail], i) => assert.match(problems[i],
      new RegExp('^' + escape(path) + ': ' + (detail ? '.*' + escape(detail) : '') + '.*; ' + escape(consequence) + '$'), what));
  };
  const config = settings({
    terminals: { lazygit: { command: 'lazygit' }, bash: { command: 'bash', args: ['-l'], theme: 'native' } },
    tabs: {
      DATA: { GIT: { layout: 'terminal:lazygit' }, DOCKER: { layout: { panel: 'terminal:bash' } } },
      TERM: { BASH: { layout: { minWidth: 160, wide: { leftToRight: ['transcript', { panel: 'terminal:bash', size: '45%' }] }, narrow: 'terminal:bash' } } },
    },
  });
  assert.deepEqual(config.terminals, { lazygit: { command: 'lazygit', args: [], theme: 'pie-boy' }, bash: { command: 'bash', args: ['-l'], theme: 'native' } });
  assert.deepEqual(config.pages.map((page) => [page.tab, page.label]), [['DATA', 'GIT'], ['DATA', 'DOCKER'], ['TERM', 'BASH']]);
  // Without a command, the user's shell, which takes no arguments.
  assert.deepEqual(settings({ terminals: { shell: {}, plain: { theme: 'native' } } }).terminals, { shell: { args: [], theme: 'pie-boy' }, plain: { args: [], theme: 'native' } });
  // A terminal with anything not right is not used; the problem says which.
  for (const [bad, pattern] of [
    [{ terminals: { 'bad name': { command: 'x' } } }, /terminals\.bad name/],
    [{ terminals: { _x: { command: 'x' } } }, /terminals\._x/],
    [{ terminals: { '-x': { command: 'x' } } }, /terminals\.-x/],
    [{ terminals: { x: { args: ['-l'] } } }, /terminals\.x\.args: needs "command"/],
    [{ terminals: { x: { command: '' } } }, /terminals\.x\.command/],
    [{ terminals: { x: { command: 'x', args: 'y' } } }, /terminals\.x\.args/],
    [{ terminals: { x: { command: 'x', args: [1] } } }, /terminals\.x\.args/],
    [{ terminals: { x: { command: 'x', theme: 'dark' } } }, /terminals\.x\.theme/],
    [{ terminals: { x: { command: 'x', cwd: '.' } } }, /terminals\.x\.cwd/],
    [{ terminals: [] }, /terminals/],
  ]) {
    const { config: read, problems } = parseConfig(bad);
    assert.equal(problems.length, 1, JSON.stringify(bad));
    assert.match(problems[0], pattern, JSON.stringify(bad));
    assert.match(problems[0], /no terminal is|this terminal is not used/);
    assert.deepEqual([read.terminals, read.pages], [{}, []], JSON.stringify(bad));
  }
  // Nor is an inner tab whose entry is not one; the problem says where.
  for (const [bad, path] of [
    [{ tabs: [] }, 'tabs'],
    [{ tabs: { DATA: [] } }, 'tabs.DATA'],
    [{ tabs: { DATA: { X: 'context' } } }, 'tabs.DATA.X'],
  ]) {
    const { config: read, problems } = parseConfig(bad);
    assert.equal(problems.length, 1, JSON.stringify(bad));
    assert.match(problems[0], new RegExp('^' + escape(path) + ': must be an object'), JSON.stringify(bad));
    assert.match(problems[0], /inner tab/, JSON.stringify(bad));
    assert.deepEqual(read.pages, [], JSON.stringify(bad));
  }
  // Anything else not right in an entry stays where it is: a value is ignored, and a part
  // of the layout that cannot be shown is shown as LAYOUT ERROR in its place.
  {
    const at = 'tabs.DATA.X';
    /** A layout's LayoutErrors as where each says it is, so that the expected layouts below need not repeat the wording. */
    const where = (node) => {
      if (typeof node !== 'object' || node === null) return node;
      if ('error' in node) return { ...node, error: node.error.replace(/^(LAYOUT ERROR: [^:]*?)(\.panel)?: .*$/, '$1') };
      const out = { ...node };
      for (const key of ['leftToRight', 'topToBottom']) if (Array.isArray(node[key])) out[key] = node[key].map(where);
      for (const key of ['wide', 'narrow']) if (key in node) out[key] = where(node[key]);
      return out;
    };
    const error = (path, extra = {}) => ({ error: 'LAYOUT ERROR: ' + at + '.layout' + path, ...extra });
    const SHOWN = 'shown as LAYOUT ERROR';
    for (const [written, problems, layout] of [
      [{ layout: 'context', extra: 1 }, [[at + '.extra', 'ignored']], 'context'],
      // Pages no longer say who has the keys first, nor which panel Pi's scrolling keys move: both are worked out.
      [{ layout: 'context', focus: 'panels', primary: 'context' }, [[at + '.focus', 'ignored'], [at + '.primary', 'ignored']], 'context'],
      [{ layout: { leftToRight: ['context', { panel: 'context', size: '30%' }] } }, [[at + '.layout.leftToRight[1]', SHOWN, '"context"']], { leftToRight: ['context', error('.leftToRight[1]', { raw: { panel: 'context', size: '30%' }, size: '30%' })] }],
      [{ layout: { leftToRight: [] } }, [[at + '.layout.leftToRight', SHOWN]], error('.leftToRight', { raw: { leftToRight: [] } })],
      [{ layout: { leftToRight: ['context'], topToBottom: ['context'] } }, [[at + '.layout', SHOWN]], error('', { raw: { leftToRight: ['context'], topToBottom: ['context'] } })],
      [{ layout: 5 }, [[at + '.layout', SHOWN]], error('', { raw: 5 })],
      [{ layout: { leftToRight: [{ panel: 'context', extra: 1 }, 'usage'] } }, [[at + '.layout.leftToRight[0].extra', 'ignored']], { leftToRight: ['context', 'usage'] }],
      [{ layout: { leftToRight: ['context', { panel: '', size: '30%' }] } }, [[at + '.layout.leftToRight[1].panel', SHOWN]], { leftToRight: ['context', error('.leftToRight[1]', { raw: { panel: '', size: '30%' }, size: '30%' })] }],
      [{ layout: { panel: 'context', size: 30 } }, [[at + '.layout.size', 'ignored']], 'context'],
      [{ layout: { leftToRight: ['context', { panel: 'usage', size: '150%' }] } }, [[at + '.layout.leftToRight[1].size', 'ignored']], { leftToRight: ['context', 'usage'] }],
      [{ layout: { minWidth: 0, wide: 'context', narrow: 'usage' } }, [[at + '.layout.minWidth', 'wide is always shown']], { minWidth: 0, wide: 'context', narrow: 'usage' }],
    ]) {
      const { config: read, problems: got } = parseConfig({ tabs: { DATA: { X: written } } });
      told(got, problems, JSON.stringify(written));
      assert.deepEqual(read.pages.map((page) => [page.tab, page.label, where(page.layout)]), [['DATA', 'X', layout]], JSON.stringify(written));
    }
  }
  // Equal shares can be omitted, written exactly, or rounded to the available digits.
  for (const layout of [
    { leftToRight: [{ panel: 'context', size: '50%' }, { panel: 'usage', size: '50%' }] },
    { topToBottom: ['context', 'usage'] },
    { leftToRight: [{ panel: 'context', size: '33.333333%' }, { panel: 'usage', size: '33.333333%' }, { panel: 'history', size: '33.333333%' }] },
  ]) {
    assert.deepEqual(parseConfig({ tabs: { DATA: { X: { layout } } } }).problems, [], JSON.stringify(layout));
  }
  {
    // The others are used.
    const { config: read, problems } = parseConfig({ terminals: { ok: { command: 'x' }, bad: { command: '' } }, tabs: { DATA: { X: 'context', Y: { layout: 'context' } } } });
    assert.equal(problems.length, 2, JSON.stringify(problems));
    assert.equal(problems[0], 'terminals.bad.command: must be a non-empty string; this terminal is not used');
    assert.match(problems[1], /^tabs\.DATA\.X: must be an object.*inner tab/);
    assert.deepEqual(Object.keys(read.terminals), ['ok']);
    assert.deepEqual(read.pages.map((page) => page.label), ['Y']);
  }

  // --- tabs: replace, append, errors; the defaults are untouched
  const builtInLabels = [['TERM', ['CHAT', 'LOG']], ['STAT', ['STATUS', 'DETAIL', 'EFFECTS']], ['INV', ['PROMPT', 'TOOLS', 'SKILLS']], ['DATA', ['MODELS', 'EXTENSIONS']], ['MAP', ['TREE', 'SESSIONS']], ['RADIO', ['STATIONS', 'SEARCH', 'OUTPUT']]];
  const labelsOf = (tabs) => tabs.map((tab) => [tab.label, tab.pages.map((page) => page.label)]);
  const defaults = JSON.stringify(createTabs(DEFAULT_CONFIG));
  assert.deepEqual(labelsOf(createTabs(settings({}))), builtInLabels);
  const { loadPanels } = await load('panels/index.ts');
  await loadPanels(settings({ terminals: { fromconfig: { command: 'x' } } }));
  assert.ok(PANELS.has('terminal:fromconfig'), 'loading the panels registers the config\'s terminals');
  for (const id of ['git', 'gitfiles', 'gitdiff', 'gitlog']) {
    assert.equal(PANELS.has(id), false);
    told(tabsOf({ tabs: { DATA: { GIT: { layout: id } } } }).problems, [['tabs.DATA.GIT.layout', 'shown as NO PANEL', `"${id}"`]], id);
  }
  registerTerminalPanels(config.terminals);
  registerTerminalPanels(config.terminals); // an earlier instance's registration stays
  assert.ok(PANELS.has('terminal:lazygit') && PANELS.has('terminal:bash'));
  const tabs = createTabs(config);
  const data = tabs.find((tab) => tab.label === 'DATA');
  assert.deepEqual(data.pages.map((page) => page.label), ['MODELS', 'EXTENSIONS', 'GIT', 'DOCKER']);
  assert.deepEqual(data.pages[2], { label: 'GIT', layout: 'terminal:lazygit' }, 'the custom GIT terminal is a new page, with no built-in layout');
  assert.deepEqual(tabs.find((tab) => tab.label === 'TERM').pages.map((page) => page.label), ['CHAT', 'LOG', 'BASH']);
  assert.equal(JSON.stringify(createTabs(DEFAULT_CONFIG)), defaults, 'the config\'s tabs change no default tab');
  // A panel that is not there is shown as NO PANEL in its place, and createTabs tells why.
  for (const [layout, shown, id] of [
    [{ leftToRight: ['context', { panel: 'terminal:nope', size: '30%' }] }, { leftToRight: ['context', { error: 'NO PANEL: terminal:nope', raw: { panel: 'terminal:nope', size: '30%' }, size: '30%' }] }, 'terminal:nope'],
    [{ minWidth: 100, wide: 'context', narrow: 'gitt' }, { minWidth: 100, wide: 'context', narrow: { error: 'NO PANEL: gitt', raw: 'gitt' } }, 'gitt'],
    // terminal:lazygit is registered (above), but this config has no such terminal.
    ['terminal:lazygit', { error: 'NO PANEL: terminal:lazygit', raw: 'terminal:lazygit' }, 'terminal:lazygit'],
  ]) {
    const { tabs: got, problems } = tabsOf({ tabs: { DATA: { X: { layout } } } });
    told(problems, [['tabs.DATA.X.layout', 'shown as NO PANEL', `"${id}"`]], id);
    assert.deepEqual(got.find((tab) => tab.label === 'DATA').pages.at(-1), { label: 'X', layout: shown });
  }
  // Inner tabs for a tab that is not there are not used, and the problem says why;
  // those for RADIO wait untold while RADIO is off.
  {
    const { tabs: got, problems } = tabsOf({ tabs: { NOPE: { X: { layout: 'context' } }, MAP: { GIT: { layout: 'context' } } } });
    assert.equal(problems.length, 1, JSON.stringify(problems));
    assert.match(problems[0], /^tabs\.NOPE: .*\btab\b.*not used$/);
    assert.deepEqual(got.find((tab) => tab.label === 'MAP').pages.at(-1), { label: 'GIT', layout: 'context' });
    const off = tabsOf({ features: { radio: false }, tabs: { RADIO: { X: { layout: 'context' } } } });
    assert.deepEqual(off.problems, []);
    assert.equal(JSON.stringify(off.tabs), JSON.stringify(createTabs(settings({ features: { radio: false } }))));
  }
  // The problems name each inner tab by its place in the file.
  {
    const { tabs: got, problems } = tabsOf({ tabs: { DATA: { NEW: {}, Z: { layout: 'gitt' } } } });
    told(problems, [['tabs.DATA.NEW.layout', 'shown as LAYOUT ERROR', '"NEW"'], ['tabs.DATA.Z.layout', 'shown as NO PANEL', '"gitt"']], 'by place');
    assert.match(got.find((tab) => tab.label === 'DATA').pages.find((page) => page.label === 'NEW').layout.error, /^LAYOUT ERROR: tabs\.DATA\.NEW\b/);
  }
  // Each built-in inner tab has its built-in layout and shows what is kept for it (layout-sizes.ts);
  // an entry with a layout replaces the layout and has no built-in one.
  {
    const plain = createTabs(settings({ features: { quest: true } }));
    for (const tab of plain) for (const page of tab.pages) {
      assert.equal(page.builtIn, page.layout, tab.label + ' > ' + page.label);
      assert.deepEqual(Object.keys(page).sort(), ['builtIn', 'label', 'layout'], 'who has the keys and what scrolls are worked out, not set: ' + tab.label + ' > ' + page.label);
    }
    const kept = (tab, label) => (label === 'PROMPT' || label === 'MODELS' ? 'history' : undefined);
    const got = createTabs(settings({ tabs: { DATA: { MODELS: { layout: 'context' }, NEW: { layout: 'context' } } } }), [], kept);
    const pageOf = (tabs, tab, label) => tabs.find((other) => other.label === tab).pages.find((page) => page.label === label);
    const prompt = pageOf(got, 'INV', 'PROMPT');
    assert.deepEqual([prompt.layout, prompt.builtIn], ['history', pageOf(plain, 'INV', 'PROMPT').layout]);
    assert.deepEqual(pageOf(got, 'DATA', 'MODELS'), { label: 'MODELS', layout: 'context' });
    assert.deepEqual(pageOf(got, 'DATA', 'NEW'), { label: 'NEW', layout: 'context' });
    assert.equal(pageOf(got, 'INV', 'TOOLS').layout, pageOf(got, 'INV', 'TOOLS').builtIn);
  }
  // An entry without a layout keeps the layout of the inner tab it replaces; a new inner tab needs one.
  {
    const chat = createTabs(settings({ tabs: { TERM: { CHAT: {} } } })).find((tab) => tab.label === 'TERM').pages[0];
    const plainChat = createTabs(DEFAULT_CONFIG).find((tab) => tab.label === 'TERM').pages[0];
    assert.deepEqual(chat, plainChat);
    // A new inner tab without a layout is there, showing LAYOUT ERROR.
    const unplaced = tabsOf({ tabs: { DATA: { NEW: {} } } });
    told(unplaced.problems, [['tabs.DATA.NEW.layout', 'shown as LAYOUT ERROR', '"NEW"']], 'unplaced');
    const shown = unplaced.tabs.find((tab) => tab.label === 'DATA').pages.at(-1);
    assert.equal(shown.label, 'NEW');
    assert.match(shown.layout.error, /^LAYOUT ERROR: tabs\.DATA\.NEW\b/);
    assert.equal(settings({ $schema: 'https://example/config.schema.json' }).pages.length, 0, '$schema is allowed and ignored');
  }
  // Built-in panels can be rearranged with the same grammar.
  assert.equal(createTabs(settings({ tabs: { MAP: { TREE: { layout: 'tree' } } } })).find((tab) => tab.label === 'MAP').pages[0].layout, 'tree');

  // --- keys
  const legacy = { applicationCursorKeys: false, bracketedPaste: false, kittyFlags: 0, win32InputMode: false };
  const app = { ...legacy, applicationCursorKeys: true };
  const keyCases = [
    ['a', 'a'], ['日本', '日本'], ['\x1b[97:65;2u', 'A'], ['\x1b[228u', 'ä'], ['\x1b[27;2;65~', 'A'],
    ['\x1b[27u', '\x1b'], ['\x1b', '\x1b'], ['\x1b[99;5u', '\x03'], ['\x03', '\x03'], ['\x1b[108;3u', '\x1bl'], ['\x1bl', '\x1bl'],
    ['\x1b[97;4u', '\x1bA'], ['\x1b[97;7u', '\x1b\x01'], ['\x1b[97;6u', '\x01'],
    ['\r', '\r'], ['\t', '\t'], ['\x1b[Z', '\x1b[Z'], ['\x1b[9;2u', '\x1b[Z'], ['\x7f', '\x7f'], ['\x1b[127;5u', '\b'], ['\x1b[127;3u', '\x1b\x7f'],
    ['\x1b[A', '\x1b[A'], ['\x1b[1;2A', '\x1b[1;2A'], ['\x1b[1;5D', '\x1b[1;5D'], ['\x1b[H', '\x1b[H'],
    ['\x1b[3~', '\x1b[3~'], ['\x1b[5;5~', '\x1b[5;5~'], ['\x1bOP', '\x1bOP'], ['\x1b[1;2P', '\x1b[1;2P'], ['\x1b[15~', '\x1b[15~'], ['\x1b[24;3~', '\x1b[24;3~'],
    ['\x1b[32;5u', '\x00'], ['\x1b[91;5u', '\x1b'], ['\x1b[45;5u', '\x1f'], ['\x1b[49;5u', undefined], ['\x1b[107;9u', undefined], ['\x1b[13;5u', undefined],
    ['\x1b[97;1:2u', 'a'], ['\x1b[57414u', '\r'],
  ];
  for (const [input, expected] of keyCases) assert.equal(encodeKey(input, legacy), expected, JSON.stringify(input));
  assert.equal(encodeKey('\x1b[A', app), '\x1bOA');
  assert.equal(encodeKey('\x1b[1;5A', app), '\x1b[1;5A');
  // A paste is typed text: line breaks are the Enter key's CR, other control characters but Tab go.
  assert.equal(encodeKey('\x1b[200~hi\x1b[201~', legacy), 'hi');
  assert.equal(encodeKey('\x1b[200~hi\x1b[201~', { ...legacy, bracketedPaste: true }), '\x1b[200~hi\x1b[201~');
  assert.equal(encodeKey('\x1b[200~a\r\nb\nc\rd\x1b[201~', legacy), 'a\rb\rc\rd', 'CR LF, LF and CR are each the Enter key');
  assert.equal(encodeKey('\x1b[200~\r\0\n\x1b[201~', legacy), '\r\r',
    'dropping NUL must not turn two line breaks into one CRLF');
  assert.equal(encodeKey('\x1b[200~a\tb\x03c\x7fd\x85e\x1b[31mf\x1b[201~', legacy), 'a\tbcde[31mf', 'C0, DEL and C1 go; Tab stays');
  assert.equal(encodeKey('\x1b[200~a\x1b[201~rm\r\x1b[201~', { ...legacy, bracketedPaste: true }), '\x1b[200~a[201~rm\r\x1b[201~', 'a pasted end marker loses its ESC and cannot end the paste early');
  assert.equal(encodeKey('\x1b[200~a\r\nb\x1b[201~', { ...legacy, bracketedPaste: true, win32InputMode: true, kittyFlags: 1 }), '\x1b[200~a\rb\x1b[201~', 'in every key protocol');
  const kitty = { ...legacy, kittyFlags: 1 };
  for (const [input, expected] of [
    ['a', 'a'], ['\x1b[27u', '\x1b[27u'], ['\x1b[99;5u', '\x1b[99;5u'], ['\x1b[97;4u', '\x1b[97;4u'], ['\r', '\r'], ['\x1b[13;5u', '\x1b[13;5u'],
    ['\x1b[9;2u', '\x1b[9;2u'], ['\x1b[A', '\x1b[A'], ['\x1b[1;5A', '\x1b[1;5A'], ['\x1b[107;9u', '\x1b[107;9u'], ['\x1b[49;5u', '\x1b[49;5u'],
  ]) assert.equal(encodeKey(input, kitty), expected, 'kitty ' + JSON.stringify(input));
  const all = { ...legacy, kittyFlags: 1 | 8 };
  assert.equal(encodeKey('a', all), '\x1b[97u');
  assert.equal(encodeKey('\r', all), '\x1b[13u');
  assert.equal(encodeKey('\x1b[A', { ...all, applicationCursorKeys: true }), '\x1b[A');
  assert.equal(encodeKey('a', { ...legacy, kittyFlags: 8 }), '\x1b[97u', 'flag 8 alone');
  assert.equal(encodeKey('\x1b[27u', { ...legacy, kittyFlags: 8 }), '\x1b[27u');
  // win32-input-mode (ConPTY's console host asks for it): a key is a Windows key event, pressed and released;
  // text goes as text. Kitty's protocol, which the program itself asked for, comes first.
  const win32 = { ...legacy, win32InputMode: true };
  const w32 = (vk, sc, ch, state) => `\x1b[${vk};${sc};${ch};1;${state};1_\x1b[${vk};${sc};${ch};0;${state};1_`;
  for (const [input, expected] of [
    ['a', 'a'], ['日本', '日本'], ['\x1b[97:65;2u', 'A'],
    ['\r', w32(13, 28, 13, 0)], ['\x1b', w32(27, 1, 27, 0)], ['\x1b[27u', w32(27, 1, 27, 0)], ['\t', w32(9, 15, 9, 0)], ['\x1b[Z', w32(9, 15, 9, 0x10)],
    ['\x7f', w32(8, 14, 8, 0)], ['\x1b[127;5u', w32(8, 14, 0x7f, 8)], ['\x1b[13;5u', w32(13, 28, 10, 8)], ['\x1b[13;2u', w32(13, 28, 13, 0x10)],
    ['\x1b[99;5u', w32(0x43, 0x2e, 3, 8)], ['\x03', w32(0x43, 0x2e, 3, 8)], ['\x1b[97;6u', w32(0x41, 0x1e, 1, 0x18)],
    ['\x1b[108;3u', w32(0x4c, 0x26, 108, 2)], ['\x1bl', w32(0x4c, 0x26, 108, 2)], ['\x1b[97;7u', w32(0x41, 0x1e, 0, 0x0a)], ['\x1b[49;7u', w32(0x31, 2, 0, 0x0a)],
    ['\x1b[32;5u', w32(0x20, 0x39, 0x20, 8)], ['\x1b[49;5u', w32(0x31, 2, 0x31, 8)], ['\x1b[45;5u', w32(0xbd, 0x0c, 0x2d, 8)],
    ['\x1b[A', w32(0x26, 0x48, 0, 0x100)], ['\x1b[1;5D', w32(0x25, 0x4b, 0, 0x108)], ['\x1b[3~', w32(0x2e, 0x53, 0, 0x100)],
    ['\x1bOP', w32(0x70, 0x3b, 0, 0)], ['\x1b[15~', w32(0x74, 0x3f, 0, 0)], ['\x1b[24;3~', w32(0x7b, 0x58, 0, 2)],
    ['\x1b[107;9u', undefined],
  ]) assert.equal(encodeKey(input, win32), expected, 'win32 ' + JSON.stringify(input));
  assert.equal(encodeKey('\x1b[A', { ...win32, applicationCursorKeys: true }), w32(0x26, 0x48, 0, 0x100), 'the console host writes the cursor keys in the mode it tracks');
  assert.equal(encodeKey('\x1b[99;5u', { ...win32, kittyFlags: 1 }), '\x1b[99;5u', 'Kitty\'s protocol first');
  assert.equal(encodeKey('a', { ...win32, kittyFlags: 1 | 8 }), '\x1b[97u');

  // --- colours: every ANSI colour, as foreground and background
  const screen = new xterm.Terminal({ cols: 40, rows: 4, allowProposedApi: true });
  await write(screen, '\x1b[31mR\x1b[44mB\x1b[0m\x1b[38;2;250;10;10mT\x1b[38;5;46mG\x1b[0m d\x1b[40mk\x1b[0m\x1b[1;7mI\x1b[0m日x\r\n');
  await write(screen, [0, 1, 2, 3, 4, 5, 6, 7].map((c) => '\x1b[' + (30 + c) + 'm' + c + '\x1b[0m \x1b[' + (90 + c) + 'm' + c + '\x1b[0m ').join('') + '\r\n');
  await write(screen, [0, 1, 2, 3, 4, 5, 6, 7].map((c) => '\x1b[' + (40 + c) + 'm' + c + '\x1b[0m \x1b[' + (100 + c) + 'm' + c + '\x1b[0m ').join(''));
  const line = screen.buffer.active.getLine(0);
  const pie = renderRow(line, 12, 'pie-boy', theme);
  assert.equal(plain(pie), 'RBTG dkI日x ');
  assert.ok(pie.includes(theme.getFgAnsi('error') + 'R'), 'red is error');
  assert.ok(pie.includes(theme.getBgAnsi('selectedBg')), 'blue background is selectedBg');
  assert.ok(pie.includes(theme.getFgAnsi('success') + 'G'), '256-colour green is success');
  assert.ok(!pie.includes('\x1b[31m') && !pie.includes('\x1b[44m') && !pie.includes('38;5;46'));
  assert.ok(/\x1b\[1m\x1b\[7mI/.test(pie));
  const fgTokens = ['dim', 'error', 'success', 'warning', 'accent', 'accent', 'accent', 'text'];
  const fgRow = renderRow(screen.buffer.active.getLine(1), 32, 'pie-boy', theme);
  fgTokens.forEach((token, c) => assert.equal(fgRow.split(theme.getFgAnsi(token) + c).length - 1, 2, `colour ${c} and its bright one are ${token}`));
  const bgRow = renderRow(screen.buffer.active.getLine(2), 32, 'pie-boy', theme);
  assert.ok(bgRow.startsWith('0'), 'a black background is not painted');
  const bgTokens = [undefined, 'toolErrorBg', 'toolSuccessBg', 'searchMatchBg', 'selectedBg', 'customMessageBg', 'selectedBg', 'selectedBg'];
  bgTokens.forEach((token, c) => { if (token) assert.equal(bgRow.split(theme.getBgAnsi(token) + c).length - 1, 2, `background ${c} and its bright one are ${token}`); });
  const plainText = renderRow(screen.buffer.active.getLine(3), 8, 'pie-boy', theme);
  assert.ok(!/\x1b\[/.test(plainText), 'text without colours gets no SGR');
  const native = renderRow(line, 12, 'native', theme);
  assert.equal(plain(native), plain(pie));
  assert.ok(native.includes('\x1b[31mR') && native.includes('\x1b[44m') && native.includes('\x1b[38;2;250;10;10m') && native.includes('\x1b[38;5;46m') && native.includes('\x1b[40m'));
  const nativeRow = renderRow(screen.buffer.active.getLine(1), 32, 'native', theme);
  for (let c = 0; c < 8; c++) assert.ok(nativeRow.includes('\x1b[' + (30 + c) + 'm' + c) && nativeRow.includes('\x1b[' + (90 + c) + 'm' + c), 'native colour ' + c);
  assert.equal(nearestAnsi(0xfa0a0a), 9);
  assert.equal(nearestAnsi(0x000000), 0);
  for (let i = 0; i < 5000; i++) nearestAnsi(i * 3001);
  assert.equal(nearestAnsi(0xfa0a0a), 9, 'the cache is emptied, not wrong, past its size');
  // --- colours: an RGB background means the ANSI colour of its hue, and its lightness is the theme's
  const meaning = (rgb) => { const { ansi, strong } = meaningOfRgb(rgb); return [ansi, strong]; };
  assert.deepEqual(meaning(0x3f0001), [1, false], "delta's removed line is red");
  assert.deepEqual(meaning(0x901011), [1, true], "delta's removed words stand out");
  assert.deepEqual(meaning(0x002800), [2, false], "delta's added line is green");
  assert.deepEqual(meaning(0x006000), [2, true], "delta's added words stand out");
  assert.deepEqual(meaning(0x1a1b26), [0, false], "a colour scheme's background is black");
  assert.deepEqual(meaning(0x002b36), [0, false], "Solarized's too");
  assert.deepEqual(meaning(0x000000), [0, false]);
  assert.deepEqual(meaning(0xe5e5e5), [7, false], 'a light gray is white');
  assert.deepEqual(meaning(0xff8700), [3, false], 'orange is yellow');
  assert.deepEqual(meaning(0xf9e2af), [3, false], 'a light pastel does not stand out');
  assert.deepEqual(meaning(0x283457), [4, false], 'a dark blue selection is blue');
  assert.deepEqual(meaning(0xfa0a0a), [1, true]);
  for (let i = 0; i < 5000; i++) meaningOfRgb(i * 3001);
  assert.deepEqual(meaning(0x901011), [1, true], 'the cache is emptied, not wrong, past its size');
  const diff = new xterm.Terminal({ cols: 20, rows: 2, allowProposedApi: true });
  await write(diff, '\x1b[48;2;63;0;1m-a\x1b[48;2;144;16;17mb\x1b[0m \x1b[48;5;52mc\x1b[48;5;88md\x1b[0m \x1b[38;2;80;0;0mf\x1b[38;2;117;113;94mg\x1b[0m\r\n');
  await write(diff, '\x1b[48;2;26;27;38mscheme\x1b[0m');
  const lightness = (color) => tui.colorToOklch(color).l;
  const emphasisOf = (row, char) => { const m = new RegExp('\x1b\\[48;2;(\\d+);(\\d+);(\\d+)m' + char).exec(row); return m && tui.rgbColor(+m[1], +m[2], +m[3]); };
  const diffRow = renderRow(diff.buffer.active.getLine(0), 20, 'pie-boy', theme);
  assert.ok(diffRow.includes(theme.getBgAnsi('toolErrorBg') + '-a'), "a removed line has the theme's red background");
  const darkWords = emphasisOf(diffRow, 'b');
  assert.ok(darkWords && Math.abs(lightness(darkWords) - lightness(theme.colors.toolErrorBg) - 0.05) < 0.01, 'removed words are a step lighter on a dark theme: ' + JSON.stringify(diffRow));
  assert.ok(diffRow.includes(theme.getBgAnsi('toolErrorBg') + 'c'), 'so is the 256-colour dark red');
  assert.ok(emphasisOf(diffRow, 'd') && !diffRow.includes(theme.getBgAnsi('toolErrorBg') + 'd'), 'and the 256-colour red stands out');
  assert.ok(diffRow.includes(theme.getFgAnsi('dim') + 'fg'), 'dark red text and a gray comment are dim, as they were');
  assert.equal(renderRow(diff.buffer.active.getLine(1), 6, 'pie-boy', theme), 'scheme', "a colour scheme's background is left to the terminal");
  const light = themes.getThemeByName('light');
  const lightWords = emphasisOf(renderRow(diff.buffer.active.getLine(0), 20, 'pie-boy', light), 'b');
  assert.ok(lightWords && Math.abs(lightness(light.colors.toolErrorBg) - lightness(lightWords) - 0.05) < 0.01, 'and a step darker on a light theme');
  const cursor = renderRow(line, 12, 'native', theme, 1);
  assert.ok(cursor.includes(tui.CURSOR_MARKER + 'B'));
  assert.equal(plain(renderRow(undefined, 4, 'pie-boy', theme)), '    ');
  // A character the emulator and Pi measure differently keeps the row as wide as the panel.
  const wide = new xterm.Terminal({ cols: 10, rows: 1, allowProposedApi: true });
  await write(wide, 'a🙂b中c👨‍👩‍👧d');
  const wideRow = renderRow(wide.buffer.active.getLine(0), 10, 'native', theme);
  assert.equal(tui.visibleWidth(wideRow), 10, JSON.stringify(plain(wideRow)));
  assert.ok(plain(wideRow).startsWith('a\ufffdb中c'), JSON.stringify(plain(wideRow)));

  // --- Windows: a bare name is looked up on PATH with PATHEXT; elsewhere it goes to node-pty as it is
  {
    const { mkdtempSync, writeFileSync, mkdirSync, rmSync, chmodSync } = await import('node:fs');
    const dir = mkdtempSync(join(process.env.PI_SCRATCHPAD, 'term-path-'));
    try {
      mkdirSync(join(dir, 'a')); mkdirSync(join(dir, 'b')); mkdirSync(join(dir, 'b', 'tool.exe'), { recursive: true });
      writeFileSync(join(dir, 'b', 'tool.cmd'), ''); writeFileSync(join(dir, 'a', 'other.exe'), ''); writeFileSync(join(dir, 'a', 'tool.v2.cmd'), '');
      writeFileSync(join(dir, 'a', 'shim'), '#!/bin/sh'); writeFileSync(join(dir, 'a', 'shim.cmd'), '');
      // Lower case, so that the files are found on a case-sensitive file system too (Windows ignores case).
      const env = { Path: [join(dir, 'a'), join(dir, 'b')].join(';'), PATHEXT: '.com;.exe;.cmd' };
      const same = (actual, expected, what) => assert.equal(actual.toLowerCase(), expected.toLowerCase(), what);
      same(resolveCommand('tool', env, 'win32'), join(dir, 'b', 'tool.cmd'), 'a directory named tool.exe is not the program');
      same(resolveCommand('other', env, 'win32'), join(dir, 'a', 'other.exe'));
      same(resolveCommand('other.exe', env, 'win32'), join(dir, 'a', 'other.exe'));
      same(resolveCommand('tool.v2', env, 'win32'), join(dir, 'a', 'tool.v2.cmd'), 'a name with a dot still gets PATHEXT');
      same(resolveCommand('shim', env, 'win32'), join(dir, 'a', 'shim.cmd'), 'a file without an extension of PATHEXT is not a program (npm shell scripts)');
      assert.throws(() => resolveCommand('none', env, 'win32'), /command not found: none/);
      assert.equal(resolveCommand('C:/x/y.exe', env, 'win32'), 'C:/x/y.exe');
      assert.equal(resolveCommand('.\\y', env, 'win32'), '.\\y');
      // Elsewhere (on a POSIX file system, where PATH is split at ":"): the first file on PATH that may be executed.
      assert.equal(resolveCommand('./none', {}, 'linux'), './none', 'a name with a directory as it is');
      if (process.platform !== 'win32') {
        const posixEnv = { PATH: [join(dir, 'a'), join(dir, 'b')].join(':') };
        writeFileSync(join(dir, 'b', 'runme'), '#!/bin/sh'); chmodSync(join(dir, 'b', 'runme'), 0o755);
        writeFileSync(join(dir, 'a', 'runme'), ''); chmodSync(join(dir, 'a', 'runme'), 0o644);
        assert.equal(resolveCommand('runme', posixEnv, 'linux'), join(dir, 'b', 'runme'), 'a file that may not be executed is passed over');
        assert.throws(() => resolveCommand('none', posixEnv, 'linux'), /command not found: none/);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
    // The user's shell: SHELL first on every platform, then PowerShell on Windows, the login shell, /bin/sh.
    const never = () => assert.fail('not asked');
    assert.equal(defaultShell({ SHELL: 'C:\\pwsh.exe' }, 'win32', never), 'C:\\pwsh.exe');
    assert.equal(defaultShell({ SHELL: '/bin/zsh' }, 'linux', never), '/bin/zsh');
    assert.equal(defaultShell({ SHELL: '' }, 'darwin', () => '/bin/fish'), '/bin/fish');
    assert.equal(defaultShell({}, 'linux', () => null), '/bin/sh', 'no login shell');
    assert.equal(defaultShell({}, 'linux', () => { throw new Error('no such user'); }), '/bin/sh', 'no entry for the user');
    {
      // On Windows, PowerShell 7, then Windows PowerShell, on PATH only: not in the working folder.
      const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
      const shells = mkdtempSync(join(process.env.PI_SCRATCHPAD, 'shells-'));
      const cwd = process.cwd();
      try {
        for (const name of ['seven', 'five', 'here']) mkdirSync(join(shells, name));
        writeFileSync(join(shells, 'seven', 'pwsh.exe'), ''); writeFileSync(join(shells, 'five', 'powershell.exe'), ''); writeFileSync(join(shells, 'here', 'pwsh.exe'), '');
        process.chdir(join(shells, 'here'));
        // Lower case, as above, so that the files are found on a case-sensitive file system too.
        const env = (...dirs) => ({ Path: dirs.map((dir) => join(shells, dir)).join(';'), PATHEXT: '.com;.exe' });
        const same = (actual, expected) => assert.equal(actual.toLowerCase(), expected.toLowerCase());
        same(defaultShell(env('five', 'seven'), 'win32', never), join(shells, 'seven', 'pwsh.exe'));
        same(defaultShell(env('five'), 'win32', never), join(shells, 'five', 'powershell.exe'));
        assert.throws(() => defaultShell(env(), 'win32', never), /command not found: powershell/, 'the working folder is not looked in');
      } finally { process.chdir(cwd); rmSync(shells, { recursive: true, force: true }); }
    }
    // The spawn the sessions get: resolved commands, and node-pty's own ConPTY on Windows.
    const calls = [];
    const record = (file, args, options) => { calls.push({ file, args, options }); return fakePty(); };
    sessionSpawn(record, 'linux')('/bin/prog', ['-x'], { cols: 2 });
    assert.deepEqual(calls.pop(), { file: '/bin/prog', args: ['-x'], options: { cols: 2 } });
    sessionSpawn(record, 'linux')('/bin/prog', [], {});
    assert.equal(calls.pop().options.useConptyDll, undefined);
    if (process.platform === 'win32') {
      sessionSpawn(record, 'win32')('cmd', [], { cols: 2 });
      const call = calls.pop();
      assert.match(call.file, /cmd\.exe$/i);
      assert.equal(call.options.useConptyDll, true, "node-pty's own ConPTY, as VS Code uses it");
      assert.throws(() => sessionSpawn(record, 'win32')('surely-no-such-command-xyz', [], {}), /command not found/);
    }
    // Windows: an error listener on the input pipe, and the output reader disposed after an exit or a kill.
    {
      const events = [];
      const windowsFake = (ready = true) => {
        const listeners = {};
        const pty = { ...fakePty(), _isReady: ready, kill() { events.push('deferred kill'); },
          _agent: { kill() { events.push('kill'); }, _inSocket: { on(event, fn) { listeners[event] = fn; }, destroy() { events.push('close input'); } }, _conoutSocketWorker: { dispose() { events.push('dispose'); } } } };
        // As a socket does: an error nothing listens to is thrown.
        pty.inputError = () => {
          const error = Object.assign(new Error('write EAGAIN'), { code: 'EAGAIN' });
          if (!listeners.error) throw error;
          listeners.error(error);
        };
        return pty;
      };
      // A command with a directory is not looked up on PATH, so this runs on any platform.
      const win = (fake) => sessionSpawn(() => fake, 'win32')('C:/Windows/System32/cmd.exe', [], {});
      const exited = win(windowsFake());
      assert.doesNotThrow(() => exited.inputError(), 'a write that fails after the exit has a listener');
      exited.release(); exited.release();
      assert.deepEqual(events, ['close input', 'dispose'], 'the input pipe and the reader go, once');
      events.length = 0;
      win(windowsFake()).kill();
      assert.deepEqual(events, ['kill', 'dispose']);
      // A kill before the program's first output goes to the agent at once, rather than wait for output that may never come.
      events.length = 0;
      win(windowsFake(false)).kill();
      assert.deepEqual(events, ['kill', 'dispose']);
      // A node-pty whose fields moved runs as node-pty runs it.
      const moved = { ...fakePty(), kill() { events.push('moved kill'); } };
      assert.throws(() => windowsFake().inputError(), /EAGAIN/, 'the fake throws without the listener, as a socket does');
      const plain = win(moved);
      assert.equal(plain.release, undefined);
      plain.kill();
      assert.equal(events.at(-1), 'moved kill');
    }
    assert.equal(sessionSpawn(record, 'linux')('/bin/prog', [], {}).release, undefined);
    // Bytes that are not UTF-8 text go to node-pty as a Buffer, which it writes as it is; not on Windows.
    const unix = sessionSpawn(record, 'linux')('/bin/prog', [], {});
    unix.writeBinary(Uint8Array.of(0x1b, 0x84));
    assert.ok(Buffer.isBuffer(unix.writes.at(-1)), 'a Buffer');
    assert.deepEqual([...unix.writes.at(-1)], [0x1b, 0x84]);
    // To the write node-pty has then: it puts one that writes nothing in its place when the pty closes.
    const closed = [];
    unix.write = (data) => closed.push(data);
    unix.writeBinary(Uint8Array.of(0x84));
    assert.equal(closed.length, 1);
    assert.equal(sessionSpawn(() => fakePty(), 'win32')('C:/Windows/System32/cmd.exe', [], {}).writeBinary, undefined, 'none on Windows');
  }

  // --- a terminal without a command starts the user's shell, without arguments
  {
    const loader = fakeLoader();
    const session = new TerminalSession({ args: [], theme: 'native' }, loader.load, () => '.', () => {});
    session.resize(20, 5); await tick();
    assert.deepEqual([loader.spawned[0].file, loader.spawned[0].args], [defaultShell(), []]);
    session.dispose();
  }

  // --- mouse reports in the legacy form past column 95, and after the program exits
  {
    const loader = fakeLoader();
    const session = new TerminalSession({ command: 'prog', args: [], theme: 'pie-boy' }, loader.load, () => 'C:/work', () => {});
    session.resize(240, 10); await tick();
    const pty = loader.spawned[0].pty;
    const binary = [];
    pty.writeBinary = (data) => binary.push([...data]);
    // Modes 1005 and 1015 are not supported: the legacy form stays.
    pty.data('\x1b[?1000h\x1b[?1005h\x1b[?1015h');
    await write(session.term, '');
    const click = (col) => session.mouse({ action: 'click', col, row: 0, shift: false, alt: false, ctrl: false });
    assert.deepEqual([click(94), click(99), click(230)], [true, true, false]);
    assert.deepEqual(pty.writes, ['\x1b[M \x7f!', '\x1b[M#\x7f!'], 'up to column 95, text');
    assert.deepEqual(binary, [[0x1b, 0x5b, 0x4d, 0x20, 0x84, 0x21], [0x1b, 0x5b, 0x4d, 0x23, 0x84, 0x21]], 'past it, bytes as they are; past 223, nothing (the legacy encoding has no report)');
    delete pty.writeBinary;
    assert.equal(click(99), false, 'nothing where such bytes cannot reach the program');
    assert.deepEqual([pty.writes.length, binary.length], [2, 2]);
    // A program that exits with the mouse on gets none of it, and the panel gives the mouse back to Pi.
    assert.equal(click(0), true);
    pty.exit({ exitCode: 0 });
    assert.equal(click(0), false);
    assert.equal(pty.writes.length, 4);
  }

  // --- the session's life, with a fake pty
  {
    const loader = fakeLoader();
    let changes = 0;
    const session = new TerminalSession({ command: 'prog', args: ['-x'], theme: 'pie-boy' }, loader.load, () => 'C:/work', () => { changes++; });
    assert.equal(session.status.kind, 'idle');
    session.resize(0, 10); await tick();
    assert.equal(loader.spawned.length, 0, 'no size, no start');
    session.resize(40, 10); await tick();
    assert.equal(loader.spawned.length, 1);
    assert.equal(session.status.kind, 'running');
    assert.deepEqual([loader.spawned[0].file, loader.spawned[0].args, loader.spawned[0].options.cols, loader.spawned[0].options.rows, loader.spawned[0].options.cwd], ['prog', ['-x'], 40, 10, 'C:/work']);
    const pty = loader.spawned[0].pty;
    pty.data('\x1b]0;hello\x07\x1b[?1h\x1b[?2004hscreen');
    await until(() => session.title === 'hello', 'the title the program set');
    assert.ok(changes > 0);
    session.input('\x1b[A'); session.input('\x1b[99;5u'); session.input('\x1b[200~p\x1b[201~'); session.input('\x1b[107;9u');
    assert.deepEqual(pty.writes, ['\x1bOA', '\x03', '\x1b[200~p\x1b[201~']);
    // The program asks for Kitty's keyboard protocol; keys follow.
    pty.data('\x1b[>1u');
    await until(() => session.keyModes().kittyFlags === 1, 'the Kitty flags the program set (a private field of @xterm/headless)');
    session.input('\x1b[27u');
    assert.equal(pty.writes.at(-1), '\x1b[27u');
    pty.data('\x1b[<u');
    await until(() => session.keyModes().kittyFlags === 0, 'the program pops the flags');
    // ConPTY's console host asks for win32-input-mode: keys go as Windows key events, text as text.
    pty.data('\x1b[?9001h');
    await until(() => session.keyModes().win32InputMode, 'win32-input-mode');
    session.input('\r'); session.input('x');
    assert.deepEqual(pty.writes.slice(-2), ['\x1b[13;28;13;1;0;1_\x1b[13;28;13;0;0;1_', 'x']);
    pty.data('\x1b[?9001l');
    await until(() => !session.keyModes().win32InputMode, 'win32-input-mode off');
    // Focus reports: none until the program asks; then where the panel stands, and each change.
    const beforeFocus = pty.writes.length;
    session.focus(true);
    assert.equal(pty.writes.length, beforeFocus, 'not asked for, nothing');
    pty.data('\x1b[?1004h');
    await until(() => pty.writes.length === beforeFocus + 1, 'asking, the program hears where the panel stands');
    assert.equal(pty.writes.at(-1), '\x1b[I');
    session.focus(true);
    session.focus(false);
    session.focus(false);
    assert.deepEqual(pty.writes.slice(beforeFocus), ['\x1b[I', '\x1b[O'], 'each change once');
    pty.data('\x1b[?1004l\x1b[?1004h');
    await write(session.term, '');
    assert.deepEqual(pty.writes.slice(beforeFocus), ['\x1b[I', '\x1b[O'], 'asking again within one output, no new report');
    pty.data('\x1b[?1004l');
    await write(session.term, '');
    session.focus(true);
    assert.equal(pty.writes.length, beforeFocus + 2, 'no longer asked for, nothing');
    session.focus(false);
    // The mouse: nothing until the program asks for it, then in the form it asked for
    // (the emulator's mouse service, a private field of @xterm/headless).
    const mouse = (action, col, row, mods = {}) => session.mouse({ action, col, row, shift: false, alt: false, ctrl: false, ...mods });
    const beforeMouse = pty.writes.length;
    assert.equal(mouse('click', 0, 0), false, 'no mouse tracking, nothing sent');
    assert.equal(pty.writes.length, beforeMouse);
    pty.data('\x1b[?1002h\x1b[?1006h');
    await write(session.term, ''); // parsed after the output before it
    assert.equal(mouse('move', 4, 2), false, 'the pointer moving with no button held is not reported in drag tracking');
    assert.deepEqual([mouse('click', 3, 2, { alt: true, shift: true }), mouse('wheelUp', 1, 1), mouse('wheelDown', 1, 1, { ctrl: true })], [true, true, true]);
    assert.deepEqual(pty.writes.slice(beforeMouse), ['\x1b[<12;4;3M', '\x1b[<12;4;3m', '\x1b[<64;2;2M', '\x1b[<81;2;2M'],
      'SGR, one-based, with the keys held: the mouse tracking the program asked for (a private field of @xterm/headless)');
    pty.data('\x1b[?1003h');
    await write(session.term, '');
    assert.equal(mouse('move', 4, 2), true);
    assert.equal(pty.writes.at(-1), '\x1b[<35;5;3M', 'it is in any-event tracking');
    pty.data('\x1b[?1006l');
    await write(session.term, '');
    mouse('click', 0, 0);
    assert.deepEqual(pty.writes.slice(-2), ['\x1b[M !!', '\x1b[M#!!'], 'the legacy encoding');
    pty.data('\x1b[?1016h');
    await write(session.term, '');
    assert.equal(mouse('click', 0, 0), false, 'pixels are not reported');
    // X10 tracking (mode 9): a click is its press, without the keys held; the wheel and
    // the pointer moving are not reported.
    pty.data('\x1b[?1016l\x1b[?9h');
    await write(session.term, '');
    const beforeX10 = pty.writes.length;
    assert.deepEqual([mouse('click', 0, 0, { ctrl: true, alt: true }), mouse('wheelDown', 0, 0), mouse('move', 0, 0)], [true, false, false]);
    assert.deepEqual(pty.writes.slice(beforeX10), ['\x1b[M !!']);
    pty.data('\x1b[?9l');
    await write(session.term, '');
    assert.equal(mouse('click', 0, 0), false, 'the program turns the mouse off');
    pty.data('\x1b[6n');
    await until(() => pty.writes.some((w) => /^\x1b\[\d+;\d+R$/.test(w)), 'the emulator answers the program');
    session.resize(50, 12);
    assert.deepEqual(pty.sizes, [[50, 12]]);
    session.resize(50, 12);
    assert.deepEqual(pty.sizes, [[50, 12]], 'the same size is not sent again');
    // Exited, exit not reported yet: node-pty throws on resize; the session goes on.
    pty.throwOnResize = true;
    assert.doesNotThrow(() => session.resize(60, 12));
    // Flow control: the program is paused while the emulator is far behind, and goes on when it caught up.
    pty.data('x'.repeat(1_200_000));
    assert.equal(pty.paused, 1);
    await until(() => pty.resumed === 1, 'the program goes on once the emulator caught up');
    let released = 0;
    pty.release = () => { released++; };
    // Paused (flow control) when the program exits: the output still parsed does not resume the exited program.
    pty.data('y'.repeat(1_200_000));
    assert.equal(pty.paused, 2);
    pty.exit({ exitCode: 3 });
    await write(session.term, ''); // Wait for the queued output and its flow-control callback.
    assert.equal(pty.resumed, 1, 'not resumed after its exit');
    assert.deepEqual(session.status, { kind: 'exited', code: 3 });
    assert.equal(released, 1, 'what node-pty keeps of the exited program is freed');
    session.input('q'); session.input('\x1b[97;5u'); await tick(); await tick();
    assert.equal(loader.spawned.length, 1, 'only Enter restarts');
    assert.equal(session.status.kind, 'exited');
    session.input('\r'); await tick();
    assert.equal(loader.spawned.length, 2);
    assert.equal(session.status.kind, 'running');
    assert.equal(session.title, '', 'the title of the last run goes');
    assert.ok(!session.term.buffer.active.getLine(0).translateToString(true).includes('screen'), 'a restart draws on a fresh screen');
    loader.fail = 'File not found: ';
    loader.spawned[1].pty.exit({ exitCode: 0, signal: 9 });
    assert.deepEqual(session.status, { kind: 'exited', code: 0, signal: 9 });
    session.input('\x1b[13u'); await tick();
    assert.equal(session.status.kind, 'failed');
    assert.match(session.status.message, /File not found: prog/);
    loader.fail = undefined;
    session.input('\r'); await tick();
    assert.equal(session.status.kind, 'running');
    // A program holding its screen (synchronized output) is drawn when it lets go, or after a while.
    const live = loader.spawned[2].pty;
    live.data('\x1b[?2026h');
    await until(() => session.holding(), 'holding');
    const before = changes;
    await new Promise((resolve) => setTimeout(resolve, 650));
    assert.equal(session.holding(), false, 'held for at most a while');
    assert.ok(changes > before, 'drawn after the while');
    live.data('\x1b[?2026l');
    session.dispose();
    assert.equal(live.killed, 1);
    assert.equal(loader.spawned[0].pty.killed, 0, 'an exited program is not killed');
    session.input('\r'); session.resize(30, 5); await tick();
    assert.equal(loader.spawned.length, 3, 'nothing starts after dispose');
    {
      const again = fakeLoader();
      const exited = new TerminalSession({ command: 'p', args: [], theme: 'native' }, again.load, () => '.', () => {});
      exited.resize(10, 3); await tick();
      again.spawned[0].pty.exit({ exitCode: 0 });
      exited.dispose();
      exited.input('\r'); await tick(); await tick();
      assert.equal(again.spawned.length, 1, 'Enter after dispose starts nothing');
    }
  }
  {
    // Disposed while node-pty loads: the program never starts.
    const loader = fakeLoader();
    let open; loader.gate = new Promise((resolve) => { open = resolve; });
    const session = new TerminalSession({ command: 'prog', args: [], theme: 'native' }, loader.load, () => '.', () => {});
    session.resize(10, 3);
    session.dispose();
    open(); await tick(); await tick();
    assert.equal(loader.spawned.length, 0);
    // A loader that cannot load node-pty.
    const missing = new TerminalSession({ command: 'prog', args: [], theme: 'native' }, async () => { throw new Error('node-pty is not available (x)'); }, () => '.', () => {});
    missing.resize(10, 3); await tick();
    assert.deepEqual(missing.status, { kind: 'failed', message: 'node-pty is not available (x)' });
    missing.dispose();
  }

  // --- the feature: draws asked for only while shown; programs killed at shutdown and at exit
  {
    const loader = fakeLoader();
    const handlers = new Map();
    const pi = { on(name, fn) { handlers.set(name, [...(handlers.get(name) ?? []), fn]); } };
    let shown = false, renders = 0;
    const state = { version: 0 };
    const env = { state, context: () => ({ cwd: 'C:/cwd' }), requestRender: () => { renders++; }, changed() {}, shows: (id) => shown && id === 'terminal:a', onShownChange() {} };
    const exitListeners = process.listenerCount('exit');
    setupTerminals(pi, env, { a: { command: 'a', args: [], theme: 'pie-boy' }, b: { command: 'b', args: [], theme: 'pie-boy' } }, loader.load);
    assert.equal(process.listenerCount('exit'), exitListeners + 1);
    const a = terminalSession(state, 'a');
    a.resize(10, 3); terminalSession(state, 'b').resize(10, 3); await tick();
    assert.equal(loader.spawned.length, 2);
    assert.equal(loader.spawned[0].options.cwd, 'C:/cwd');
    loader.spawned[0].pty.data('hidden');
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(renders, 0, 'no draw for a panel off screen');
    shown = true;
    // Two outputs in one frame (sent together: a wait between them could take a frame on a busy machine).
    loader.spawned[0].pty.data('shown');
    loader.spawned[0].pty.data('again');
    await until(() => renders > 0, 'a draw for a panel on screen');
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(renders, 1, 'at most one draw per frame');
    // Another instance (after /reload or a session switch) has sessions of its own; its panel draws its own.
    {
      const next = fakeLoader();
      const nextState = { version: 0 };
      const nextHandlers = { on() {} };
      const hooksBefore = process.listeners('exit');
      setupTerminals(nextHandlers, { ...env, state: nextState }, { a: { command: 'a2', args: [], theme: 'pie-boy' } }, next.load);
      const nextHook = process.listeners('exit').find((hook) => !hooksBefore.includes(hook));
      assert.notEqual(terminalSession(nextState, 'a'), terminalSession(state, 'a'));
      registerTerminalPanels({ a: {} });
      const panel = PANELS.get('terminal:a')({ state: nextState, theme: () => theme, focused: () => false, tui: () => undefined, now: () => 0, every: () => 0, redrawAt() {}, cwd: () => '.' });
      renderLayoutFrame(panel.component, 30, 6, () => {}); renderLayoutFrame(panel.component, 30, 6, () => {}); await tick();
      assert.deepEqual(next.spawned.map((s) => s.file), ['a2'], 'the panel of the new instance starts the new instance\'s program');
      terminalSession(nextState, 'a').dispose();
      process.removeListener('exit', nextHook);
    }
    for (const fn of handlers.get('session_shutdown')) fn({ reason: 'new' });
    assert.deepEqual(loader.spawned.map((s) => s.pty.killed), [1, 1]);
    assert.equal(process.listenerCount('exit'), exitListeners, 'the exit hook goes with the instance');
    // Pi exiting without a shutdown kills the programs too.
    const other = fakeLoader();
    const otherState = { version: 0 };
    const hooksBefore = process.listeners('exit');
    setupTerminals(pi, { ...env, state: otherState }, { c: { command: 'c', args: [], theme: 'pie-boy' } }, other.load);
    const otherHook = process.listeners('exit').find((hook) => !hooksBefore.includes(hook));
    terminalSession(otherState, 'c').resize(10, 3); await tick();
    otherHook();
    assert.equal(other.spawned[0].pty.killed, 1);
    assert.equal(process.listenerCount('exit'), exitListeners, 'the exit hook removes itself');
  }

  // --- focus reports across a restart: the new program hears where the panel stands when it asks
  {
    const loader = fakeLoader();
    const session = new TerminalSession({ command: 'prog', args: [], theme: 'pie-boy' }, loader.load, () => 'C:/work', () => {});
    session.resize(40, 10); await tick();
    session.focus(true);
    const first = loader.spawned[0].pty;
    first.data('\x1b[?1004h');
    await until(() => first.writes.at(-1) === '\x1b[I', 'the program hears that the panel has the keys');
    first.exit({ exitCode: 0 });
    await until(() => session.status.kind === 'exited', 'it exits');
    session.focus(false); session.focus(true);
    assert.deepEqual(first.writes, ['\x1b[I'], 'a program that exited hears nothing');
    session.input('\r'); await tick();
    const second = loader.spawned[1].pty;
    assert.deepEqual(second.writes, [], 'the new program did not ask yet');
    second.data('\x1b[?1004h');
    await until(() => second.writes.at(-1) === '\x1b[I', 'asking, the new program hears where the panel stands');
    session.dispose();
  }

  // --- the panels in a real shell: start on first draw, keys, editor border, paste, status rows, shutdown
  await shellIntegration({ load, tui, theme, themes, plain, setupTerminals, registerTerminalPanels, fakeLoader, until, tick, renderLayoutFrame });
}

async function shellIntegration({ load, tui, theme, themes, plain, setupTerminals, registerTerminalPanels, fakeLoader, until, tick, renderLayoutFrame }) {
  const { terminalSession } = await load('features/terminals.ts');
  const terminalSessionOf = (shell, name) => terminalSession(shell.state, name);
  const { createShell } = await load('shell/controller.ts');
  const { setupInput } = await load('shell/input.ts');
  const { buildArrangement } = await load('screen/layout.ts');
  const terminal = { columns: 120, rows: 24, write() {}, hideCursor() {}, showCursor() {}, stop() {} };
  const copied = [];
  // Shaped as Pi's, and given to the editor factory as Pi does: through its Proxy.
  const { screen, ui, editorContainer, chat } = await piScreen(terminal, { copySelection: async (text) => { copied.push(text); return true; } });
  const handlers = new Map();
  const pi = {
    on(event, fn) { handlers.set(event, [...(handlers.get(event) ?? []), fn]); },
    getSettings: () => ({}), registerToolRenderer() {}, registerShortcut(key, spec) { shortcuts.set(key, spec.handler); },
  };
  const shortcuts = new Map();
  let editor;
  const notices = [];
  const ctx = { hasUI: true, mode: 'tui', cwd: 'C:/project', ui: {
    theme,
    notify: (message, type) => notices.push([message, type]),
    onTerminalInput: (fn) => screen.addInputListener(fn),
    getEditorText: () => editor.getText(), setWorkingVisible() {},
    setEditorComponent(factory) {
      if (!factory) { editorContainer.clear(); return; }
      editor = factory(ui, themes.getEditorTheme(), tui.getKeybindings());
      editorContainer.addChild(editor); screen.setFocus(editor);
    },
  } };
  const emit = (name, event = {}) => { for (const fn of handlers.get(name) ?? []) fn(event, ctx); };
  const terminals = { git: { command: 'g', args: [], theme: 'pie-boy' }, sh: { command: 's', args: [], theme: 'native' } };
  registerTerminalPanels(terminals);
  /** Where the shell keeps moved boundaries: records them, and fails with `fail` when it is set. */
  const sizes = { saved: [], fail: undefined, resized(tab, page, parts) {
    sizes.saved.push(...parts.map(({ path, size }) => [tab, page.label, path, size]));
    return sizes.fail ? Promise.reject(new Error(sizes.fail)) : Promise.resolve();
  } };
  const shell = createShell(pi, [
    { label: 'TERM', pages: [{ label: 'CHAT', layout: 'transcript' }, { label: 'BASH', layout: { leftToRight: ['transcript', { panel: 'terminal:sh', size: '50%' }] } }] },
    { label: 'DATA', pages: [{ label: 'GIT', layout: 'terminal:git' }] },
    { label: 'MAP', pages: [{ label: 'SIDE', layout: { leftToRight: ['transcript', { panel: 'terminal:sh', size: '50%' }] } }] },
    { label: 'INV', pages: [{ label: 'TWO', layout: { leftToRight: ['terminal:git', { panel: 'terminal:sh', size: '50%' }] } }] },
    { label: 'STAT', pages: [
      { label: 'BROKEN', layout: { leftToRight: ['transcript', { error: 'NO PANEL: terminal:gone', raw: 'terminal:gone', size: '40%' }] } },
      { label: 'RESPONSIVE', layout: { minWidth: 120, wide: { leftToRight: ['terminal:git', 'terminal:sh'] }, narrow: 'terminal:git' } },
    ] },
  ], undefined, undefined, sizes);
  const loader = fakeLoader();
  setupTerminals(pi, shell.features, terminals, loader.load);
  setupInput(pi, shell);
  emit('session_start');
  // As Pi does, the editor runs extension shortcuts for the keys it gets.
  editor.onExtensionShortcut = (data) => {
    for (const [key, run] of shortcuts) if (tui.matchesKey(data, key)) { run(); return true; }
    return false;
  };
  const frame = () => { screen.renderNow(); return screen.getScreenLines().map(plain); };
  const send = (data) => screen.handleTerminalInput(data);
  const has = (lines, text) => lines.some((l) => l.includes(text));

  frame();
  assert.equal(loader.spawned.length, 0, 'a program starts only when its panel is shown');
  shell.selectTab(1);
  frame();
  assert.ok(has(screen.getScreenLines().map(plain), 'GIT  STARTING'), 'STARTING until the program runs');
  // The first frame of the page has no height yet; the panel asks for the next frame itself.
  await until(() => loader.spawned.length === 1, 'shown, the panel starts its program without another key or frame');
  const git = loader.spawned[0];
  assert.equal(git.file, 'g');
  assert.equal(git.options.cwd, 'C:/project');
  assert.ok(git.options.cols > 2 && git.options.rows > 2);
  git.pty.data('\x1b]0;git title\x07hello from git');
  await until(() => has(frame(), 'hello from git'), 'the program draws in the panel');
  assert.ok(has(frame(), 'GIT  git title'), 'the title rule shows the title the program set');
  // Holding its screen (synchronized output), the program's half-drawn screen is not shown.
  git.pty.data('\x1b[?2026hhalf drawn');
  await until(() => shell.handleFor('terminal:git') && terminalSessionOf(shell, 'git').holding(), 'holding');
  assert.ok(!has(frame(), 'half drawn'), 'the panel keeps its last screen while the program holds it');
  git.pty.data('\x1b[?2026l');
  await until(() => has(frame(), 'half drawn'), 'drawn once the program lets go');
  // No transcript on the page: the terminal has the keys at once, Esc and ctrl+c included.
  assert.equal(shell.focusedId(), 'terminal:git');
  assert.equal(shell.panelMode(), true);
  const border = frame().find((l) => l.includes('GIT') && l.includes('editor'));
  assert.ok(border && !border.includes('panel'), 'the editor border shows only the key back to the editor');
  send('j'); send('\x1b'); send('\x03'); send('\t');
  assert.deepEqual(git.pty.writes.slice(-4), ['j', '\x1b', '\x03', '\t']);
  const count = git.pty.writes.length;
  send('\x1b[97;1:3u');
  assert.equal(git.pty.writes.length, count, 'a key release is not written');
  send('\x1b[200~raw paste\x1b[201~');
  assert.equal(git.pty.writes.at(-1), 'raw paste', 'a paste from the keyboard goes to the terminal');
  editor.handleInput('\x1b[200~pasted\x1b[201~');
  assert.equal(git.pty.writes.at(-1), 'pasted', 'a paste handed to the editor goes to the terminal');
  // Focus reports follow the keys: the panel has them, then the editor, then another page.
  git.pty.data('\x1b[?1004h');
  await until(() => git.pty.writes.at(-1) === '\x1b[I', 'asking for focus reports, the program hears that its panel has the keys');
  shell.setPanelMode(false); frame();
  assert.equal(git.pty.writes.at(-1), '\x1b[O', 'the editor has the keys');
  shell.setPanelMode(true); frame();
  assert.equal(git.pty.writes.at(-1), '\x1b[I');
  screen.setFocus(new tui.Text('a Pi dialog')); frame();
  assert.equal(git.pty.writes.at(-1), '\x1b[O', 'a Pi dialog has the keys');
  screen.setFocus(editor); frame();
  assert.equal(git.pty.writes.at(-1), '\x1b[I');
  shell.selectTab(0);
  assert.equal(git.pty.writes.at(-1), '\x1b[O', 'off screen, the panel does not have the keys');
  shell.selectTab(1); frame();
  assert.equal(git.pty.writes.at(-1), '\x1b[I', 'back on screen with the keys');
  git.pty.data('\x1b[?1004l');
  // The cursor is drawn while the panel has the keys.
  const drawn = () => renderLayoutFrame(shell.handleFor('terminal:git').component, 120, 12, () => {}).lines;
  drawn();
  assert.ok(drawn().some((l) => l.includes(tui.CURSOR_MARKER)), 'the cursor while the panel has the keys');
  shell.setPanelMode(false);
  assert.ok(!drawn().some((l) => l.includes(tui.CURSOR_MARKER)), 'no cursor while the editor has the keys');
  shell.setPanelMode(true);
  git.pty.exit({ exitCode: 2 });
  await until(() => has(frame(), 'EXITED (code 2)'), 'the exit row');
  assert.ok(has(frame(), 'GIT  EXITED'));
  assert.ok(has(frame(), 'hello from git'), 'the last screen stays');
  send('\r'); await tick();
  assert.equal(loader.spawned.length, 2, 'Enter starts it again');
  loader.spawned[1].pty.exit({ exitCode: 0, signal: 9 });
  await until(() => has(frame(), 'EXITED (signal 9)'), 'a program ended by a signal');
  send('\r'); await tick();
  loader.fail = 'command not found: ';
  loader.spawned[2].pty.exit({ exitCode: 0 });
  send('\r'); await tick();
  await until(() => has(frame(), 'FAILED: command not found: g'), 'the failure row');
  loader.fail = undefined;
  // TERM > BASH: the transcript is there, so the editor has the keys until Alt+O.
  shell.selectTab(0); shell.stepPage(1);
  frame(); await tick(); frame(); await tick();
  const sh = loader.spawned.at(-1);
  assert.equal(sh.file, 's');
  assert.equal(shell.panelMode(), false);
  // The mouse. A program that did not ask for it gets none: a drag selects text, the
  // wheel scrolls the panel back (below), and a click selects the panel.
  const mouse = (button, x, y, end = 'M') => send(`\x1b[<${button};${x + 1};${y + 1}${end}`);
  const click = (button, x, y) => { mouse(button, x, y); mouse(button, x, y, 'm'); };
  const at = (text) => { const lines = frame(); const y = lines.findIndex((l) => l.includes(text)); assert.notEqual(y, -1, text); return [lines[y].indexOf(text), y]; };
  let wheels = 0;
  const routeWheel = screen.routeWheel.bind(screen);
  screen.routeWheel = (...args) => { wheels++; return routeWheel(...args); };
  sh.pty.data('SHELL HERE');
  await until(() => has(frame(), 'SHELL HERE'), 'the shell draws');
  let [sx, sy] = at('SHELL HERE');
  mouse(0, sx, sy); mouse(32, sx + 4, sy); mouse(0, sx + 4, sy, 'm');
  await until(() => copied.length === 1, 'a drag selects text');
  assert.equal(copied[0], 'SHELL');
  assert.equal(shell.panelMode(), false, 'a drag is not a click');
  mouse(65, sx, sy);
  assert.equal(wheels, 0, 'the wheel is the panel\'s');
  const [tx, ty] = at('Pi transcript');
  click(0, tx + 1, ty);
  assert.equal(shell.panelMode(), true, 'clicking the transcript gives it the keys');
  send('y');
  assert.equal(editor.getText(), '', 'the editor did not receive a panel key');
  assert.equal(shell.focusedId(), 'transcript');
  [sx, sy] = at('SHELL HERE');
  click(0, sx + 2, sy + 1);
  assert.equal(shell.panelMode(), true, 'a click gives the terminal the keys');
  assert.equal(shell.focusedId(), 'terminal:sh', 'and selects it');
  assert.deepEqual(sh.pty.writes, [], 'the program did not ask for the mouse');
  shell.setPanelMode(false); frame();
  // Asked for: a click selects the panel and goes to the program as a press and a
  // release, with the keys held; so do the wheel and, in any-event tracking, the
  // pointer moving with no button held. A drag still selects text.
  sh.pty.data('\x1b[?1002h\x1b[?1006h');
  await until(() => terminalSessionOf(shell, 'sh').term.modes.mouseTrackingMode === 'drag', 'the program asks for the mouse');
  [sx, sy] = at('SHELL HERE');
  click(0, sx + 2, sy);
  assert.equal(shell.panelMode(), true, 'a click gives the terminal the keys');
  click(4 + 16, sx + 3, sy + 1);
  mouse(64, sx + 2, sy); mouse(65 + 8, sx + 2, sy);
  mouse(35, sx + 1, sy);
  assert.deepEqual(sh.pty.writes, ['\x1b[<0;3;1M', '\x1b[<0;3;1m', '\x1b[<20;4;2M', '\x1b[<20;4;2m', '\x1b[<64;3;1M', '\x1b[<73;3;1M']);
  assert.equal(wheels, 0);
  mouse(0, sx, sy); mouse(32, sx + 4, sy); mouse(0, sx + 4, sy, 'm');
  await until(() => copied.length === 2, 'a drag selects text');
  assert.equal(sh.pty.writes.length, 6, 'nothing of a drag goes to the program');
  sh.pty.data('\x1b[?1003h');
  await until(() => terminalSessionOf(shell, 'sh').term.modes.mouseTrackingMode === 'any', 'the program asks for every move');
  mouse(35, sx + 1, sy);
  assert.equal(sh.pty.writes.at(-1), '\x1b[<35;2;1M');
  // A press of the right button with no release (Pi reads a horizontal scroll to the
  // left so), of no button (to the right), and the right and middle buttons: none goes
  // to the program, and none keeps the next click from going to it.
  sh.pty.writes.length = 0;
  mouse(66, sx + 2, sy); mouse(67, sx + 2, sy); click(2, sx + 2, sy); click(1, sx + 2, sy);
  click(0, sx + 2, sy);
  assert.deepEqual(sh.pty.writes, ['\x1b[<0;3;1M', '\x1b[<0;3;1m']);
  // X10 tracking (mode 9) reports no wheel: the wheel is the panel's.
  sh.pty.data('\x1b[?9h');
  await until(() => terminalSessionOf(shell, 'sh').term.modes.mouseTrackingMode === 'x10', 'the program asks only for presses');
  mouse(65, sx + 2, sy);
  assert.equal(wheels, 0);
  assert.ok(sh.pty.writes.length > 0 && !sh.pty.writes.some((w) => /<6[45];/.test(w)), 'no wheel report');
  sh.pty.writes.length = 0;
  shell.setPanelMode(false); frame();
  send('a');
  assert.deepEqual(sh.pty.writes, [], 'the editor has the keys');
  shortcuts.get('alt+o')();
  assert.equal(shell.focusedId(), 'terminal:sh', 'Alt+O selects the terminal, not the transcript');
  send('b');
  send('\x1bo');
  assert.equal(shell.panelMode(), false, 'Alt+O, typed in the terminal, gives the keys back to the editor');
  assert.ok(!sh.pty.writes.includes('\x1bo'));
  send('\x1bo');
  assert.equal(shell.focusedId(), 'terminal:sh');
  send('\x1bl');
  assert.deepEqual(sh.pty.writes, ['b'], 'the page key is pie-boy\'s');
  assert.equal(shell.visiblePanels().join(), 'transcript', 'Alt+L went to the next page (CHAT)');
  // Who has the keys when a page comes on screen follows from what it shows: the
  // panels on a page without the transcript, the editor on a page with it.
  shell.selectTab(1); frame();
  assert.equal(shell.panelMode(), true, 'DATA > GIT has no transcript');
  assert.equal(shell.focusedId(), 'terminal:git');
  shell.selectTab(2); frame();
  assert.equal(shell.panelMode(), false, 'MAP > SIDE shows the transcript');
  // From there the keys go to the terminal, where work starts, though the transcript comes first;
  // a panel selected on the page is selected again when the page is back.
  shortcuts.get('alt+o')();
  assert.equal(shell.focusedId(), 'terminal:sh');
  const [cx, cy] = at('Pi transcript');
  click(0, cx + 1, cy);
  assert.equal(shell.focusedId(), 'transcript');
  shell.selectTab(1); shell.selectTab(2); frame();
  assert.equal(shell.panelMode(), false);
  shortcuts.get('alt+o')();
  assert.equal(shell.focusedId(), 'transcript', 'the panel last selected on the page');
  // A click selects the panel it is in, not the first of the page.
  shell.selectTab(3); frame();
  const [qx, qy] = at('SHELL HERE');
  shell.focusPanel('terminal:git');
  assert.equal(shell.focusedId(), 'terminal:git');
  click(0, qx + 1, qy + 2);
  assert.equal(shell.focusedId(), 'terminal:sh');
  // A program that is not running (this one failed to start): a click selects its panel too, for Enter to start it.
  assert.ok(has(frame(), 'FAILED'));
  click(0, 5, qy + 2);
  assert.equal(shell.focusedId(), 'terminal:git');
  // Moving a boundary keeps the terminal's new share, which, read again, puts the boundary
  // where it was moved; the other terminal, which had no size, still has none. A size
  // that is not kept is told, and the boundary stays where it was moved.
  const rule = frame()[qy + 2].indexOf('│');
  assert.ok(rule > 0);
  /** Where the rule of TWO's layout is, 120 columns wide, with the second part's size read from `size`. */
  const ruleWith = (size) => {
    const part = { render: (width) => [' '.repeat(width)], invalidate() {} };
    const built = buildArrangement({ leftToRight: ['a', { panel: 'b', size }] }, () => part, () => part, () => theme, { size: () => ({ width: 120, height: 3 }), preview() {} });
    return renderLayoutFrame(built.component, 120, 3, () => {}).lines.map(plain)[0].indexOf('│');
  };
  assert.equal(ruleWith('50%'), rule, 'the layout as written');
  mouse(0, rule, qy + 2); mouse(32, rule - 3, qy + 2); mouse(0, rule - 3, qy + 2, 'm');
  assert.deepEqual(sizes.saved.map(([tab, page, path]) => [tab, page, path]), [['INV', 'TWO', ['leftToRight', 1]]]);
  assert.equal(ruleWith(sizes.saved[0][3]), rule - 3, `${sizes.saved[0][3]} puts the rule where it was moved`);
  assert.equal(frame()[qy + 2].indexOf('│'), rule - 3);
  sizes.fail = 'cannot be written (EACCES)';
  mouse(0, rule - 3, qy + 2); mouse(32, rule - 4, qy + 2); mouse(0, rule - 4, qy + 2, 'm');
  await tick();
  assert.equal(sizes.saved.length, 2);
  assert.deepEqual(sizes.saved[1].slice(0, 3), ['INV', 'TWO', ['leftToRight', 1]]);
  assert.equal(ruleWith(sizes.saved[1][3]), rule - 4, `${sizes.saved[1][3]} puts the rule where it was moved`);
  assert.deepEqual(notices.at(-1), ['pie-boy: the new size is not saved: cannot be written (EACCES)', 'warning']);
  assert.equal(frame()[qy + 2].indexOf('│'), rule - 4);
  // The wheel scrolls back through the lines above the screen of a program that does
  // not take it, the title rule says how far, and a key returns to the bottom.
  shell.selectTab(3);
  sh.pty.data('\r\n' + Array.from({ length: 60 }, (_, i) => `SCROLLED ${i}`).join('\r\n'));
  await until(() => has(frame(), 'SCROLLED 59'), 'the output scrolls');
  assert.ok(!has(frame(), 'SCROLLED 0'));
  // Pi's viewport keys while editing are Pi's, for the transcript: on a page without it they
  // scroll neither a terminal nor the hidden transcript, nor go to a program.
  for (let i = 0; i < 80; i++) chat.addChild(new tui.Text(`CHAT LINE ${i}`));
  shell.selectTab(0); frame();
  assert.equal(shell.visiblePanels().join(), 'transcript');
  assert.ok(has(frame(), 'CHAT LINE 79') && !has(frame(), 'CHAT LINE 0'), 'the transcript shows its end');
  shell.selectTab(3); frame();
  shell.setPanelMode(false);
  frame();
  const writesBeforePage = sh.pty.writes.length;
  for (const key of ['\x1b[5~', '\x1b[5~']) {
    send(key);
    assert.equal(terminalSessionOf(shell, 'sh').scrolledBack(), 0, JSON.stringify(key) + ' scrolls no terminal');
    assert.equal(terminalSessionOf(shell, 'git').scrolledBack(), 0, JSON.stringify(key) + ' scrolls no terminal');
    assert.ok(has(frame(), 'SCROLLED 59'), JSON.stringify(key));
  }
  assert.equal(sh.pty.writes.length, writesBeforePage, 'no key was sent to the program');
  shell.selectTab(0); frame();
  assert.ok(has(frame(), 'CHAT LINE 79') && !has(frame(), 'CHAT LINE 0'), 'the hidden transcript did not move');
  chat.clear(); chat.addChild(new tui.Text('Pi transcript'));
  shell.selectTab(3); frame();
  const [wx, wy] = at('SCROLLED 59');
  for (let i = 0; i < 80; i++) mouse(64, wx + 1, wy);
  let back = frame();
  assert.ok(!has(back, 'SCROLLED 59') && has(back, 'SCROLLED 0'), 'the wheel scrolls back');
  assert.ok(back.some((line) => /SH\b.*↑ \d+/.test(plain(line))), 'the title rule says how far');
  const scrolled = terminalSessionOf(shell, 'sh').scrolledBack();
  assert.ok(scrolled > 0);
  sh.pty.data('\r\nLATER');
  await until(() => terminalSessionOf(shell, 'sh').scrolledBack() === scrolled + 1, 'the output arrives');
  assert.ok(has(frame(), 'SCROLLED 0'), 'output leaves the view where it is');
  click(0, wx + 1, wy);
  assert.equal(shell.focusedId(), 'terminal:sh');
  send('x');
  await until(() => has(frame(), 'LATER'), 'a key returns to the bottom');
  back = frame();
  assert.ok(!back.some((line) => plain(line).includes('↑')), 'the title rule no longer says it');
  // While the program holds its screen (synchronized output), the wheel still scrolls back and shows it.
  sh.pty.data('\x1b[?2026h');
  await until(() => terminalSessionOf(shell, 'sh').holding(), 'holding');
  for (let i = 0; i < 80; i++) mouse(64, wx + 1, wy);
  back = frame();
  assert.ok(has(back, 'SCROLLED 0') && back.some((line) => /↑ \d+/.test(plain(line))), 'scrolled back while held');
  sh.pty.data('\x1b[?2026l');
  send('x');
  await until(() => !frame().some((line) => plain(line).includes('↑')), 'back at the bottom');
  // A full-screen program (the alternate screen) has no lines above it: the wheel does not scroll the panel.
  sh.pty.data('\x1b[?1049hFULL SCREEN');
  await until(() => has(frame(), 'FULL SCREEN'), 'the alternate screen');
  shell.setPanelMode(false);
  frame();
  const alternateWrites = sh.pty.writes.length;
  send('\x1b[5~');
  assert.equal(sh.pty.writes.length, alternateWrites);
  for (let i = 0; i < 10; i++) mouse(64, wx + 1, wy);
  assert.equal(terminalSessionOf(shell, 'sh').scrolledBack(), 0);
  assert.ok(has(frame(), 'FULL SCREEN') && !frame().some((line) => plain(line).includes('↑')));
  sh.pty.data('\x1b[?1049l');
  // A part that cannot be shown shows why in its place; the transcript beside it stays.
  shell.selectTab(4);
  assert.ok(has(frame(), 'NO PANEL: terminal:gone') && has(frame(), 'Pi transcript'));

  // Only the wide layout shows the selected shell. Hiding it takes the keys away,
  // but returning to the wide layout restores the user's choice, not the first panel.
  shell.stepPage(1);
  shell.focusPanel('terminal:sh');
  frame();
  sh.pty.data('\x1b[?1004h');
  await until(() => sh.pty.writes.at(-1) === '\x1b[I', 'the selected shell has focus');
  const beforeResize = sh.pty.writes.length;
  const resize = async columns => {
    terminal.columns = columns;
    process.stdout.emit('resize');
    await tick();
    frame();
    await tick();
  };
  await resize(119);
  assert.deepEqual(shell.visiblePanels(), ['terminal:git']);
  assert.equal(shell.focusedId(), 'terminal:git');
  assert.deepEqual(sh.pty.writes.slice(beforeResize), ['\x1b[O'], 'the hidden shell loses focus');
  await resize(118);
  await resize(120);
  assert.equal(shell.focusedId(), 'terminal:sh', 'temporary absence preserves selection');
  assert.deepEqual(sh.pty.writes.slice(beforeResize), ['\x1b[O', '\x1b[I'], 'one report per focus change');
  emit('session_shutdown', { reason: 'new' });
  assert.equal(sh.pty.killed, 1, 'shutdown kills the running program');
}
