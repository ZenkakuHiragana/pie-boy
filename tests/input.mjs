// Real setupInput and key managers; fake Pi terminal registration and shell operations.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { api, harness, load, theme as piTheme, themes, plain, tui } from './support.mjs';

export default async function () {
  themes.setThemeInstance(piTheme);
  const { setupInput, panelHints } = await load('shell/input.ts');
  const { createKeybindings } = await load('keybindings.ts');
  const keys = createKeybindings({
    'pieBoy.tab.term': ['alt+7', 'alt+8'], 'pieBoy.tab.radio': 'alt+9',
    'pieBoy.tab.next': [], 'pieBoy.panel.down': 'q', 'pieBoy.panel.up': [],
    'pieBoy.panel.activate': ['a', 'b'], 'pieBoy.focus.toggle': 'alt+i',
  });
  const handlers = new Map(), shortcuts = new Map(), calls = [];
  const pi = {
    on(name, fn) { handlers.set(name, fn); },
    registerShortcut(key, spec) { assert.ok(!shortcuts.has(key), key); shortcuts.set(key, spec.handler); },
  };
  let panelMode = true, shown = true, editorFocused = true, typing = false, focus = 'list', menuOpen = false, editor = '', listener, unsubscribed = 0;
  const list = {
    move(n) { calls.push(['move', n]); }, toStart() { calls.push(['start']); }, toEnd() { calls.push(['end']); },
    activate() { calls.push(['activate']); }, scroll(by) { calls.push(['scroll', by(10)]); },
    typing() { return typing; }, cancel() { calls.push(["cancel"]); typing=false; }, key(data) { calls.push(['key', data]); return false; },
  };
  const shell = {
    tabs: [{ label: 'TERM' }, { label: 'STAT' }, { label: 'DATA' }], keys,
    tabsShown: () => shown, editorFocused: () => editorFocused, panelMode: () => panelMode,
    setPanelMode(value) { calls.push(['mode', value]); panelMode = value; },
    focusedId: () => focus, handleFor: () => ({ list }), visiblePanels: () => ['list', 'other'],
    focusPanel(id) { focus = id; calls.push(['focus', id]); },
    editorMenuOpen: () => menuOpen,
    selectTab(n) { calls.push(['tab', n]); }, stepTab(n) { calls.push(['stepTab', n]); },
    stepPage(n) { calls.push(['stepPage', n]); }, toggleMaximized() { calls.push(['max']); },
    requestRender() { calls.push(['render']); }, ignoreTyping() { calls.push(['ignored']); },
  };
  setupInput(pi, shell);
  assert.ok(shortcuts.has('alt+7') && shortcuts.has('alt+8'));
  assert.ok(!shortcuts.has('alt+1') && !shortcuts.has('alt+j') && !shortcuts.has('alt+9'));
  shortcuts.get('alt+8')(); assert.deepEqual(calls.pop(), ['tab', 0]);
  const ui = { onTerminalInput(fn) { listener = fn; return () => { unsubscribed++; }; }, getEditorText: () => editor };
  handlers.get('session_start')({}, { mode: 'rpc', hasUI: true, ui }); assert.equal(listener, undefined);
  handlers.get('session_start')({}, { mode: 'tui', hasUI: true, ui }); assert.ok(listener);
  const send = data => { calls.length = 0; return listener(data); };
  assert.deepEqual(send('q'), { consume: true }); assert.ok(calls.some(c => c[0] === 'move' && c[1] === 1));
  assert.deepEqual(send('j'), { consume: true }); assert.ok(!calls.some(c => c[0] === 'move'));
  for (const key of ['a', 'b']) { assert.deepEqual(send(key), { consume: true }); assert.ok(calls.some(c => c[0] === 'activate')); }
  assert.deepEqual(send('k'), { consume: true }); assert.ok(!calls.some(c => c[0] === 'move'));
  assert.equal(send('\x1b'), undefined); assert.equal(send('\x03'), undefined);
  // Pi's viewport keys act on the panel that has the keys; one that does not scroll
  // takes them and does nothing. The transcript is Pi's to scroll.
  assert.deepEqual(send('\x1b[5~'), { consume: true }); assert.ok(calls.some(c => c[0] === 'scroll'));
  const scrollable = shell.handleFor;
  shell.handleFor = () => ({});
  assert.deepEqual(send('\x1b[5~'), { consume: true }); assert.ok(!calls.some(c => c[0] === 'ignored'), 'nothing to scroll is not stray text');
  shell.handleFor = scrollable;
  focus = 'transcript'; assert.equal(send('\x1b[5~'), undefined); focus = 'list';
  // While the editor has the keys they are Pi's, as its other keys are: Pi scrolls the
  // conversation, or the editor pages its autocomplete menu.
  panelMode = false; assert.equal(send('\x1b[5~'), undefined); assert.ok(!calls.some(c => c[0] === 'scroll'));
  menuOpen = true; assert.equal(send('\x1b[5~'), undefined);
  menuOpen = false;
  panelMode = true;
  typing = true;
  assert.equal(send('\x03'), undefined); assert.ok(!calls.length);
  assert.deepEqual(send('\x1bi'), { consume: true });
  assert.deepEqual(calls[0], ['cancel']); assert.equal(panelMode, false);
  typing = false; panelMode = true;
  assert.equal(send('/'), undefined); assert.equal(panelMode, false);
  panelMode = true; editor = 'existing'; assert.deepEqual(send('/'), { consume: true }); assert.equal(panelMode, true);
  shown = false; assert.equal(send('q'), undefined); shown = true;
  editorFocused = false; assert.equal(send('q'), undefined);
  const theme = () => ({ fg: (_color, text) => text });
  const hint = plain(panelHints(theme, keys));
  assert.ok(hint.includes('q')); assert.ok(!hint.includes('j')); assert.ok(!hint.includes(' up'));
  assert.ok(hint.includes('a/b')); assert.ok(hint.includes('alt+i'));
  handlers.get('session_shutdown')(); assert.equal(unsubscribed, 1);
  // Printable extension shortcuts are not swallowed by the panel text guard.
  shell.keys = createKeybindings({'pieBoy.focus.toggle':'q','pieBoy.tab.term':'v'});
  shortcuts.clear(); setupInput(pi,shell); shown=true; editorFocused=true; panelMode=true; editor='';
  handlers.get('session_start')({}, {mode:'tui',hasUI:true,ui});
  assert.equal(send('q'),undefined); shortcuts.get('q')(); assert.equal(panelMode,false);
  panelMode=true; assert.equal(send('v'),undefined); shortcuts.get('v')(); assert.ok(calls.some(c=>c[0]==='tab'&&c[1]===0));
  assert.ok(!shortcuts.has('alt+o') && !shortcuts.has('alt+1'));
  handlers.get('session_shutdown')();

  // Keys the panels do not use go on to Pi (the editor then drops its own, below),
  // but Pi's exit key on an empty editor, whatever key it is, is not taken as text.
  const global = tui.getKeybindings();
  try {
    tui.setKeybindings(new tui.KeybindingsManager({ ...tui.TUI_KEYBINDINGS, 'app.exit': { defaultKeys: 'ctrl+d' } }, { 'app.exit': 'x' }));
    shell.keys = createKeybindings(); shortcuts.clear(); setupInput(pi, shell);
    handlers.get('session_start')({}, { mode: 'tui', hasUI: true, ui });
    shown = true; editorFocused = true; typing = false; focus = 'list'; panelMode = true;
    editor = 'draft';
    assert.equal(send('\x7f'), undefined);
    assert.deepEqual(send('x'), { consume: true }); assert.ok(calls.some(c => c[0] === 'ignored'), 'exit key as text with a draft');
    editor = '';
    assert.equal(send('x'), undefined, 'exit key on an empty editor goes to Pi');
    assert.deepEqual(send('y'), { consume: true });
    handlers.get('session_shutdown')();
  } finally { tui.setKeybindings(global); }

  // A key the panel uses is the panel's: the default d arms removing a station,
  // and a second d removes it.
  const { setupRadio, radioData } = await load('features/radio.ts');
  await load('panels/radio.ts');
  const { PANELS } = await load('panels/registry.ts');
  assert.ok(process.env.PI_SCRATCHPAD, 'PI_SCRATCHPAD is required');
  const agent = mkdtempSync(join(process.env.PI_SCRATCHPAD, 'pie-boy-input-'));
  mkdirSync(join(agent, 'pie-boy'));
  writeFileSync(join(agent, 'pie-boy', 'radio.json'), '[{"name":"ONE","playlist":"PL1"}]\n');
  const savedAgent = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agent;
  const radioHandlers = new Map();
  const { panelEnv } = await harness();
  try {
    setupRadio({ on: (name, fn) => radioHandlers.set(name, fn) }, {
      state: panelEnv.state, context: () => undefined, requestRender() {}, changed: (d) => { d.version++; }, shows: () => false, onShownChange() {},
    });
    radioHandlers.get('session_start')({ reason: 'startup' }, { mode: 'tui', hasUI: true });
    assert.equal(radioData(panelEnv.state).stations.length, 1);
    const station = PANELS.get('stations')({ ...panelEnv, focusPanel: () => {}, tui: () => undefined, renderersFor: () => undefined });
    shell.keys = createKeybindings(); shortcuts.clear(); setupInput(pi, shell);
    handlers.get('session_start')({}, { mode: 'tui', hasUI: true, ui });
    shell.handleFor = () => station;
    panelMode = true; editor = 'draft';
    assert.equal(send('\x1b[3~'), undefined, 'Delete is not the stations\' (Pi\'s editor drops it)');
    assert.deepEqual(send('d'), { consume: true });
    assert.ok(!calls.some(c => c[0] === 'ignored'), 'the stations take d');
    assert.equal(radioData(panelEnv.state).stations.length, 1, 'the first d only arms');
    assert.deepEqual(send('d'), { consume: true });
    assert.equal(radioData(panelEnv.state).stations.length, 0, 'the second d removes');
    handlers.get('session_shutdown')();
  } finally {
    radioHandlers.get('session_shutdown')?.({ reason: 'quit' });
    if (savedAgent === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = savedAgent;
    rmSync(agent, { recursive: true, force: true });
  }

  // While the panels have the keys, the editor does only what Pi's shortcuts do. Keys go
  // through setupInput's raw listener, then to the editor when Pi gets them. Pi's
  // keybindings as on Windows (follow-up ctrl+q), with Pi's actions and an extension
  // shortcut registered on the editor as Pi registers them.
  const { pieBoyEditor } = await load('shell/editor.ts');
  const piKeys = () => new tui.KeybindingsManager({
    ...tui.TUI_KEYBINDINGS,
    'app.interrupt': { defaultKeys: 'escape' }, 'app.clear': { defaultKeys: 'ctrl+c' }, 'app.exit': { defaultKeys: 'ctrl+d' },
    'app.model.select': { defaultKeys: 'ctrl+l' }, 'app.message.followUp': { defaultKeys: 'ctrl+q' },
    'app.message.dequeue': { defaultKeys: 'alt+q' }, 'app.clipboard.pasteImage': { defaultKeys: ['alt+v', 'ctrl+v'] },
  });
  const editorCalls = [];
  let editorPanelMode = true, piEditor, rawInput;
  const panelList = { key: () => false, activate() { editorCalls.push('activate'); }, move() {}, toStart() {}, toEnd() {} };
  const editorShell = {
    tabs: [], keys: createKeybindings(), theme: () => piTheme, state: {}, now: () => 0, every: () => 0, typingIgnored: () => false,
    tabsShown: () => true, editorFocused: () => true, panelMode: () => editorPanelMode, setPanelMode(value) { editorPanelMode = value; },
    focusedId: () => 'panel', handleFor: () => ({ list: panelList }), visiblePanels: () => ['panel'],
    editorMenuOpen: () => false, focusPanel() {}, selectTab() {}, stepTab() {}, stepPage() {}, toggleMaximized() {},
    ignoreTyping() { editorCalls.push('ignored'); }, requestRender() {},
  };
  const editorHandlers = new Map();
  setupInput({ on: (name, fn) => editorHandlers.set(name, fn), registerShortcut() {} }, editorShell);
  editorHandlers.get('session_start')({}, { mode: 'tui', hasUI: true, ui: {
    onTerminalInput(fn) { rawInput = fn; return () => {}; }, getEditorText: () => piEditor.getText(),
  } });
  try {
    const piKeybindings = piKeys();
    tui.setKeybindings(piKeybindings);
    const screen = { requestRender() {}, terminal: { rows: 40, columns: 100 } };
    piEditor = pieBoyEditor(editorShell, () => {}, screen, themes.getEditorTheme(), piKeybindings);
    for (const action of ['app.clear', 'app.model.select', 'app.message.followUp', 'app.message.dequeue']) piEditor.onAction(action, () => editorCalls.push(action));
    piEditor.onEscape = () => editorCalls.push('escape');
    piEditor.onCtrlD = () => editorCalls.push('exit');
    piEditor.onPasteImage = () => editorCalls.push('paste image');
    piEditor.onExtensionShortcut = (data) => { if (data !== '\x07') return false; editorCalls.push('extension'); return true; };
    const press = (data) => {
      editorCalls.length = 0;
      if (!rawInput(data)?.consume) piEditor.handleInput(data);
      return [...editorCalls];
    };
    piEditor.setText('draft');
    for (const [data, label] of [
      ['\x7f', 'backspace'], ['\x1b[3~', 'delete'], ['\x04', 'ctrl+d with a draft'], ['\x17', 'ctrl+w'], ['\x0b', 'ctrl+k'],
      ['\x19', 'ctrl+y'], ['\x1b[13;2u', 'shift+enter'], ['\x1b\r', 'alt+enter (a new line on Windows)'],
      ['\x1b[13;2~', 'shift+enter (xterm)'], ['\x1b[3;2~', 'shift+delete'], ['\x1b[127;2u', 'shift+backspace'],
      ['\x1b[D', 'left'], ['\x11', 'ctrl+q follow-up'], ['\x1bq', 'alt+q dequeue'], ['\x16', 'ctrl+v paste image'], ['a', 'a letter'],
    ]) {
      assert.deepEqual(press(data), ['ignored'], label + ' is dropped and blinks ALT+O TO TYPE');
      assert.equal(piEditor.getText(), 'draft', label + ' leaves the draft');
      assert.equal(editorPanelMode, true, label + ' leaves the panels the keys');
    }
    assert.deepEqual(press('\r'), ['activate'], 'enter is the panel\'s');
    assert.deepEqual(press('\x0c'), ['app.model.select']);
    assert.deepEqual(press('\x03'), ['app.clear']);
    assert.deepEqual(press('\x1b'), ['escape']);
    assert.deepEqual(press('\x07'), ['extension']);
    // With an autocomplete menu open, Pi would close it with Esc rather than interrupt.
    piEditor.isShowingAutocomplete = () => true;
    assert.deepEqual(press('\x1b'), ['ignored']);
    delete piEditor.isShowingAutocomplete;
    piEditor.setText('');
    assert.deepEqual(press('\x04'), ['exit'], 'ctrl+d exits on an empty draft');
    assert.deepEqual(press('\x7f'), ['ignored']);
    // Compare with Pi itself: whitespace is still a draft, not permission to exit.
    const standard = new api.CustomEditor(screen, themes.getEditorTheme(), piKeybindings);
    for (const draft of ['', ' ', '　']) {
      let exited = false;
      standard.onCtrlD = () => { exited = true; };
      standard.setText(draft);
      standard.handleInput('\x04');
      piEditor.setText(draft);
      const label = 'Ctrl+D with ' + JSON.stringify(draft);
      assert.equal(exited, draft === '', 'Pi: ' + label);
      assert.equal(press('\x04').includes('exit'), exited, 'panel must agree with Pi: ' + label);
      assert.equal(piEditor.getText(), draft, 'panel preserves the draft: ' + label);
    }
    // The user's keybindings, changed as Pi changes them: Pi's actions are found by name.
    piKeybindings.setUserBindings({ 'app.model.select': 'ctrl+o', 'app.message.followUp': 'ctrl+t' });
    piEditor.setText('draft');
    assert.deepEqual(press('\x0f'), ['app.model.select']);
    assert.deepEqual(press('\x0c'), ['ignored'], 'ctrl+l, no longer bound, is dropped');
    assert.deepEqual(press('\x14'), ['ignored'], 'the rebound follow-up is dropped');
    assert.equal(piEditor.getText(), 'draft');
    // A key bound to Pi's action and to something on the draft runs the action only:
    // Pi itself would take it for the history or an image paste first.
    piEditor.addToHistory('old prompt');
    piKeybindings.setUserBindings({ 'tui.editor.historyPrevious': 'ctrl+l' });
    assert.deepEqual(press('\x0c'), ['app.model.select']);
    piKeybindings.setUserBindings({ 'app.model.select': 'ctrl+v' });
    assert.deepEqual(press('\x16'), ['app.model.select']);
    assert.equal(piEditor.getText(), 'draft');
    // The exit key, rebound to a key nothing else has, to one Pi's other action has,
    // or to a letter: dropped with a draft, exits without one.
    for (const [key, data] of [['f5', '\x1b[15~'], ['ctrl+l', '\x0c'], ['x', 'x']]) {
      piKeybindings.setUserBindings({ 'app.exit': key });
      piEditor.setText('draft');
      assert.deepEqual(press(data), ['ignored'], key + ' with a draft');
      piEditor.setText('');
      assert.deepEqual(press(data), ['exit'], key + ' on an empty draft');
    }
    piEditor.setText('draft');
    piKeybindings.setUserBindings({});
    // A paste handed to the editor itself (not through the raw input) goes where a
    // paste from the keyboard goes: nowhere, or into the panel's field being typed into.
    const paste = '\x1b[200~ pasted\x1b[201~';
    assert.deepEqual(press(paste), ['ignored'], 'a paste from the keyboard is dropped');
    editorCalls.length = 0;
    piEditor.handleInput(paste);
    assert.deepEqual(editorCalls, ['ignored']);
    assert.equal(piEditor.getText(), 'draft'); assert.equal(editorPanelMode, true);
    panelList.typing = () => true;
    panelList.key = (data) => { editorCalls.push(['field', data]); return true; };
    editorCalls.length = 0;
    piEditor.handleInput(paste);
    assert.deepEqual(editorCalls, [['field', paste]]);
    assert.equal(piEditor.getText(), 'draft'); assert.equal(editorPanelMode, true);
    delete panelList.typing; panelList.key = () => false;
    editorPanelMode = false;
    piEditor.handleInput(paste);
    assert.equal(piEditor.getText(), 'draft pasted');
    // With the keys, the editor takes its own.
    press('\x7f');
    assert.equal(piEditor.getText(), 'draft paste');
  } finally {
    editorHandlers.get('session_shutdown')();
    tui.setKeybindings(global);
  }
}
