// Fresh process: real index/config/layout/features, fake Pi registration boundary.
// Session callbacks unrelated to the assertion are not run (no TUI, network or model).
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { jiti, load, root } from './support.mjs';

const scenario = process.argv[2];
const handlers = new Map(), shortcuts = [], tools = [];
const pi = {
  on(name, fn) { handlers.set(name, [...(handlers.get(name) ?? []), fn]); },
  registerShortcut(...args) { shortcuts.push(args); },
  registerCommand() {}, registerMarkdownTransformer() {}, registerToolRenderer() {},
  registerTool(tool) { tools.push(tool); },
};
// Observe the real bootstrap call without replacing its renderer implementation.
const artCalls = [];
let restoreArt;
// The shell gets where moved boundaries are kept.
const shellCalls = [];
let restoreShell;
if (scenario === 'default') {
  await load('shell/controller.ts');
  const path = Object.keys(jiti.cache).find(p => p.replaceAll('\\', '/').endsWith('/shell/controller.ts'));
  const exports = jiti.cache[path].exports;
  const original = exports.createShell;
  exports.createShell = (...args) => { shellCalls.push(args); return original(...args); };
  restoreShell = () => { exports.createShell = original; };
}
if (scenario === 'autoNoKitty' || scenario === 'default') {
  await load('panels/status-art.ts');
  const path = Object.keys(jiti.cache).find(p => p.replaceAll('\\', '/').endsWith('/panels/status-art.ts'));
  const exports = jiti.cache[path].exports;
  const original = exports.createStatusArt;
  exports.createStatusArt = (...args) => { artCalls.push(args); return original(...args); };
  restoreArt = () => { exports.createStatusArt = original; };
}
const factory = (await load('index.ts')).default;
try { await factory(pi); }
finally { restoreArt?.(); restoreShell?.(); }
if (scenario === 'default') {
  assert.equal(shellCalls.length, 1);
  assert.equal(typeof shellCalls[0][4]?.resized, 'function', 'the shell gets a size store');
  const prompt = shellCalls[0][1].find((tab) => tab.label === 'INV').pages.find((page) => page.label === 'PROMPT');
  assert.equal(prompt.layout.wide.row[0].size, '40%', 'a built-in layout is shown with the sizes kept for it');
}
if (scenario === 'invalidPrint') {
  // Without a UI, the warning goes to stderr, once.
  const tell = handlers.get('session_start').find(fn => fn.toString().includes('piKeyProblems'));
  const written = [];
  const write = process.stderr.write;
  process.stderr.write = (text) => { written.push(String(text)); return true; };
  try {
    await tell({}, { mode: 'print', hasUI: false, ui: { notify() { throw new Error('no UI'); } } });
    await tell({}, { mode: 'print', hasUI: false, ui: {} });
  } finally { process.stderr.write = write; }
  assert.equal(written.length, 1);
  assert.match(written[0], /^pie-boy: some settings are not used as written\n- .*config\.json: radio\.enabled: must be true or false; the default, true, is used\n$/);
}
if (scenario === 'badPage') {
  // An inner tab naming a panel that is not there is not used, and the first session is told.
  const tell = handlers.get('session_start').find(fn => fn.toString().includes('piKeyProblems'));
  const notes = [];
  await tell({}, { mode: 'print', hasUI: true, ui: { notify: (message) => notes.push(message) } });
  assert.equal(notes.length, 1);
  assert.match(notes[0], /config\.json: pages\[0\]\.layout: no panel "term:none"; shown as NO PANEL/);
}
if (scenario === 'movedKey' || scenario === 'default') {
  // A panel's own keys are checked where the panel is, as the real panels say; the default keys have no problems.
  const tell = handlers.get('session_start').find(fn => fn.toString().includes('piKeyProblems'));
  const notes = [];
  await tell({}, { mode: 'tui', hasUI: true, ui: { notify: (message) => notes.push(message) } });
  if (scenario === 'default') assert.deepEqual(notes, []);
  else {
    assert.equal(notes.length, 1);
    assert.match(notes[0], /config\.json: keybindings: pieBoy\.panel\.down and pieBoy\.models\.toggleScope both use j in modellist \(TERM › M, DATA › MODELS\); only one of them works/);
  }
}
if (scenario === 'invalid') {
  // A setting that is not right does not stop Pi: it keeps its default, and the first
  // session with a UI is told, once.
  const tell = handlers.get('session_start').find(fn => fn.toString().includes('piKeyProblems'));
  const notes = [];
  const ui = { notify: (message, type) => notes.push([message, type]) };
  await tell({}, { mode: 'tui', hasUI: true, ui });
  await tell({}, { mode: 'tui', hasUI: true, ui });
  assert.equal(notes.length, 1);
  assert.equal(notes[0][1], 'warning');
  assert.match(notes[0][0], /^pie-boy: some settings are not used as written\n- .*config\.json: radio\.enabled: must be true or false; the default, true, is used$/);
}
if (scenario === 'autoNoKitty' || scenario === 'default') {
  assert.equal(artCalls.length, 1);
  assert.equal(artCalls[0][1], scenario === 'default');
  const logoPath = Object.keys(jiti.cache).find(p => p.replaceAll('\\', '/').endsWith('/features/logo.ts'));
  const source = jiti.cache[logoPath].exports;
  for (const name of ['logoArt', 'logoPicture', 'logoData', 'logoError', 'logoFrameTime']) {
    assert.equal(artCalls[0][0]?.[name], source[name], `keep the actual image source: ${name}`);
  }
}

