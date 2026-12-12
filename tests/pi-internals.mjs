// The Pi internals pie-boy reaches into (pi-internals.ts): this Pi has them all; a
// component without one is told, and stops the tabs when they need it; the accessors
// do not throw on a shape that does not match.
import assert from 'node:assert/strict';
import { api, load, theme, themes, tui } from './support.mjs';

export default async function piInternals() {
  const { internalProblems, piChat, piRoot, followEntry, setStartedAt, LAYOUT_NODE } = await load('pi-internals.ts');
  const { createMount } = await load('shell/mount.ts');
  themes.setThemeInstance(theme);
  const terminal = { columns: 100, rows: 30, write() {}, hideCursor() {}, showCursor() {}, stop() {} };

  // This Pi has everything.
  const screen = new tui.TuiAltScreen(terminal, true);
  assert.deepEqual(internalProblems(screen), { problems: [], tabs: true });
  const root = new tui.VStack([]);
  screen.setLayoutRoot(root);
  assert.equal(piRoot(screen), root);
  // As Pi hands it to extensions: a Proxy that follows its current renderer, with
  // traps for get, set, has and getPrototypeOf only (createInteractiveTuiReference).
  const reference = new Proxy({}, {
    get: (_target, property) => {
      const value = Reflect.get(screen, property, screen);
      return typeof value === 'function' ? value.bind(screen) : value;
    },
    set: (_target, property, value) => Reflect.set(screen, property, value, screen),
    has: (_target, property) => Reflect.has(screen, property),
    getPrototypeOf: () => Reflect.getPrototypeOf(screen),
  });
  assert.deepEqual(internalProblems(reference), { problems: [], tabs: true }, "Pi's reference to its current renderer");
  assert.equal(piRoot(reference), root);

  // A fullscreen TUI without layoutRoot: told, and the tabs are not shown.
  const changed = new tui.TuiAltScreen(terminal, true);
  delete changed.layoutRoot;
  const found = internalProblems(changed);
  assert.equal(found.tabs, false);
  assert.deepEqual(found.problems, ['the tabs (the fullscreen TUI has no layoutRoot)']);
  const notes = [];
  const mount = createMount({
    tui: () => changed,
    shownPage: () => { throw new Error('no page is built'); },
    tabsWork: () => found.tabs,
    notify: (message) => notes.push(message),
    shownChanged() {},
    piScreenReplaced() {},
  });
  mount.attach();
  assert.equal(mount.tabsShown(), false);
  assert.deepEqual(notes, [], 'told once, by internalProblems');

  // The chat blocks: the last child of the transcript's document; undefined otherwise.
  const chat = new tui.Container();
  const document = new tui.Container();
  document.addChild(new tui.Container());
  document.addChild(chat);
  const block = new tui.Text('block');
  chat.addChild(block);
  assert.deepEqual(piChat(new tui.ScrollView(document)), [block]);
  assert.equal(piChat(new tui.ScrollView(new tui.Text('no chat'))), undefined);
  assert.equal(piChat(new tui.Text('no child')), undefined);

  // A stack's entry follows its getters on every layout.
  let basis = 3;
  const stack = new (class extends tui.VStack { own() { return this.entries; } })([{ component: new tui.Text('x') }]);
  followEntry(stack.own()[0], { basis: () => basis, grow: () => 0, minSize: () => 1 });
  assert.equal(stack[LAYOUT_NODE]().entries[0].basis, 3);
  basis = 5;
  assert.equal(stack[LAYOUT_NODE]().entries[0].basis, 5);

  // The start time goes to the renderers' state; a component without one is left alone.
  const call = new api.ToolExecutionComponent('t', 'id', {}, { showImages: false }, undefined, screen, process.cwd());
  setStartedAt(call, 42);
  assert.equal(call.rendererState.startedAt, 42);
  setStartedAt(new tui.Text('no state'), 42);
  console.log('Pi internals assertions passed');
}
