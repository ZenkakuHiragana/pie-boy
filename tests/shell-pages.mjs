// The selection rules of the tabbed screen, through the Shell's own operations: which
// page is shown, whether the panels or Pi's editor have the keys and which panel the
// keys act on, kept per page; and that Pi's own scrolling, which the editor's keys and a
// stray wheel do, moves only a conversation on screen.
import assert from 'node:assert/strict';
import { load, piScreen, plain, theme, themes, tui } from './support.mjs';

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
  const tall = (word) => new tui.Text(Array.from({ length: 80 }, (_, i) => `${word} ${i}`).join('\n'), 0, 0);
  registerPanel('pagesscroll', (panelEnv) => framed(panelEnv.theme, () => 'SCROLL', tall('scroll'), 'top', () => false));
  registerPanel('pagesplain', (panelEnv) => framed(panelEnv.theme, () => 'PLAIN', new tui.Text('plain'), 'none', () => false));
  // A list that shows what another panel chose, as NOW PLAYING and QUEST DETAIL do.
  registerPanel('pagesfollow', (panelEnv) => ({
    ...framed(panelEnv.theme, () => 'FOLLOW', new tui.Text('follow'), 'none', () => false),
    list: { move() {}, scroll() {}, toStart() {}, toEnd() {}, activate() {} },
    start: false,
  }));
  registerPanel('pagesterm', (panelEnv) => ({
    ...framed(panelEnv.theme, () => 'TERM', new tui.Text('$'), 'none', () => false),
    terminal: { input() {} },
  }));
  themes.setThemeInstance(theme);

  const terminal = { columns: 160, rows: 30, write() {}, hideCursor() {}, showCursor() {}, stop() {} };
  // Shaped as Pi's, and given to the editor factory as Pi does: through its Proxy.
  const { screen, ui, editorContainer, chat } = await piScreen(terminal);
  chat.addChild(tall('said'));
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
      const editor = factory(ui, themes.getEditorTheme(), tui.getKeybindings());
      editorContainer.addChild(editor);
      screen.setFocus(editor);
    },
  } };
  const emit = (name, event = {}) => { for (const fn of handlers.get(name) ?? []) fn(event, ctx); };
  const shell = createShell(pi, [
    { label: 'ONE', pages: [
      { label: 'CHAT', layout: { leftToRight: [{ panel: 'transcript', size: '50%' }, 'pageslist'] } },
      { label: 'WORK', layout: { leftToRight: [{ panel: 'pagesplain', size: '30%' }, { panel: 'pagesscroll', size: '30%' }, 'pageslist'] } },
    ] },
    { label: 'TWO', pages: [{ label: 'TWO', layout: { topToBottom: [{ panel: 'pagesplain', size: '50%' }, 'pagesscroll'] } }] },
    { label: 'THREE', pages: [{ label: 'THREE', layout: 'pagesplain' }] },
    { label: 'FOUR', pages: [
      { label: 'SHELL', layout: { leftToRight: ['transcript', 'pagesterm'] } },
      { label: 'PLAYER', layout: { leftToRight: ['pagesfollow', 'pagesplain', 'pageslist'] } },
    ] },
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
    // A page with the conversation: Pi's editor has the keys; the panel keys act on the
    // list, where the user starts from, though the conversation comes first.
    assert.equal(shell.tabsShown(), true);
    assert.deepEqual(shell.visiblePanels(), ['transcript', 'pageslist']);
    assert.equal(shell.panelMode(), false);
    assert.equal(shell.focusedId(), 'pageslist');
    assert.equal(shell.features.shows('pageslist'), true);
    assert.equal(shell.features.shows('pagesscroll'), false);

    // On CHAT, only a playing radio marks the clock, without moving it.
    const { radios } = await load('state/radio-lifetime.ts');
    const clockRow = () => drawn().split('\n').find(line => line.includes('☢'));
    const before = clockRow();
    assert.doesNotMatch(before, /♪/);
    const data = { status: 'tuning', version: 0 };
    radios.set(shell.state, { data });
    for (const status of ['tuning', 'playing', 'error', 'playing', 'idle']) {
      data.status = status;
      shell.features.changed(data);
      const row = clockRow();
      if (status === 'playing') assert.match(row, /♪ ☢ /);
      else assert.doesNotMatch(row, /♪/, status);
      assert.equal(row.indexOf('☢'), before.indexOf('☢'), status);
    }
    radios.delete(shell.state);

    // A click on a panel selects it and gives the panels the keys; choosing the tab
    // shown keeps that, another page drops it.
    env.focusPanel('pageslist');
    assert.equal(shell.panelMode(), true);
    shell.selectTab(0);
    assert.equal(shell.panelMode(), true);
    assert.deepEqual(told, ['transcript,pageslist']);
    shell.stepPage(1);
    assert.deepEqual(told.at(-1), 'pagesplain,pagesscroll,pageslist');

    // A page without the conversation: the panels have the keys. They act on the list,
    // though two panels come before it, until a panel is selected.
    assert.equal(shell.panelMode(), true);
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

    // No panel to start from: the first one, though the second one scrolls.
    shell.stepTab(1);
    assert.deepEqual(shell.visiblePanels(), ['pagesplain', 'pagesscroll']);
    assert.equal(shell.panelMode(), true);
    assert.equal(shell.focusedId(), 'pagesplain');
    shell.selectTab(2);
    assert.equal(shell.focusedId(), 'pagesplain');

    // The conversation beside a terminal: Pi's editor has the keys, and the panel keys
    // go to the terminal.
    shell.selectTab(3);
    assert.equal(shell.panelMode(), false);
    assert.equal(shell.focusedId(), 'pagesterm');
    // A list that only shows what another panel chose is passed over for one to start
    // from, after a panel without a list too.
    shell.stepPage(1);
    assert.equal(shell.panelMode(), true);
    assert.equal(shell.focusedId(), 'pageslist');
    // A page with nothing to start from: the first panel, a list that follows included.
    shell.toggleMaximized();
    assert.deepEqual(shell.visiblePanels(), ['pageslist']);
    shell.toggleMaximized();
    shell.focusPanel('pagesfollow');
    assert.equal(shell.focusedId(), 'pagesfollow');
    shell.stepPage(1);
    shell.stepPage(1);
    assert.equal(shell.focusedId(), 'pagesfollow', 'the selection is kept for the page');
    shell.selectTab(2);

    // An index out of range is ignored; steps wrap around. A tab keeps its page, and a
    // page its selected panel.
    shell.selectTab(3);
    shell.selectTab(9);
    shell.selectTab(-1);
    assert.deepEqual(shell.visiblePanels(), ['pagesfollow', 'pagesplain', 'pageslist']);
    shell.stepTab(1);
    assert.deepEqual(shell.visiblePanels(), ['pagesplain', 'pagesscroll', 'pageslist']);
    assert.equal(shell.focusedId(), 'pagesplain');
    shell.stepPage(1);
    assert.deepEqual(shell.visiblePanels(), ['transcript', 'pageslist']);
    assert.equal(shell.panelMode(), false);
    shell.stepTab(-1);
    assert.deepEqual(shell.visiblePanels(), ['pagesfollow', 'pagesplain', 'pageslist']);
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
    shell.stepPage(1);
    assert.deepEqual(shell.visiblePanels(), ['pagesplain', 'pagesscroll', 'pageslist']);
    shell.stepPage(1);
    assert.deepEqual(shell.visiblePanels(), ['pageslist']);
    shell.toggleMaximized();
    assert.deepEqual(shell.visiblePanels(), ['transcript', 'pageslist']);
    assert.match(drawn(), /TRANSCRIPT/);
    assert.deepEqual(told, ['pageslist', 'pagesplain,pagesscroll,pageslist', 'pageslist', 'transcript,pageslist']);

    // While the editor has the keys, Pi's viewport keys are Pi's: they scroll the
    // conversation, as a wheel does that nothing under the pointer takes. On a page
    // without the conversation they move neither the conversation out of sight nor a
    // panel in its place.
    const said = shell.handleFor('transcript').scroll;
    const scrolling = shell.handleFor('pagesscroll').scroll;
    const send = (data) => { screen.handleTerminalInput(data); return drawn(); };
    const wheel = (button, [x, y]) => send(`\x1b[<${button};${x + 1};${y + 1}M`);
    const PI_SCROLLS = { pageUp: '\x1b[5~', pageDown: '\x1b[6~', top: '\x1b[1;5H', bottom: '\x1b[1;5F', previousPrompt: '\x1b[1;5A' };
    const bottom = said.scrollTop;
    assert.ok(bottom > 0, 'the conversation is longer than its view');
    shell.stepPage(1);
    shell.setPanelMode(false);
    const lines = drawn().split('\n');
    const row = lines.findIndex((line) => line.includes('plain'));
    const plainAt = [lines[row].indexOf('plain'), row];
    for (const [name, key] of Object.entries(PI_SCROLLS)) {
      send(key);
      assert.equal(said.scrollTop, bottom, name + ' leaves the conversation out of sight where it was');
      assert.equal(scrolling.scrollTop, 0, name + ' leaves the panel that scrolls where it was');
    }
    for (const button of [64, 65, 64]) {
      wheel(button, plainAt);
      assert.equal(said.scrollTop, bottom, 'a wheel on a panel that does not scroll leaves the conversation');
      assert.equal(scrolling.scrollTop, 0, 'and the panel beside it');
    }
    // The control: where the conversation is shown, the same key scrolls it.
    shell.stepPage(1);
    assert.equal(shell.panelMode(), false);
    drawn();
    send(PI_SCROLLS.pageUp);
    assert.ok(said.scrollTop < bottom, 'Pi pages up the conversation on screen');
    send(PI_SCROLLS.bottom);
    assert.equal(said.scrollTop, bottom);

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

    // Returning to CHAT should not reformat the entire history. Count actual
    // Markdown transforms, not render calls (Pi can serve those from cache).
    shell.selectTab(0);
    let transforms = 0, prefix = 'Original';
    const message = new tui.Markdown('reply', 0, 0, themes.getMarkdownTheme(), undefined, {
      transform(text) { transforms++; return prefix + ' ' + text; },
    });
    chat.addChild(message);
    said.scrollToEnd();
    assert.match(drawn(), /Original reply/);
    const warm = transforms;
    shell.stepPage(1);
    assert.doesNotMatch(drawn(), /Original reply/);
    chat.addChild(new tui.Text('New while hidden', 0, 0));
    shell.stepPage(1);
    const back = drawn();
    assert.match(back, /Original reply/);
    assert.match(back, /New while hidden/);
    assert.equal(transforms, warm, 'an unchanged message is not transformed again on return');

    // Pi invalidates only the mounted root when rendering settings change.
    shell.stepPage(1);
    drawn();
    prefix = 'Updated';
    screen.invalidate();
    shell.stepPage(1);
    assert.match(drawn(), /Updated reply/, 'a hidden transcript still receives Pi invalidations');
    const updated = transforms;
    shell.stepPage(1);
    drawn();
    shell.stepPage(1);
    assert.match(drawn(), /Updated reply/);
    assert.equal(transforms, updated, 'catching up one page does not invalidate the others');
  } finally {
    emit('session_shutdown', { reason: 'quit' });
    screen.stop({ preserveScreen: true });
  }
}