// jiti's require cache tracks TS imports, including dynamic imports.
const files = Object.keys(jiti.cache).map(p => p.replaceAll('\\', '/'));
const loaded = path => files.some(p => p.endsWith('/' + path));
const expectLoaded = (paths, yes) => paths.forEach(path => assert.equal(loaded(path), yes, `${scenario}: ${path}, loaded=${loaded(path)}`));
const optional = ['features/terminals.ts', 'panels/terminal.ts', 'state/terminal.ts', 'features/logo.ts', 'panels/status-art.ts', 'pixel-art.ts', 'features/radio.ts', 'panels/radio.ts', 'features/quests.ts', 'panels/quests.ts', 'state/quests.ts'];
if (scenario === 'invalid' || scenario === 'invalidPrint') {
  // radio.enabled was not right: RADIO is on, as by default.
  expectLoaded(['layout.ts', 'features/tools.ts', 'panels/index.ts', 'features/radio.ts', 'panels/radio.ts'], true);
} else {
  expectLoaded(['features/tools.ts', 'state/tools.ts', 'panels/tools.ts', 'panels/status.ts'], true);
  assert.equal(tools.length, 0);
  const todo = join(process.env.PI_CODING_AGENT_DIR, 'pie-boy', 'TODO.md');
  if (scenario === 'off') {
    expectLoaded(optional, false);
    assert.ok(!files.some(p => /imagescript|node-speaker|naudiodon|@discordjs\/opus|@kmamal\/sdl|prism-media|@distube\/ytdl-core/i.test(p)));
    assert.ok(!process.moduleLoadList.some(name => /discordjs|kmamal|opus|sdl/i.test(name)));
    assert.ok(handlers.has('tool_execution_start'));
    assert.ok(!existsSync(todo));
    // Test precisely the disabled-radio callback, not the unrelated TUI bootstrap.
    const cleanup = handlers.get('session_start').find(fn => fn.toString().includes('stopRadio'));
    assert.ok(cleanup, 'disabled RADIO cleanup registered');
    let disposed = 0;
    const symbol = Symbol.for('pie-boy.radio');
    const radio = { dispose() { disposed++; } };
    globalThis[symbol] = radio;
    await cleanup({}, { mode: 'rpc', hasUI: false });
    await cleanup({}, { mode: 'rpc', hasUI: true });
    await cleanup({}, { mode: 'tui', hasUI: false });
    assert.equal(disposed, 0); assert.equal(globalThis[symbol], radio);
    await cleanup({}, { mode: 'tui', hasUI: true });
    assert.equal(disposed, 1); assert.equal(globalThis[symbol], undefined);
  } else if (scenario === 'terminal') {
    expectLoaded(['features/terminals.ts', 'panels/terminal.ts', 'state/terminal.ts', 'state/terminal-keys.ts', 'state/terminal-render.ts'], true);
    // node-pty loads when a terminal panel first starts its program, not with pie-boy.
    assert.ok(!files.some(p => /node_modules\/node-pty\//i.test(p)));
    assert.ok((handlers.get('session_shutdown') ?? []).length > 0); // what shutdown does is tested in terminal.mjs
  } else if (scenario === 'pixel') {
    expectLoaded(['panels/status-art.ts', 'pixel-art.ts'], true);
    expectLoaded(['features/logo.ts', 'features/radio.ts', 'features/quests.ts'], false);
    assert.ok(!files.some(p => /imagescript/i.test(p)));
    assert.ok(!existsSync(todo));
  } else if (scenario === 'autoNoKitty') {
    expectLoaded(['features/logo.ts', 'panels/status-art.ts', 'pixel-art.ts'], true);
    expectLoaded(['features/radio.ts', 'panels/radio.ts', 'features/quests.ts', 'panels/quests.ts', 'state/quests.ts'], false);
    assert.ok(!existsSync(todo));
  } else if (scenario === 'default') {
    expectLoaded(['features/logo.ts', 'panels/status-art.ts', 'pixel-art.ts', 'features/radio.ts', 'panels/radio.ts'], true);
    expectLoaded(['features/quests.ts', 'state/quests.ts', 'panels/quests.ts'], false);
    assert.ok(!existsSync(todo));
  } else if (scenario === 'quest') {
    expectLoaded(['features/quests.ts', 'state/quests.ts', 'panels/quests.ts'], true);
    assert.ok(!existsSync(todo));
    const start = handlers.get('session_start').find(fn => fn.toString().includes('store.initialize'));
    assert.ok(start, 'QUEST initialization callback registered');
    await start({}, { mode: 'rpc', hasUI: false });
    assert.ok(existsSync(todo));
    const results = await Promise.all((handlers.get('before_agent_start') ?? []).map(fn => fn({ systemPrompt: 'BASE' }, {})));
    const prompt = results.find(result => result?.systemPrompt)?.systemPrompt;
    assert.ok(prompt?.startsWith('BASE\n\n'));
    assert.ok(prompt.includes('TODO.md'));
    const { createMarkdownQuestStore } = await load('state/quests.ts');
    assert.equal(prompt, `BASE\n\n${createMarkdownQuestStore(todo).instructions()}`);
    assert.equal(tools.length, 0);
    // Stop quest only; no watcher was created in RPC mode.
    const stop = handlers.get('session_shutdown').find(fn => fn.toString().includes('generation'));
    assert.ok(stop); await stop();
  }
}
