// Terminal panels: config, pages, key encoding, colours, the session's life and key routing.
// A fake pty stands for node-pty; the emulator is the real @xterm/headless.
import assert from 'node:assert/strict';
import { load, theme, themes, plain, tui } from './support.mjs';

const write = (term, data) => new Promise((resolve) => term.write(data, resolve));
const tick = () => new Promise((resolve) => setImmediate(resolve));
const until = async (condition, what) => {
  for (let i = 0; i < 200 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(condition(), what);
};

export default async function () {
  themes.setThemeInstance(theme);
  const { parseConfig, DEFAULT_CONFIG } = await load('config.ts');
  const { encodeKey } = await load('state/terminal-keys.ts');
  const { renderRow, nearestAnsi } = await load('state/terminal-render.ts');
  const { TerminalSession, resolveCommand } = await load('state/terminal.ts');
  const { registerTerminalPanels } = await load('panels/terminal.ts');
  const { createTabs } = await load('layout.ts');
  const { PANELS } = await load('panels/registry.ts');
  await load('panels/index.ts'); // the built-in panels a layout names

  // --- config
  assert.deepEqual(DEFAULT_CONFIG.terminals, {});
  assert.deepEqual(DEFAULT_CONFIG.pages, []);
  const config = parseConfig({
    terminals: { lazygit: { command: 'lazygit' }, bash: { command: 'bash', args: ['-l'], theme: 'native' } },
    pages: [
      { tab: 'DATA', label: 'GIT', layout: 'term:lazygit' },
      { tab: 'DATA', label: 'DOCKER', layout: { panel: 'term:bash' } },
      { tab: 'TERM', label: 'BASH', layout: { minWidth: 160, wide: { row: ['transcript', { panel: 'term:bash', size: '45%' }] }, narrow: 'term:bash' } },
    ],
  });
  assert.deepEqual(config.terminals, { lazygit: { command: 'lazygit', args: [], theme: 'pie-boy' }, bash: { command: 'bash', args: ['-l'], theme: 'native' } });
  assert.equal(config.pages.length, 3);
  for (const [bad, pattern] of [
    [{ terminals: { 'bad name': { command: 'x' } } }, /terminals\.bad name/],
    [{ terminals: { _x: { command: 'x' } } }, /terminals\._x/],
    [{ terminals: { x: {} } }, /terminals\.x\.command/],
    [{ terminals: { x: { command: '' } } }, /terminals\.x\.command/],
    [{ terminals: { x: { command: 'x', args: 'y' } } }, /terminals\.x\.args/],
    [{ terminals: { x: { command: 'x', args: [1] } } }, /terminals\.x\.args/],
    [{ terminals: { x: { command: 'x', theme: 'dark' } } }, /terminals\.x\.theme/],
    [{ terminals: { x: { command: 'x', cwd: '.' } } }, /terminals\.x\.cwd/],
    [{ terminals: [] }, /terminals/],
    [{ pages: {} }, /pages must be an array/],
    [{ pages: [{ tab: 'DATA', label: 'X' }] }, /pages\[0\]\.layout/],
    [{ pages: [{ tab: 'DATA', label: '', layout: 'git' }] }, /pages\[0\]\.label/],
    [{ pages: [{ tab: 'DATA', label: 'X', layout: 'git', extra: 1 }] }, /pages\[0\]\.extra/],
    [{ pages: [{ tab: 'DATA', label: 'X', layout: { row: [] } }] }, /pages\[0\]\.layout\.row/],
    [{ pages: [{ tab: 'DATA', label: 'X', layout: { panel: 'git', size: 30 } }] }, /size/],
    [{ pages: [{ tab: 'DATA', label: 'X', layout: { minWidth: 0, wide: 'git', narrow: 'git' } }] }, /minWidth/],
    [{ pages: [{ tab: 'DATA', label: 'X', layout: { row: ['git'], column: ['git'] } }] }, /column/],
  ]) assert.throws(() => parseConfig(bad), pattern, JSON.stringify(bad));

  // --- pages: replace, append, errors
  registerTerminalPanels(config.terminals);
  registerTerminalPanels(config.terminals); // an earlier instance's registration stays
  assert.ok(PANELS.has('term:lazygit') && PANELS.has('term:bash'));
  const tabs = createTabs(config);
  const data = tabs.find((tab) => tab.label === 'DATA');
  assert.deepEqual(data.pages.map((page) => page.label), ['GIT', 'MODELS', 'EXTENSIONS', 'DOCKER']);
  assert.equal(data.pages[0].layout, 'term:lazygit');
  assert.equal(data.pages[0].primary, undefined);
  const term = tabs.find((tab) => tab.label === 'TERM');
  assert.deepEqual(term.pages.map((page) => page.label), ['CHAT', 'LOG', 'BASH']);
  assert.deepEqual(createTabs(parseConfig({})).map((tab) => tab.pages.map((page) => page.label)), createTabs(DEFAULT_CONFIG).map((tab) => tab.pages.map((page) => page.label)));
  assert.throws(() => createTabs(parseConfig({ radio: { enabled: false }, pages: [{ tab: 'RADIO', label: 'X', layout: 'git' }] })), /pages\[0\]\.tab: no tab "RADIO"/);
  assert.throws(() => createTabs(parseConfig({ pages: [{ tab: 'DATA', label: 'X', layout: { row: ['git', { panel: 'term:nope', size: '30%' }] } }] })), /unknown panel "term:nope"/);
  assert.throws(() => createTabs(parseConfig({ pages: [{ tab: 'DATA', label: 'X', layout: { minWidth: 100, wide: 'git', narrow: 'gitt' } }] })), /unknown panel "gitt"/);
  // Built-in panels can be rearranged with the same grammar.
  assert.equal(createTabs(parseConfig({ pages: [{ tab: 'MAP', label: 'TREE', layout: 'tree' }] })).find((tab) => tab.label === 'MAP').pages[0].layout, 'tree');

  // --- keys
  const legacy = { applicationCursorKeys: false, bracketedPaste: false, kittyFlags: 0 };
  const app = { ...legacy, applicationCursorKeys: true };
  const keyCases = [
    ['a', 'a'], ['日本', '日本'], ['\x1b[97:65;2u', 'A'], ['\x1b[228u', 'ä'],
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
  assert.equal(encodeKey('\x1b[200~hi\x1b[201~', legacy), 'hi');
  assert.equal(encodeKey('\x1b[200~hi\x1b[201~', { ...legacy, bracketedPaste: true }), '\x1b[200~hi\x1b[201~');
  const kitty = { ...legacy, kittyFlags: 1 };
  for (const [input, expected] of [
    ['a', 'a'], ['\x1b[27u', '\x1b[27u'], ['\x1b[99;5u', '\x1b[99;5u'], ['\x1b[97;4u', '\x1b[97;4u'], ['\r', '\r'], ['\x1b[13;5u', '\x1b[13;5u'],
    ['\x1b[9;2u', '\x1b[9;2u'], ['\x1b[A', '\x1b[A'], ['\x1b[1;5A', '\x1b[1;5A'], ['\x1b[107;9u', '\x1b[107;9u'], ['\x1b[49;5u', '\x1b[49;5u'],
  ]) assert.equal(encodeKey(input, kitty), expected, 'kitty ' + JSON.stringify(input));
  const all = { ...legacy, kittyFlags: 1 | 8 };
  assert.equal(encodeKey('a', all), '\x1b[97u');
  assert.equal(encodeKey('\r', all), '\x1b[13u');
  assert.equal(encodeKey('\x1b[A', { ...all, applicationCursorKeys: true }), '\x1b[A');

  // --- colours
  const xterm = await import('@xterm/headless');
  const Terminal = xterm.Terminal ?? xterm.default.Terminal;
  const screen = new Terminal({ cols: 12, rows: 3, allowProposedApi: true });
  await write(screen, '\x1b[31mR\x1b[44mB\x1b[0m\x1b[38;2;250;10;10mT\x1b[38;5;46mG\x1b[0m d\x1b[40mk\x1b[0m\x1b[1;7mI\x1b[0m日x');
  const line = screen.buffer.active.getLine(0);
  const pie = renderRow(line, 12, 'pie-boy', theme);
  assert.equal(plain(pie), 'RBTG dkI日x ');
  assert.ok(pie.includes(theme.getFgAnsi('error') + 'R'), 'red is error');
  assert.ok(pie.includes(theme.getBgAnsi('selectedBg')), 'blue background is selectedBg');
  assert.ok(pie.includes(theme.getFgAnsi('success') + 'G'), '256-colour green is success');
  assert.ok(!pie.includes('\x1b[31m') && !pie.includes('\x1b[44m') && !pie.includes('38;5;46'));
  assert.ok(/\x1b\[1m\x1b\[7mI/.test(pie));
  const native = renderRow(line, 12, 'native', theme);
  assert.equal(plain(native), plain(pie));
  assert.ok(native.includes('\x1b[31mR') && native.includes('\x1b[44m') && native.includes('\x1b[38;2;250;10;10m') && native.includes('\x1b[38;5;46m') && native.includes('\x1b[40m'));
  assert.equal(nearestAnsi(0xfa0a0a), 9);
  assert.equal(nearestAnsi(0x000000), 0);
  const cursor = renderRow(line, 12, 'native', theme, 1);
  assert.ok(cursor.includes(tui.CURSOR_MARKER + 'B'));
  assert.equal(plain(renderRow(undefined, 4, 'pie-boy', theme)), '    ');

  // --- Windows: a bare name is looked up on PATH with PATHEXT; elsewhere it goes to node-pty as it is
  {
    const { mkdtempSync, writeFileSync, mkdirSync, rmSync } = await import('node:fs');
    const { join, delimiter } = await import('node:path');
    const dir = mkdtempSync(join(process.env.PI_SCRATCHPAD, 'term-path-'));
    try {
      mkdirSync(join(dir, 'a')); mkdirSync(join(dir, 'b')); mkdirSync(join(dir, 'b', 'tool.exe'), { recursive: true });
      writeFileSync(join(dir, 'b', 'tool.cmd'), ''); writeFileSync(join(dir, 'a', 'other.exe'), '');
      const env = { Path: [join(dir, 'a'), join(dir, 'b')].join(delimiter), PATHEXT: '.COM;.EXE;.CMD' };
      assert.equal(resolveCommand('tool', env, 'win32').toLowerCase(), join(dir, 'b', 'tool.cmd').toLowerCase(), 'a directory named tool.exe is not the program');
      assert.equal(resolveCommand('other', env, 'win32').toLowerCase(), join(dir, 'a', 'other.exe').toLowerCase());
      assert.equal(resolveCommand('other.exe', env, 'win32'), join(dir, 'a', 'other.exe'));
      assert.throws(() => resolveCommand('none', env, 'win32'), /command not found: none/);
      assert.equal(resolveCommand('C:/x/y.exe', env, 'win32'), 'C:/x/y.exe');
      assert.equal(resolveCommand('.\\y', env, 'win32'), '.\\y');
      assert.equal(resolveCommand('none', env, 'linux'), 'none');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }

  // --- the session's life, with a fake pty
  const spawned = [];
  const fakePty = () => {
    const pty = { pid: process.pid, data: undefined, exit: undefined, writes: [], sizes: [], killed: 0,
      onData(fn) { pty.data = fn; return { dispose() { pty.data = undefined; } }; },
      onExit(fn) { pty.exit = fn; return { dispose() { pty.exit = undefined; } }; },
      write(d) { pty.writes.push(d); }, resize(c, r) { pty.sizes.push([c, r]); }, kill() { pty.killed++; } };
    return pty;
  };
  let failSpawn = false;
  const loader = async () => (file, args, options) => {
    if (failSpawn) throw new Error('File not found: ' + file);
    const pty = fakePty(); spawned.push({ file, args, options, pty }); return pty;
  };
  let changes = 0;
  const session = new TerminalSession({ command: 'prog', args: ['-x'], theme: 'pie-boy' }, loader, () => 'C:/work', () => { changes++; });
  assert.equal(session.status.kind, 'idle');
  session.resize(0, 10); await tick();
  assert.equal(spawned.length, 0, 'no size, no start');
  session.resize(40, 10); await tick();
  assert.equal(spawned.length, 1);
  assert.equal(session.status.kind, 'running');
  assert.deepEqual([spawned[0].file, spawned[0].args, spawned[0].options.cols, spawned[0].options.rows, spawned[0].options.cwd], ['prog', ['-x'], 40, 10, 'C:/work']);
  const pty = spawned[0].pty;
  pty.data('\x1b]0;hello\x07\x1b[?1h\x1b[?2004hscreen');
  await until(() => session.title === 'hello', 'the title the program set');
  assert.ok(changes > 0);
  session.input('\x1b[A'); session.input('\x1b[99;5u'); session.input('\x1b[200~p\x1b[201~'); session.input('\x1b[107;9u');
  assert.deepEqual(pty.writes, ['\x1bOA', '\x03', '\x1b[200~p\x1b[201~']);
  pty.data('\x1b[6n');
  await until(() => pty.writes.some((w) => /^\x1b\[\d+;\d+R$/.test(w)), 'the emulator answers the program');
  session.resize(50, 12);
  assert.deepEqual(pty.sizes, [[50, 12]]);
  pty.exit({ exitCode: 3 });
  assert.deepEqual(session.status, { kind: 'exited', code: 3 });
  session.input('q');
  assert.equal(spawned.length, 1, 'only Enter restarts');
  session.input('\r'); await tick();
  assert.equal(spawned.length, 2);
  assert.equal(session.status.kind, 'running');
  failSpawn = true;
  spawned[1].pty.exit({ exitCode: 0 });
  session.input('\x1b[13u'); await tick();
  assert.equal(session.status.kind, 'failed');
  assert.match(session.status.message, /File not found: prog/);
  failSpawn = false;
  session.input('\r'); await tick();
  assert.equal(session.status.kind, 'running');
  session.dispose();
  assert.equal(spawned[2].pty.killed, 1);
  assert.equal(spawned[0].pty.killed, 0, 'an exited program is not killed');
  session.input('\r'); session.resize(30, 5); await tick();
  assert.equal(spawned.length, 3, 'nothing starts after dispose');
  // A loader that cannot load node-pty.
  const missing = new TerminalSession({ command: 'prog', args: [], theme: 'native' }, async () => { throw new Error('node-pty is not available (x)'); }, () => '.', () => {});
  missing.resize(10, 3); await tick();
  assert.deepEqual(missing.status, { kind: 'failed', message: 'node-pty is not available (x)' });
  missing.dispose();

  // --- key routing: a selected terminal panel takes every key but pie-boy's tab keys and the focus key
  const { setupInput } = await load('shell/input.ts');
  const { createKeybindings } = await load('keybindings.ts');
  const keys = createKeybindings();
  const handlers = new Map(), shortcuts = new Map(), got = [];
  const pi = { on(name, fn) { handlers.set(name, fn); }, registerShortcut(key, spec) { shortcuts.set(key, spec.handler); } };
  let panelMode = true, listener;
  const shell = {
    tabs: [{ label: 'TERM' }, { label: 'DATA' }], keys,
    tabsShown: () => true, editorFocused: () => true, panelMode: () => panelMode,
    setPanelMode(value) { panelMode = value; }, focusedId: () => 'term:x', handleFor: () => ({ terminal: { input: (d) => got.push(d) } }),
    visiblePanels: () => ['term:x'], focusPanel() {}, primaryPanel: () => 'term:x', editorMenuOpen: () => false,
    selectTab() {}, stepTab() {}, stepPage() {}, toggleMaximized() {}, requestRender() {}, ignoreTyping() {},
  };
  setupInput(pi, shell);
  handlers.get('session_start')({}, { mode: 'tui', hasUI: true, ui: { onTerminalInput(fn) { listener = fn; return () => {}; }, getEditorText: () => '' } });
  for (const data of ['\x1b', '\x1b[27u', '\x03', '\x1b[99;5u', '\t', 'j', 'z', '\r', '\x1b[5~', '/', '\x1b[200~x\x1b[201~']) {
    got.length = 0;
    assert.deepEqual(listener(data), { consume: true }, JSON.stringify(data));
    assert.deepEqual(got, [data]);
  }
  for (const data of ['\x1bl', '\x1bh', '\x1bj', '\x1bk', '\x1b1', '\x1b4', '\x1bo', '\x1b[111;3u']) {
    got.length = 0;
    assert.equal(listener(data), undefined, JSON.stringify(data));
    assert.deepEqual(got, []);
  }
  got.length = 0;
  assert.equal(listener('\x1b[97;1:3u'), undefined, 'a key release is not written');
  assert.deepEqual(got, []);
  shortcuts.get('alt+o')();
  assert.equal(panelMode, false);
  got.length = 0;
  listener('a');
  assert.deepEqual(got, [], 'the editor has the keys again');
}






