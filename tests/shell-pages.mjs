// The selection rules of the tabbed screen, through the Shell's own operations: which
// page is shown, whether the panels or Pi's editor have the keys, which panel the keys
// act on and which one Pi's viewport keys scroll, kept per page.
import assert from 'node:assert/strict';
import { load, plain, theme, themes, tui } from './support.mjs';

const CARRY = Symbol.for('pie-boy.carry-tabs-shown');

export default async function () {
  const { createShell } = await load('shell/controller.ts');
  const { Selection, ListLines } = await load('panels/common.ts');
  const { registerPanel } = await load('panels/registry.ts');
  const { framed } = await load('screen/frame.ts');
  let env;
  registerPanel('pageslist', (panelEnv) => {
    env = panelEnv;
    const labels = ['A', 'B'];
    const list = new Selection(() => labels, () => {});
    const lines = new ListLines(list, () => {
      list.reset();
      labels.forEach((_, i) => list.place(i, i, 1));
      return labels;
    }, () => []);
    return { ...framed(panelEnv.theme, () => 'LIST', lines, 'top', () => panelEnv.focused('pageslist')), list };
  });
  registerPanel('pagesscroll', (panelEnv) => framed(panelEnv.theme, () => 'SCROLL', new tui.Text('scroll'), 'top', () => false));
  registerPanel('pagesplain', (panelEnv) => framed(panelEnv.theme, () => 'PLAIN', new tui.Text('plain'), 'none', () => false));
  themes.setThemeInstance(theme);

  const terminal = { columns: 160, rows: 30, write() {}, hideCursor() {}, showCursor() {}, stop() {} };
  const screen = new tui.TuiAltScreen(terminal, true);
  screen.altScreenActive = true;
  const editorContainer = new tui.Container();
  screen.setLayoutRoot(new tui.VStack([new tui.ScrollView(new tui.Text('Pi transcript'), { primary: true }), editorContainer]));
  const handlers = new Map();
  let resolveRenderers;
  const pi = {
    on(event, fn) { handlers.set(event, [...(handlers.get(event) ?? []), fn]); },
    getSettings: () => ({}),
    registerToolRenderer(resolver) { resolveRenderers = resolver; },
    registerShortcut() {},
  };
  const ctx = { hasUI: true, mode: 'tui', ui: {
    theme: { fg: theme.fg.bind(theme), bg: theme.bg.bind(theme), bold: theme.bold.bind(theme), getFgAnsi: () => '\x1b[39m' },
    setWorkingVisible() {},
    notify() {},
    setEditorComponent(factory) {
      if (!factory) { editorContainer.clear(); return; }
      const editor = factory(screen, themes.getEditorTheme(), tui.getKeybindings());
      editorContainer.addChild(editor);
      screen.setFocus(editor);
    },
  } };
  const emit = (name, event = {}) => { for (const fn of handlers.get(name) ?? []) fn(event, ctx); };
  const shell = createShell(pi, [
    { label: 'ONE', pages: [
      { label: 'CHAT', layout: { row: [{ panel: 'transcript', size: '50%' }, 'pageslist'] } },
      { label: 'WORK', layout: { row: [{ panel: 'pagesplain', size: '30%' }, { panel: 'pagesscroll', size: '30%' }, 'pageslist'] }, primary: ['pagesgone', 'pagesplain'] },
    ] },
    { label: 'TWO', pages: [{ label: 'TWO', layout: { column: [{ panel: 'pagesplain', size: '50%' }, 'pagesscroll'] } }] },
    { label: 'THREE', pages: [{ label: 'THREE', layout: 'pagesplain' }] },
  ]);
  // After /reload the previous instance carried the tabs over, and Pi draws tool calls
  // before session_start: they are hidden from the transcript already.
  const own = { renderCall: () => new tui.Text('call', 0, 0) };
  globalThis[CARRY] = true;
  assert.equal(resolveRenderers('bash', () => own).renderShell, 'self');
  assert.equal(shell.tabsShown(), true);
  assert.equal(CARRY in globalThis, false);
  emit('session_start');
  const told = [];
  const drawn = () => { screen.renderNow(); return screen.getScreenLines().map(plain).join('\n'); };
  shell.features.onShownChange(() => told.push(shell.visiblePanels().join()));
  try {
    // A page with the conversation: Pi's editor has the keys. Pi's viewport keys scroll
    // the conversation; the panel keys act on the first list.
    assert.equal(shell.tabsShown(), true);
    assert.deepEqual(shell.visiblePanels(), ['transcript', 'pageslist']);
    assert.equal(shell.panelMode(), false);
    assert.equal(shell.primaryPanel(), 'transcript');
    assert.equal(shell.focusedId(), 'pageslist');
    assert.equal(shell.features.shows('pageslist'), true);
    assert.equal(shell.features.shows('pagesscroll'), false);

    // A click on a panel selects it and gives the panels the keys; choosing the tab
    // shown keeps that, another page drops it.
    env.focusPanel('pageslist');
    assert.equal(shell.panelMode(), true);
    shell.selectTab(0);
    assert.equal(shell.panelMode(), true);
    assert.deepEqual(told, ['transcript,pageslist']);
    shell.stepPage(1);
    assert.deepEqual(told.at(-1), 'pagesplain,pagesscroll,pageslist');

    // A page without the conversation: the panels have the keys. The first of the
    // page's primary panels on screen is scrolled, though another one scrolls; the
    // keys act on the first list until a panel is selected.
    assert.equal(shell.panelMode(), true);
    assert.equal(shell.primaryPanel(), 'pagesplain');
    assert.equal(shell.focusedId(), 'pageslist');
    shell.focusPanel('pagesplain');
    assert.equal(shell.focusedId(), 'pagesplain');
    shell.setPanelMode(false);
    assert.equal(shell.panelMode(), false);
    // Choosing the page shown keeps who has the keys; another page drops the choice
    // (CHAT gives Pi's editor the keys, WORK the panels).
    shell.stepPage(0);
    assert.equal(shell.panelMode(), false);
    shell.stepPage(1);
    shell.setPanelMode(false);
    shell.stepPage(1);
    assert.equal(shell.panelMode(), true);
    shell.setPanelMode(false);

    // No primary panel and no list: the first panel that scrolls, for both.
    shell.stepTab(1);
    assert.deepEqual(shell.visiblePanels(), ['pagesplain', 'pagesscroll']);
    assert.equal(shell.panelMode(), true);
    assert.equal(shell.primaryPanel(), 'pagesscroll');
    assert.equal(shell.focusedId(), 'pagesscroll');
    // Nothing scrolls: the first panel.
    shell.selectTab(2);
    assert.equal(shell.primaryPanel(), 'pagesplain');
    assert.equal(shell.focusedId(), 'pagesplain');

    // An index out of range is ignored; steps wrap around. A tab keeps its page, and a
    // page its selected panel.
    shell.selectTab(9);
    shell.selectTab(-1);
    assert.deepEqual(shell.visiblePanels(), ['pagesplain']);
    shell.stepTab(1);
    assert.deepEqual(shell.visiblePanels(), ['pagesplain', 'pagesscroll', 'pageslist']);
    assert.equal(shell.focusedId(), 'pagesplain');
    shell.stepPage(1);
    assert.deepEqual(shell.visiblePanels(), ['transcript', 'pageslist']);
    assert.equal(shell.panelMode(), false);
    shell.stepTab(-1);
    assert.deepEqual(shell.visiblePanels(), ['pagesplain']);
    shell.selectTab(0);

    // Maximizing shows the selected panel only and keeps who has the keys (here Pi's
    // editor, though a page without the conversation gives the panels the keys); a
    // second time puts the page back. It is kept per page.
    told.length = 0;
    assert.match(drawn(), /TRANSCRIPT/);
    shell.toggleMaximized();
    assert.deepEqual(shell.visiblePanels(), ['pageslist']);
    assert.doesNotMatch(drawn(), /TRANSCRIPT/);
    assert.match(drawn(), /LIST/);
    assert.equal(shell.panelMode(), false);
    assert.equal(shell.primaryPanel(), 'pageslist');
    shell.stepPage(1);
    assert.deepEqual(shell.visiblePanels(), ['pagesplain', 'pagesscroll', 'pageslist']);
    shell.stepPage(1);
    assert.deepEqual(shell.visiblePanels(), ['pageslist']);
    shell.toggleMaximized();
    assert.deepEqual(shell.visiblePanels(), ['transcript', 'pageslist']);
    assert.match(drawn(), /TRANSCRIPT/);
    assert.deepEqual(told, ['pageslist', 'pagesplain,pagesscroll,pageslist', 'pageslist', 'transcript,pageslist']);

    // The agent finishing while the conversation is not shown asks for attention: the
    // tabs and pages that would show it blink, until one of them is shown.
    shell.stepPage(1);
    emit('agent_start');
    emit('agent_end');
    assert.equal(shell.state.termAttention, true);
    const realNow = Date.now;
    // The bars drawn at a time in the 480 ms period of blinking (even: on, odd: off).
    const bars = async (phase) => {
      Date.now = () => 480 * phase;
      try {
        await new Promise((resolve) => setImmediate(resolve));
        screen.renderNow();
        return screen.getScreenLines().slice(0, 2);
      } finally {
        Date.now = realNow;
      }
    };
    const on = (label) => theme.fg('warning', theme.bold(' ' + label + ' '));
    const off = (label) => theme.fg('muted', ' ' + label + ' ');
    const has = (row, part, why) => assert.ok(row.includes(part), why + ': ' + plain(row));
    const lacks = (row, part, why) => assert.ok(!row.includes(part), why + ': ' + plain(row));
    let [tabRow, pageRow] = await bars(1000);
    has(pageRow, on('CHAT'), 'the page with the conversation blinks');
    lacks(tabRow, on('ONE'), 'the tab shown keeps its look');
    shell.selectTab(1);
    [tabRow] = await bars(1000);
    has(tabRow, on('ONE'), 'the tab with the conversation blinks');
    has(tabRow, off('THREE'), 'a tab without the conversation does not');
    [tabRow] = await bars(1001);
    has(tabRow, off('ONE'), 'every other 480 ms');
    shell.selectTab(2);
    assert.equal(shell.state.termAttention, true);
    shell.selectTab(0);
    assert.equal(shell.state.termAttention, true, 'WORK does not show it');
    shell.stepPage(1);
    assert.equal(shell.state.termAttention, false);
    shell.selectTab(1);
    [tabRow] = await bars(1000);
    has(tabRow, off('ONE'), 'the blinking stops once the conversation was shown');
  } finally {
    emit('session_shutdown', { reason: 'quit' });
    screen.stop({ preserveScreen: true });
  }
}

