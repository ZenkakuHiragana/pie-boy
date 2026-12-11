// The parts of the tabbed screen under shell/: when the screen is drawn again, the
// tool result images turned off in Pi's transcript, the terminal's foreground kept at
// the theme's text colour, and how the tabs are put on Pi's fullscreen screen.
import assert from 'node:assert/strict';
import { api, load, theme, themes, tui } from './support.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const turn = () => new Promise((resolve) => setImmediate(resolve));

async function redraw() {
  const { createRedraw } = await load('shell/redraw.ts');
  const renders = [];
  let onRender = () => {};
  const r = createRedraw(() => {
    renders.push(Date.now());
    onRender();
  });
  // One time for the whole frame; every() counts whole periods of it.
  // every() asks for a redraw at the end of the period, once a period. (The waits asked
  // of setTimeout are checked: Windows timers are about 15 ms coarse.)
  const realNow = Date.now;
  const realSetTimeout = globalThis.setTimeout;
  const waits = [];
  Date.now = () => 50 * 1000 + 40;
  globalThis.setTimeout = (fn, ms, ...rest) => (waits.push(ms), realSetTimeout(fn, ms, ...rest));
  try {
    assert.equal(r.now(), 50040);
    Date.now = () => 50 * 1000 + 45;
    assert.equal(r.now(), 50040);
    assert.equal(r.every(50), 1000);
    assert.equal(r.every(50), 1000);
    // The period of the frame's time (50040) ends at 50050; asked at 50045.
    assert.deepEqual(waits, [5]);
    // The next turn of the event loop has a new time.
    await turn();
    assert.equal(r.now(), 50045);
  } finally {
    Date.now = realNow;
    globalThis.setTimeout = realSetTimeout;
  }
  // The earliest time asked for wins; a later one does not move it.
  r.stop();
  await turn();
  r.redrawAt(Date.now() + 30);
  r.redrawAt(Date.now() + 5000);
  await sleep(150);
  assert.equal(renders.length, 1);
  // An earlier one does.
  r.redrawAt(Date.now() + 5000);
  r.redrawAt(Date.now() + 20);
  await sleep(150);
  assert.equal(renders.length, 2);
  // At most 60 frames a second: a redraw asked for as one is drawn waits for the next frame.
  waits.length = 0;
  onRender = () => {
    onRender = () => {};
    globalThis.setTimeout = (fn, ms, ...rest) => (waits.push(ms), realSetTimeout(fn, ms, ...rest));
    try {
      r.redrawAt(Date.now());
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
  };
  r.redrawAt(Date.now());
  await sleep(150);
  assert.equal(renders.length, 4);
  assert.equal(waits.length, 1);
  assert.ok(waits[0] >= 16 && waits[0] <= 17, 'a frame after the last: ' + waits[0]);
  // every() asks for the redraw when its value changes.
  await turn();
  r.every(40);
  await sleep(150);
  assert.equal(renders.length, 5);
  // stop() forgets the redraw asked for.
  r.redrawAt(Date.now() + 20);
  r.stop();
  await sleep(100);
  assert.equal(renders.length, 5);
}

async function toolImages() {
  const { toolImageGuard } = await load('shell/tool-images.ts');
  const block = () => {
    const tool = Object.create(api.ToolExecutionComponent.prototype);
    tool.calls = [];
    tool.setShowImages = (on) => tool.calls.push(on);
    return tool;
  };
  // Pi's transcript: a document of the header, the loaded resources and the chat.
  const chat = { children: [] };
  const transcript = { child: { children: [{}, {}, chat] } };
  let shown = true;
  let setting = true;
  const guard = toolImageGuard(() => shown, () => transcript, () => setting);
  const a = block();
  const b = block();
  chat.children.push(a, { render: () => [] }, b);
  assert.deepEqual(guard.render(80), [], 'no rows of its own');
  assert.deepEqual([a.calls, b.calls], [[false], [false]]);
  // Blocks checked already are not walked again; new ones at the end are.
  const c = block();
  chat.children.push(c);
  guard.render(80);
  assert.deepEqual([a.calls, b.calls, c.calls], [[false], [false], [false]]);
  // Pi's Show images setting changed (it would show them again): the whole chat once more.
  setting = false;
  guard.render(80);
  assert.deepEqual([a.calls, c.calls], [[false, false], [false, false]]);
  setting = true;
  guard.render(80);
  assert.deepEqual([a.calls, c.calls], [[false, false, false], [false, false, false]]);
  // Not while the tabs are not shown: the transcript is Pi's own then.
  shown = false;
  const d = block();
  chat.children.push(d);
  guard.render(80);
  assert.deepEqual(d.calls, []);
  shown = true;
  guard.render(80);
  assert.deepEqual(d.calls, [false]);
  // A transcript of another shape: the images stay.
  const e = block();
  const odd = { child: { children: [{ children: [e] }, {}] } };
  assert.deepEqual(toolImageGuard(() => true, () => odd, () => true).render(80), []);
  assert.deepEqual(toolImageGuard(() => true, () => ({ children: [e] }), () => true).render(80), []);
  assert.deepEqual(e.calls, []);
}

async function foregroundOfTheme() {
  const { themeForeground } = await load('shell/foreground.ts');
  const writes = [];
  const ui = { terminal: { write: (data) => writes.push(data) }, fullRedraws: 1 };
  const green = { getFgAnsi: () => '\x1b[38;2;27;255;128m', colors: { text: { kind: 'rgb', r: 0x1b, g: 0xff, b: 0x80 } } };
  const ownText = { getFgAnsi: () => '\x1b[39m', colors: {} };
  let current;
  const fg = themeForeground(() => current);
  // No session: nothing.
  fg.follow(ui);
  await turn();
  assert.deepEqual(writes, []);
  current = green;
  fg.follow(ui);
  assert.deepEqual(writes, ['\x1b]10;rgb:1b/ff/80\x07']);
  // Pi counts a full redraw after it has drawn the frame: sent again once the frame is out.
  ui.fullRedraws = 2;
  await turn();
  assert.deepEqual(writes, ['\x1b]10;rgb:1b/ff/80\x07', '\x1b]10;rgb:1b/ff/80\x07']);
  fg.follow(ui);
  await turn();
  assert.equal(writes.length, 2, 'same colour, no redraw: not sent');
  // A theme that leaves the text to the terminal gives the terminal its colour back.
  current = ownText;
  fg.follow(ui);
  assert.equal(writes.at(-1), '\x1b]110\x07');
  await turn();
  assert.equal(writes.length, 3);
  current = green;
  fg.follow(ui);
  await turn();
  fg.release(false);
  assert.equal(writes.at(-1), '\x1b]110\x07');
}

async function mount() {
  const { createMount } = await load('shell/mount.ts');
  const BASE = Symbol.for('pie-boy.base-root');
  const CARRY = Symbol.for('pie-boy.carry-tabs-shown');
  const screenOf = (root) => {
    const terminal = { columns: 120, rows: 30, write() {}, hideCursor() {}, showCursor() {}, stop() {} };
    const screen = new tui.TuiAltScreen(terminal, true);
    screen.altScreenActive = true;
    screen.setLayoutRoot(root);
    return screen;
  };
  const transcript = new tui.ScrollView(new tui.Text('Pi transcript'), { primary: true });
  const dock = new tui.Container();
  const piRoot = new tui.VStack([transcript, dock]);
  const screen = screenOf(piRoot);
  const live = () => screen.layoutRoot;
  let key = 'a';
  const make = (ui = screen) => {
    const seen = { builds: [], told: 0, replaced: 0, notes: [] };
    const m = createMount({
      tui: () => ui,
      shownPage: () => ({ key, build: (around) => {
        assert.equal(around, dock, 'built around Pi\'s dock');
        seen.builds.push(key);
        return new tui.VStack([new tui.Text('PAGE ' + key), around]);
      } }),
      tabsWork: () => true,
      notify: (message, type) => seen.notes.push([message, type]),
      shownChanged: () => seen.told++,
      piScreenReplaced: () => seen.replaced++,
    });
    return { m, seen };
  };
  const resizes = () => process.stdout.listenerCount('resize');
  const before = resizes();
  delete globalThis[CARRY];
  try {
    // Attach: Pi's root found, the shown page put on screen around Pi's dock.
    const { m, seen } = make();
    assert.equal(m.tabsShown(), false);
    assert.equal(m.transcript(), undefined);
    m.start();
    m.start();
    assert.equal(resizes(), before + 1, 'listens to resizes once');
    m.attach();
    assert.equal(m.tabsShown(), true);
    assert.deepEqual([seen.told, seen.replaced, seen.builds], [1, 1, ['a']]);
    assert.equal(m.transcript(), transcript);
    assert.notEqual(live(), piRoot);
    assert.equal(live()[BASE], piRoot);
    // A root per page, built once.
    m.showPage();
    key = 'b';
    m.showPage();
    key = 'a';
    m.showPage();
    assert.deepEqual(seen.builds, ['a', 'b']);
    assert.equal(seen.told, 1, 'told when the tabs come or go only');
    // Pi mounts its own root again (a mode switch): the next editor frame puts the tabs back.
    screen.setLayoutRoot(piRoot);
    m.onEditorFrame();
    await Promise.resolve();
    assert.equal(live()[BASE], piRoot);
    // Pi's root found again through a root of the tabs; the same root is not replaced.
    m.attach();
    assert.equal(seen.replaced, 1);
    const other = make();
    other.m.attach();
    assert.equal(other.m.transcript(), transcript, 'unwrapped from the tabs\' root');
    assert.deepEqual([other.seen.replaced, other.seen.builds], [1, ['a']]);

    // Shut down for /reload or a session switch: the tabs carry over to the next
    // instance, and Pi's root is back.
    m.detach('reload');
    assert.equal(globalThis[CARRY], true);
    assert.equal(live(), piRoot);
    assert.equal(resizes(), before);
    // The next instance takes it once, before anything is shown, telling no one.
    const next = make();
    next.m.takeCarry();
    assert.equal(next.m.tabsShown(), true);
    assert.equal(next.seen.told, 0);
    assert.equal(CARRY in globalThis, false);
    globalThis[CARRY] = true;
    next.m.takeCarry();
    assert.equal(globalThis[CARRY], true, 'taken once');
    delete globalThis[CARRY];
    next.m.attach();
    assert.equal(next.seen.told, 0, 'shown already');
    // A session without the fullscreen TUI: the tabs are not shown.
    next.m.markHidden();
    assert.deepEqual([next.m.tabsShown(), next.seen.told], [false, 1]);
    // Quitting carries nothing over.
    next.m.detach('quit');
    assert.equal(CARRY in globalThis, false);
    // Shut down while not shown: nothing either.
    other.m.markHidden();
    other.m.detach('reload');
    assert.equal(CARRY in globalThis, false);

    // session_start takes the carry over too.
    globalThis[CARRY] = true;
    const started = make();
    started.m.start();
    assert.equal(started.m.tabsShown(), true);
    started.m.detach('quit');
    assert.equal(CARRY in globalThis, false);
    assert.equal(resizes(), before);

    // Pi's regular (not fullscreen) screen, which pie-boy does not support: no tabs.
    let ui = screen;
    const regular = make({ get terminal() { return ui.terminal; } });
    globalThis[CARRY] = true;
    regular.m.takeCarry();
    regular.m.attach();
    assert.equal(regular.m.tabsShown(), false);
    const switched = createMount({ tui: () => ui, shownPage: () => ({ key, build: (around) => new tui.VStack([around]) }), tabsWork: () => true, notify() {}, shownChanged() {}, piScreenReplaced() {} });
    switched.attach();
    assert.equal(switched.tabsShown(), true);
    ui = {};
    switched.onEditorFrame();
    assert.equal(switched.tabsShown(), false, 'switched to the regular screen');
    ui = screen;
    switched.detach('quit');

    // Pi's root of another shape: no tabs, and a warning once.
    const odd = make(screenOf(new tui.VStack([new tui.Text('one child')])));
    odd.m.attach();
    odd.m.attach();
    assert.equal(odd.m.tabsShown(), false);
    assert.deepEqual(odd.seen.notes, [["pie-boy: Pi's fullscreen layout has an unexpected shape; tabs are disabled", 'warning']]);
    assert.deepEqual(odd.seen.builds, []);
  } finally {
    delete globalThis[CARRY];
    for (const listener of process.stdout.listeners('resize').slice(before)) process.stdout.off('resize', listener);
  }
}

export default async function shellParts() {
  themes.setThemeInstance(theme);
  await redraw();
  await toolImages();
  await foregroundOfTheme();
  await mount();
}

