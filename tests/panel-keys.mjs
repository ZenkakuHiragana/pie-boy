import assert from 'node:assert/strict';
import { harness, load, plain, renderLayoutFrame, theme, themes, tui } from './support.mjs';

export default async function panelKeys() {
  themes.setThemeInstance(theme);
  for (const path of ['panels/radio.ts', 'panels/models.ts', 'panels/tree.ts', 'panels/inv.ts', 'panels/status.ts']) await load(path);
  const { PANELS } = await load('panels/registry.ts');
  const { createKeybindings } = await load('keybindings.ts');
  const h = await harness();
  const base = { ...h.panelEnv, focusPanel: () => {}, tui: () => undefined, renderersFor: () => undefined };
  const make = (id, keys) => PANELS.get(id)({ ...base, ...(keys ? { keys } : {}) });
  const frame = (p, height = 20) => {
    renderLayoutFrame(p.component, 100, height, () => {});
    return renderLayoutFrame(p.component, 100, height, () => {}).lines.map(plain).join('\n');
  };
  const defaults = make('modellist');
  assert.match(defaults.title(), /s: scoped/);
  assert.equal(defaults.list.key('s'), true);
  const custom = createKeybindings({
    'pieBoy.models.toggleScope': 'u', 'pieBoy.radio.next': 'r', 'pieBoy.radio.volumeUp': [],
    'pieBoy.radio.volumeDown': 'v', 'pieBoy.radio.deleteStation': 'd', 'pieBoy.radio.addPlaylist': [],
    'pieBoy.field.cancel': 'ctrl+q', 'pieBoy.tree.help': 'h', 'pieBoy.tree.previousBranch': 'p',
    'pieBoy.tree.nextBranch': [], 'pieBoy.tree.here': 'b', 'pieBoy.panel.activate': 'ctrl+x',
    'pieBoy.context.previous': 'p', 'pieBoy.context.next': [],
  });
  const model = make('modellist', custom);
  assert.match(model.title(), /u: scoped/);
  assert.equal(model.list.key('s'), false);
  assert.equal(model.list.key('u'), true);
  let player = frame(make('nowplaying', custom), 25);
  assert.match(player, /CTRL\+X OR CLICK A STATION TO TUNE IN/);
  assert.match(player, /r next/);
  assert.match(player, /v volume down/);
  assert.doesNotMatch(player, /volume up/);
  const station = make('stations', custom);
  assert.match(station.title(), /D ×2/);
  assert.equal(station.list.key('n'), false);
  assert.equal(station.list.key('r'), true);
  assert.equal(station.list.key('+'), false);
  assert.equal(station.list.key('v'), true);
  assert.equal(station.list.key('\x1b[3~'), false);
  assert.equal(station.list.key('d'), true);
  const disabled = createKeybindings({ 'pieBoy.radio.deleteStation': [], 'pieBoy.panel.activate': [], 'pieBoy.models.toggleScope': [] });
  assert.doesNotMatch(make('stations', disabled).title(), /remove/i);
  player = frame(make('nowplaying', disabled), 25);
  assert.match(player, /CLICK A STATION TO TUNE IN/);
  assert.doesNotMatch(player, /ENTER OR CLICK/);
  assert.doesNotMatch(make('modellist', disabled).title(), /scoped/i);
  const tree = make('tree', custom);
  assert.equal(tree.list.key('?'), false);
  assert.equal(tree.list.key('h'), true);
  let text = frame(tree);
  assert.match(text, /p\s+previous fork/);
  assert.doesNotMatch(text, /next fork/);
  assert.equal(tree.list.key('b'), true);
  assert.equal(tree.list.key('.'), false);
  assert.equal(tree.list.key(']'), false);
  const detail = make('context', custom);
  assert.equal(detail.key('h'), false);
  assert.equal(detail.key('\x1b[D'), false);
  assert.equal(detail.key('l'), false);
  assert.equal(detail.key('p'), true);
  text = frame(detail);
  assert.match(text, /─ p switch view/);
  assert.doesNotMatch(text, /left|right\/l/);

  const { pieBoyEditor } = await load('shell/editor.ts');
  const shell = {
    keys: createKeybindings({ 'pieBoy.focus.toggle': 'alt+i' }), theme: () => theme, state: {}, now: () => 0,
    panelMode: () => true, tabsShown: () => true, typingIgnored: () => false, focusedId: () => undefined,
    every: () => 0,
  };
  const editor = pieBoyEditor(shell, () => {}, { requestRender() {}, terminal: { rows: 40, columns: 100 } }, themes.getEditorTheme(), tui.getKeybindings());
  assert.match(editor.render(100).map(plain).join('\n'), /alt\+i to type/);
  assert.doesNotMatch(editor.render(100).map(plain).join('\n'), /alt\+o to type/i);
  shell.keys = createKeybindings({ 'pieBoy.focus.toggle': [] });
  assert.match(editor.render(100).map(plain).join('\n'), /click editor to type/);

  const global = tui.getKeybindings();
  const native = new tui.KeybindingsManager({ ...tui.TUI_KEYBINDINGS, 'app.tree.editLabel': { defaultKeys: 'l' } }, { 'tui.input.submit': 'ctrl+y' });
  tui.setKeybindings(native);
  try {
    const search = PANELS.get('radiosearch')({
      ...base, keys: custom, focused: (id) => id === 'radiosearch',
    });
    assert.doesNotMatch(search.title(), /add playlist/);
    search.list.activate();
    assert.equal(search.list.typing(), true);
    text = frame(search);
    assert.match(text, /CTRL\+Y search/);
    assert.match(text, /CTRL\+Q cancel/);
    assert.doesNotMatch(text, /ENTER search|ESC cancel/);
    search.list.key('\x1b');
    assert.equal(search.list.typing(), true, 'disabled Escape does not cancel through Pi Input');
    search.list.key('\x11');
    assert.equal(search.list.typing(), false);
    search.list.activate();
    search.list.cancel();
    assert.equal(search.list.typing(), false, 'focus handoff cancels independently of bindings');

    const { setupTree } = await load('features/tree.ts');
    const node = { entry: { id: 'entry', parentId: null, timestamp: new Date().toISOString(), type: 'message', message: { role: 'user', content: 'hello' } }, children: [] };
    // A second row, for a press on another row than the one clicked.
    const other = { entry: { id: 'other', parentId: null, timestamp: new Date().toISOString(), type: 'message', message: { role: 'user', content: 'another' } }, children: [] };
    const treeCtx = { sessionManager: { getTree: () => [node, other], getLeafId: () => 'entry' } };
    setupTree({ on() {}, registerCommand() {}, getSettings: () => ({}) }, {
      state: h.state, context: () => treeCtx, requestRender() {}, shows: () => true,
    });
    // A first visit has only a provisional height. Pi must draw the tree for its
    // real height before a press can move the row or GO TO under the mouse.
    {
      const terminal = { columns: 100, rows: 37, write() {}, hideCursor() {}, showCursor() {}, stop() {} };
      const screen = new tui.TuiAltScreen(terminal, true);
      screen.altScreenActive = true;
      const tree = PANELS.get('tree')({ ...base, tui: () => screen });
      screen.setLayoutRoot(tree.component);
      const buttonRow = () => screen.getScreenLines().findIndex(line => plain(line).includes('[ GO TO ]'));
      try {
        for (const rows of [37, 26]) {
          terminal.rows = rows;
          screen.renderNow();
          if (rows === 37) {
            assert.ok(buttonRow() === -1 || buttonRow() === rows - 1, 'no GO TO at a provisional position');
            assert.ok(buttonRow() !== -1 || !screen.getScreenLines().some(line => plain(line).includes('hello')), 'no provisional rows to click');
          }
          for (let i = 0; i < 50 && buttonRow() !== rows - 1; i++) await new Promise(r => setTimeout(r, 10));
          assert.equal(buttonRow(), rows - 1, 'GO TO reaches the actual bottom row without further input');
        }
      } finally { screen.stop(); }
    }
    const labeled = make('tree', custom);
    frame(labeled);
    assert.equal(labeled.list.key('l'), true, 'Pi tree label binding remains active');
    assert.equal(labeled.list.typing(), true);
    labeled.list.key('\x1b');
    assert.equal(labeled.list.typing(), true);
    labeled.list.key('\x11');
    assert.equal(labeled.list.typing(), false);
    labeled.list.key('l');
    labeled.list.cancel();
    assert.equal(labeled.list.typing(), false);
    // TREE leaves presses, and so double clicks, to Pi's text selection; a click
    // selects the row, and a click on GO TO jumps to the selected row.
    let jumps = 0;
    labeled.list.activate = () => { jumps++; };
    const onRowAt = (type, y) => ({ type, button: 'left', x: 2, y, width: 80, height: 10 });
    assert.equal(labeled.list.handleMouse(onRowAt('press', 1)), undefined);
    assert.equal(labeled.list.handleMouse(onRowAt('click', 1))?.handled, true);
    assert.equal(labeled.list.handleMouse(onRowAt('press', 1)), undefined, 'a double click is Pi\'s');
    labeled.list.handleMouse(onRowAt('click', 1));
    assert.equal(jumps, 0);
    let lines = frame(labeled).split('\n');
    const bottom = lines.findLastIndex((line) => line.includes('[ GO TO ]'));
    assert.ok(bottom > 0, 'GO TO is on the bottom line');
    // The frame's title rule is the line above the panel's own lines.
    const goTo = { type: 'click', button: 'left', x: lines[bottom].indexOf('[ GO TO ]') + 2, y: bottom - 1, width: 100, height: 19 };
    assert.equal(labeled.list.handleMouse({ ...goTo, type: 'press' }), undefined);
    assert.equal(labeled.list.handleMouse(goTo)?.handled, true);
    assert.equal(jumps, 1);
    assert.equal(labeled.list.handleMouse({ ...goTo, x: 1 }), undefined, 'not on GO TO');
    assert.equal(jumps, 1);
  } finally { tui.setKeybindings(global); }
  {
    // A filter that hides the row picked does not make TREE forget it; picking another row does.
    const { setupTree } = await load('features/tree.ts');
    const at = (id, parentId, role, text, ago) => ({ entry: { id, parentId, timestamp: new Date(Date.now() - ago * 1000).toISOString(), type: 'message', message: role === 'user' ? { role, content: text, timestamp: 1 } : { role, content: [{ type: 'text', text }], timestamp: 2, stopReason: 'stop' } }, children: [] });
    const A = at('a', null, 'user', 'ALPHA', 100), B = at('b', 'a', 'assistant', 'BRAVO', 90);
    const C = at('c', 'b', 'user', 'CHARLIE', 80), D = at('d', 'b', 'user', 'DELTA', 70), E = at('e', 'd', 'assistant', 'ECHO', 60);
    A.children = [B]; B.children = [C, D]; D.children = [E];
    const ctx = { sessionManager: { getTree: () => [A], getLeafId: () => 'e' } };
    setupTree({ on() {}, registerCommand() {}, getSettings: () => ({ treeFilterMode: 'all' }) }, {
      state: h.state, context: () => ctx, requestRender() {}, shows: () => true,
    });
    tui.setKeybindings(new tui.KeybindingsManager({ ...tui.TUI_KEYBINDINGS, 'app.tree.filter.labeledOnly': { defaultKeys: 'ctrl+l' }, 'app.tree.filter.all': { defaultKeys: 'ctrl+a' } }));
    try {
      const view = make('tree');
      const selected = () => frame(view).split('\n').find((line) => line.includes('▌')) ?? '';
      assert.match(selected(), /ECHO/);
      view.list.move(-2);
      assert.match(selected(), /CHARLIE/);
      view.list.key('\x0c');
      assert.doesNotMatch(frame(view), /CHARLIE|ECHO/, 'LABELED shows nothing');
      view.list.key('\x01');
      assert.match(selected(), /CHARLIE/, 'the row picked comes back');
      // With only BRAVO labeled, LABELED hides CHARLIE under it.
      B.label = 'mark';
      view.list.key('\x0c');
      assert.match(selected(), /BRAVO/, 'its nearest shown ancestor stands in');
      view.list.key('\x01');
      assert.match(selected(), /CHARLIE/, 'standing in does not change the row picked');
      view.list.key('\x0c');
      assert.match(selected(), /BRAVO/);
      view.list.move(0);
      view.list.key('\x01');
      assert.match(selected(), /BRAVO/, 'picking a row in the filter changes it');
    } finally { tui.setKeybindings(global); }
  }
  const { setupInput } = await load('shell/input.ts');
  for (const cancel of ['ctrl+q', []]) {
    const keys=createKeybindings({'pieBoy.field.cancel':cancel});
    const search=make('radiosearch',keys); search.list.activate(); assert.equal(search.list.typing(),true);
    let terminalInput; const handlers=new Map(); let mode=true;
    const inputShell={keys,tabs:[],tabsShown:()=>true,editorFocused:()=>true,panelMode:()=>mode,setPanelMode:v=>mode=v,focusedId:()=> 'search',handleFor:()=>({list:search.list}),requestRender:()=>{}};
    setupInput({on:(n,f)=>handlers.set(n,f),registerShortcut:()=>{}},inputShell);
    handlers.get('session_start')({}, {mode:'tui',hasUI:true,ui:{onTerminalInput:f=>{terminalInput=f;return()=>{};},getEditorText:()=>''}});
    terminalInput('\x1bo'); assert.equal(search.list.typing(),false,'focus change closes independently of cancel binding'); assert.equal(mode,false);
    handlers.get('session_shutdown')();
    search.list.activate(); mode=true;
    const mouseShell={...inputShell,theme:()=>theme,state:{},now:()=>0,every:()=>0,typingIgnored:()=>false};
    const mouseEditor=pieBoyEditor(mouseShell,()=>{}, {requestRender(){},terminal:{rows:40,columns:100}},themes.getEditorTheme(),tui.getKeybindings());
    const mouseResult=mouseEditor.handleMouse({type:'click',button:'left',x:2,y:0,width:100,height:3});
    assert.equal(mouseResult.handled,true);
    assert.equal(search.list.typing(),false,'editor click closes independently of cancel binding');
    assert.equal(mode,false);
  }
  const treeOne=make('tree',createKeybindings({'pieBoy.tree.help':'h','pieBoy.panel.start':[]}));treeOne.list.key('h');
  const treeText=frame(treeOne); assert.match(treeText,/end\s+last row/); assert.doesNotMatch(treeText,/first \/ last row/);

}
