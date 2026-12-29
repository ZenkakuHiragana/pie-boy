// STAT > DETAIL's CONTEXT panel: LOADOUT, CONTEXT and LAST INPUT, which one is chosen and when,
// the keys and clicks that choose, the EFFECTS column, and the keys' way from Pi to the panel.
import assert from 'node:assert/strict';
import { harness, load, plain, renderLayoutFrame, theme, themes, tui } from './support.mjs';

export default async function detail() {
  themes.setThemeInstance(theme);
  await load('panels/status.ts');
  const { PANELS } = await load('panels/registry.ts');
  const { createKeybindings, keyProblems, keyUse } = await load('keybindings.ts');
  const { panelActions } = await load('panels/registry.ts');
  const { createPages } = await load('shell/pages.ts');
  const h = await harness();
  const data = h.context.contextData(h.state);
  let entries = 0, focused = true;
  const make = (keys) => PANELS.get('context')({ ...h.panelEnv, focused: () => focused, pageEntries: () => entries, ...(keys ? { keys } : {}) });
  const frame = (panel, width = 70, height = 14) => renderLayoutFrame(panel.component, width, height, () => {}).lines.map(plain);
  const last = (deltas = new Map([['OTHER', 79000], ['SYSTEM', -862], ['USER', 0], ['COMPACTED', -79000]])) => ({
    window: 1000000, counter: data.counter, deltas,
    contextParts: [{ label: 'OTHER', tokens: 80000 }, { label: 'TOOL RESULTS', tokens: 74000 }, { label: 'SYSTEM', tokens: 3900 }, { label: 'USER', tokens: 643 }],
  });
  const state = (values) => { Object.assign(data, values); data.version++; };
  const chosen = (panel) => panel.title();
  const enter = () => { entries++; };

  // The first choice: the observed input, else the session's content, else the loadout.
  state({ hasContext: false, observing: false, last: undefined, window: 1000000 });
  let panel = make();
  assert.equal(chosen(panel), 'LOADOUT');
  state({ hasContext: true }); enter();
  assert.equal(chosen(panel), 'CONTEXT', 'a session with content opens on CONTEXT');
  state({ observing: true }); enter();
  assert.equal(chosen(panel), 'LAST INPUT', 'an input being counted is already observed');
  assert.match(frame(panel).join('\n'), /-- counting --/);
  state({ observing: false, last: last(new Map()) }); enter();
  assert.equal(chosen(panel), 'LAST INPUT', 'an input that changed nothing is observed too');

  // The choice stays while the page is shown: keys move it, a new input, focus and redraws do not.
  assert.equal(panel.key('h'), true); assert.equal(chosen(panel), 'CONTEXT');
  assert.equal(panel.key('\x1b[D'), true); assert.equal(chosen(panel), 'LOADOUT');
  assert.equal(panel.key('h'), true, 'a key with nowhere to go is still the panel\'s'); assert.equal(chosen(panel), 'LOADOUT');
  state({ last: last() }); focused = false; frame(panel); focused = true; frame(panel, 40);
  assert.equal(chosen(panel), 'LOADOUT', 'a new input, focus and another size keep the choice');
  assert.equal(panel.key('l'), true); assert.equal(panel.key('\x1b[C'), true); assert.equal(chosen(panel), 'LAST INPUT');
  assert.equal(panel.key('j'), false, 'up and down stay the panel keys that scroll');
  // What is gone is chosen again: a compaction drops the input; an empty CONTEXT is passed over.
  state({ last: undefined });
  assert.equal(chosen(panel), 'CONTEXT');
  state({ hasContext: false });
  assert.equal(chosen(panel), 'LOADOUT');
  state({ last: last() });
  assert.equal(panel.key('l'), true); assert.equal(chosen(panel), 'LAST INPUT', 'CONTEXT without content is skipped');
  state({ hasContext: true });

  // The title rule: the names in place, the chosen one between the ways it can go.
  let lines = frame(panel);
  assert.match(lines[0], /◆ LOADOUT\s+CONTEXT\s+◂ LAST INPUT ━/);
  assert.doesNotMatch(lines[0], /▸/);
  panel.key('h');
  assert.match(frame(panel)[0], /LOADOUT\s+◂ CONTEXT ▸\s+LAST INPUT/);
  lines = frame(panel, 30);
  assert.match(lines[0], /◆ ◂ CONTEXT ▸ ━/); assert.doesNotMatch(lines[0], /LOADOUT|LAST INPUT/, 'narrow: only the chosen name');
  for (let width = 1; width <= 80; width++) for (const line of renderLayoutFrame(panel.component, width, 12, () => {}).lines) assert.ok(tui.visibleWidth(line) <= width);
  // A click on a name chooses it; on the narrow rule, a click on an arrow moves.
  const title = panel.component.entries[0].component;
  const click = (x) => title.handleMouse({ type: 'click', button: 'left', x, y: 0, screenX: x, screenY: 0, width: 70, height: 1, shift: false, alt: false, ctrl: false });
  lines = frame(panel);
  assert.deepEqual(click(lines[0].indexOf('LOADOUT') + 2), { handled: true, render: true }); assert.equal(chosen(panel), 'LOADOUT');
  lines = frame(panel);
  assert.equal(click(lines[0].indexOf('LOADOUT') + 2), undefined, 'the chosen name again changes nothing');
  click(lines[0].indexOf('LAST INPUT') + 4); assert.equal(chosen(panel), 'LAST INPUT');
  lines = frame(panel, 30);
  click(lines[0].indexOf('◂')); assert.equal(chosen(panel), 'CONTEXT');

  // LAST INPUT: the gauge is the sum of its parts, EFFECTS only where the input was changed.
  panel.key('l');
  lines = frame(panel);
  assert.match(lines[1], /≈159k\/1\.0M 16%/);
  assert.match(lines[2], /BREAKDOWN\s+0\s+100k\s+≈tok EFFECTS/);
  const row = (name) => lines.find((line) => line.includes(name));
  assert.match(row('OTHER'), /80k\s+\+79k/); assert.match(row('SYSTEM'), /3\.9k\s+−862/); assert.match(row('USER'), /643\s+±0/);
  assert.match(row('TOOL RESULTS'), /74k\s*┃?$/, 'nothing for a part that was left as it was');
  assert.match(row('COMPACTED'), /\s0\s+−79k/, 'a part the input lost still has its row');
  assert.equal(row('OTHER').indexOf('80k') + 3, lines[2].indexOf('≈tok') + 4, 'counts align under ≈tok');
  assert.match(lines.at(-1), /^─ left\/h right\/l switch view ─+ TOKENIZER: chars\/4$/);
  // CONTEXT: the session's parts, without EFFECTS.
  panel.key('h');
  lines = frame(panel);
  assert.doesNotMatch(lines.join('\n'), /EFFECTS|\+79k/);
  // LOADOUT: the loadout's own parts and window.
  panel.key('h');
  const loadout = h.context.loadoutData(h.state);
  const sum = loadout.contextParts.reduce((total, part) => total + part.tokens, 0);
  lines = frame(panel);
  assert.ok(lines[1].includes(`≈${sum}/`), 'LOADOUT\'s gauge is the sum of its parts');
  for (const part of loadout.contextParts) assert.ok(lines.some((line) => line.includes(part.label)));

  // The keys as bound: the hints follow them, and a way with nowhere to go is dimmed.
  const custom = createKeybindings({ 'pieBoy.context.previous': 'a', 'pieBoy.context.next': [] });
  const rebound = make(custom);
  assert.equal(rebound.key('h'), false); assert.equal(rebound.key('l'), false);
  lines = frame(rebound);
  assert.match(lines.at(-1), /^─ a switch view ─+ TOKENIZER/);
  assert.equal(rebound.key('a'), true);
  const raw = renderLayoutFrame(panel.component, 70, 14, () => {}).lines.at(-1);
  assert.ok(raw.includes(theme.fg('dim', 'left/h')) && raw.includes(theme.fg('text', 'right/l')), 'on LOADOUT only the way right is open');
  const none = make(createKeybindings({ 'pieBoy.context.previous': [], 'pieBoy.context.next': [] }));
  assert.match(frame(none).at(-1), /^─+ TOKENIZER: chars\/4$/);
  assert.match(frame(panel, 39).at(-1), /^ left\/h right\/l\s+TOKENIZER: chars\/4$/);
  assert.match(frame(panel, 24).at(-1), /^ left\/h right\/l\s+chars\/4$/);

  // The keys are the panel's own: they may share keys with other panels', not with the panel-wide ones.
  const tabs = [{ label: 'STAT', pages: [{ label: 'DETAIL', layout: 'context' }] }, { label: 'MAP', pages: [{ label: 'TREE', layout: 'tree' }] }];
  await load('panels/tree.ts');
  const use = keyUse(tabs, panelActions);
  assert.deepEqual(Object.entries(use.own).find(([where]) => where.startsWith('in context'))?.[1], ['pieBoy.context.previous', 'pieBoy.context.next']);
  assert.deepEqual(keyProblems(createKeybindings(), use), []);
  // The problem names the actions as the config does, without pieBoy.
  assert.deepEqual(keyProblems(createKeybindings({ 'pieBoy.context.next': 'j' }), use), ['keybindings: panel.down and context.next both use j in context (STAT › DETAIL); only one of them works']);

  // Entering a page counts; selecting or maximizing a panel, or the page shown again, does not.
  const pages = createPages([{ label: 'TERM', pages: [{ label: 'CHAT', layout: 'a' }] }, { label: 'STAT', pages: [{ label: 'STATUS', layout: 'b' }, { label: 'DETAIL', layout: 'context' }] }],
    (_key, page) => [page.layout], () => ({}), () => {});
  const counts = [pages.entries()];
  pages.selectTab(1); counts.push(pages.entries());
  pages.selectPage(1); counts.push(pages.entries());
  pages.selectPage(1); pages.selectTab(1); pages.selectPanel('context'); pages.toggleMaximized(); pages.toggleMaximized(); counts.push(pages.entries());
  pages.selectTab(0); pages.selectTab(1); counts.push(pages.entries());
  assert.deepEqual(counts, [0, 1, 2, 2, 4]);

  // The keys reach a panel without a list from Pi's terminal input.
  const { setupInput } = await load('shell/input.ts');
  const handlers = new Map();
  const pi = { on(name, fn) { handlers.set(name, fn); }, registerShortcut() {} };
  const shell = {
    tabs: [{ label: 'STAT' }], keys: createKeybindings(), tabsShown: () => true, editorFocused: () => true, panelMode: () => true,
    setPanelMode() {}, focusedId: () => 'context', handleFor: () => panel, visiblePanels: () => ['context'], focusPanel() {},
    editorMenuOpen: () => false, requestRender() {}, ignoreTyping() {}, toggleMaximized() {},
  };
  setupInput(pi, shell);
  let listener;
  handlers.get('session_start')({}, { mode: 'tui', hasUI: true, ui: { onTerminalInput(fn) { listener = fn; return () => {}; }, getEditorText: () => '' } });
  assert.equal(chosen(panel), 'LOADOUT');
  assert.deepEqual(listener('l', () => true), { consume: true }); assert.equal(chosen(panel), 'CONTEXT');
  assert.deepEqual(listener('\x1b[C', () => true), { consume: true }); assert.equal(chosen(panel), 'LAST INPUT');
  assert.deepEqual(listener('\x1b[D', () => true), { consume: true }); assert.equal(chosen(panel), 'CONTEXT');
  handlers.get('session_shutdown')();
  await h.emit('session_shutdown');
  console.log('DETAIL choice, keys, title rule and EFFECTS assertions passed');
}
