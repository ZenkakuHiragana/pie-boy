// MAP › SESSIONS: which files are listed (sessions of this directory, the one in progress
// first), what a session's title is (its latest name, else the first line of its first
// message), and switching to a session: only one the list shows, only while the agent is idle.
import { open } from 'node:fs/promises';
import { mock } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { load, plain, renderLayoutFrame, theme } from './support.mjs';

export default async function () {
  const { setupSessions, sessions, refreshSessions, wantTitles } = await load('features/sessions.ts');
  await load('panels/sessions.ts');
  const { PANELS } = await load('panels/registry.ts');
  const root = mkdtempSync(join(process.env.PI_SCRATCHPAD, 'sessions-'));
  const dir = join(root, 'sessions');
  const cwd = join(root, 'work');
  mkdirSync(dir);
  const header = (extra = {}) => ({ type: 'session', version: 3, id: 'h', timestamp: new Date(0).toISOString(), cwd, ...extra });
  const message = (content, role = 'user') => ({ type: 'message', id: 'm', parentId: null, timestamp: new Date(0).toISOString(), message: { role, content, timestamp: 0 } });
  const name = (text) => ({ type: 'session_info', id: 'n', parentId: null, timestamp: new Date(0).toISOString(), name: text });
  let age = 0;
  /** A session file of these lines, each newer than the last written. */
  const write = (file, lines) => {
    const path = join(dir, file);
    writeFileSync(path, lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n') + '\n');
    utimesSync(path, 1_000_000 + age, 1_000_000 + age++);
    return path;
  };
  // The latest name wins; a message whose text is the word session_info is no name.
  write('named.jsonl', [header(), message('first message'), name('Old'), name('  New  '), message('session_info'), message('later')]);
  write('cleared.jsonl', [header(), message([{ type: 'image' }, { type: 'text', text: '\n\n  hello\tthere\nsecond line' }]), name('Gone'), name('')]);
  write('empty.jsonl', [header()]);
  write('not-a-session.jsonl', [message('no header')]);
  write('elsewhere.jsonl', [header({ cwd: join(root, 'other') }), message('another directory')]);
  write('forked.jsonl', [header({ parentSession: 'named.jsonl' }), message('a fork', 'assistant'), message('from the fork')]);
  const current = write('current.jsonl', [header(), message('in progress')]);

  const handlers = new Map();
  let command;
  let sent = [];
  let commands = [{ name: 'pie-boy-session' }];
  const pi = {
    on: (event, fn) => handlers.set(event, fn),
    registerCommand: (_name, options) => { command = options; },
    getCommands: () => commands,
    sendUserMessage: async (text) => { sent.push(text); },
  };
  const state = {};
  const ctx = { sessionManager: { getCwd: () => cwd, getSessionDir: () => dir, getSessionFile: () => current } };
  let shown = true, onShown = () => {};
  setupSessions(pi, { state, shows: (id) => shown && id === 'sessions', onShownChange: (fn) => { onShown = fn; }, context: () => ctx, changed: (data) => { data.version++; } });
  onShown();
  const panel = PANELS.get('sessions')({ state, theme: () => theme, focused: () => true });
  const frame = () => {
    renderLayoutFrame(panel.component, 60, 20, () => {});
    return renderLayoutFrame(panel.component, 60, 20, () => {}).lines.map(plain);
  };
  /** Draw until the list is read and every title drawn is. */
  const settle = async () => {
    for (let tries = 0; tries < 200; tries++) {
      frame();
      const data = sessions(state);
      if (!data.loading && !data.stale && data.sessions.every((session) => session.title !== undefined)) return frame();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.fail('the sessions were not read');
  };
  try {
    const lines = await settle();
    assert.deepEqual(sessions(state).sessions.map((session) => [session.title, session.active, session.forked]), [
      ['in progress', true, false],
      ['from the fork', false, true],
      ['(no messages)', false, false],
      ['hello there', false, false],
      ['New', false, false],
    ], 'sessions of this directory only, the one in progress first, then the newest');
    const text = lines.join('\n');
    assert.match(text, /◆in progress\s*\n▌ +ACTIVE · \d+B\n/);
    assert.match(text, /from the fork\s*\n +1970-01-12 · \d+B · forked\n/, 'a date past a month');

    // Enter switches through the command; the session in progress, or without the command, nothing is sent.
    panel.list.activate();
    assert.deepEqual(sent, [], 'the session in progress');
    panel.list.move(1);
    panel.list.activate();
    assert.deepEqual(sent, [`/pie-boy-session ${join(dir, 'forked.jsonl')}`]);
    commands = [];
    panel.list.activate();
    assert.equal(sent.length, 1, 'without the command the path would go to the model');

    // The command switches only to a listed session, and only while the agent is idle.
    const notes = [];
    let switched;
    let idle = false;
    const commandCtx = { isIdle: () => idle, ui: { notify: (text) => notes.push(text) }, switchSession: async (path) => { switched = path; } };
    await command.handler(join(dir, 'forked.jsonl'), commandCtx);
    assert.match(notes.pop(), /Wait for the agent/);
    idle = true;
    await command.handler(join(dir, 'elsewhere.jsonl'), commandCtx);
    assert.match(notes.pop(), /not in the session list/);
    await command.handler(` ${join(dir, 'forked.jsonl')} `, commandCtx);
    assert.equal(switched, join(dir, 'forked.jsonl'));

    // The end of a run reads the list again.
    write('newer.jsonl', [header(), message('newest')]);
    handlers.get('agent_end')();
    await settle();
    assert.equal(sessions(state).sessions[1].title, 'newest');

    // A session renamed (/name writes to its file, then Pi tells): its title is read again.
    appendFileSync(join(dir, 'named.jsonl'), `${JSON.stringify(name('Renamed'))}\n`);
    handlers.get('session_info_changed')();
    await settle();
    assert.ok(sessions(state).sessions.some((session) => session.title === 'Renamed'), 'the new name');
    assert.ok(!sessions(state).sessions.some((session) => session.title === 'New'));

    // Opening the panel again reads the list: a session another pi made while it was not shown appears.
    write('reopened.jsonl', [header(), message('made elsewhere')]);
    frame();
    onShown();
    assert.equal(sessions(state).loading, false);
    assert.equal(sessions(state).stale, false);
    assert.ok(!sessions(state).sessions.some((session) => session.title === 'made elsewhere'), 'not read while open');
    shown = false;
    onShown();
    rmSync(join(dir, 'newer.jsonl'));
    appendFileSync(join(dir, 'named.jsonl'), JSON.stringify(name('Renamed elsewhere')) + '\n');
    shown = true;
    onShown();
    await settle();
    assert.ok(sessions(state).sessions.some((session) => session.title === 'made elsewhere'), 'read again on reopen');

    const titles = sessions(state).sessions.map((item) => item.title);
    assert.ok(titles.includes('Renamed elsewhere'));
    assert.ok(!titles.includes('newest'));

    // A name written across the boundary of the megabyte read at a time still names the session.
    const start = [header(), message('big first')].map((line) => JSON.stringify(line) + '\n').join('');
    const filler = (text) => JSON.stringify(message(text, 'assistant')) + '\n';
    const boundary = 1024 * 1024;
    // The name line starts 12 bytes before the boundary, which falls inside "session_info".
    write('big.jsonl', [header(), message('big first'), message('x'.repeat(boundary - 12 - Buffer.byteLength(start + filler(''))), 'assistant'), name('Across the boundary')]);
    handlers.get('agent_end')();
    await settle();
    assert.equal(sessions(state).sessions.find((session) => session.path.endsWith('big.jsonl')).title, 'Across the boundary');

    // A rescan can replace the file while its old title is still arriving.
    const path = write('race.jsonl', [header(), name('Earlier')]);
    const rescan = async () => {
      handlers.get('session_info_changed')();
      refreshSessions(state);
      while (sessions(state).loading) await new Promise(resolve => setImmediate(resolve));
      return sessions(state).sessions.find(item => item.path === path);
    };
    const earlier = await rescan();
    const handle = await open(path);
    const prototype = Object.getPrototypeOf(handle);
    await handle.close();
    const read = prototype.read;
    const received = Promise.withResolvers(), release = Promise.withResolvers();
    const once = mock.method(prototype, 'read', async function (...args) {
      const result = await read.apply(this, args);
      received.resolve();
      await release.promise;
      return result;
    }, { times: 1 });
    try {
      wantTitles(state, [earlier]);
      await received.promise;
      appendFileSync(path, JSON.stringify(name('Renamed during read')) + '\n');
      assert.equal((await rescan()).title, undefined);
    } finally {
      once.mock.restore();
      release.resolve();
    }
    await settle();
    assert.equal(sessions(state).sessions.find(item => item.path === path).title, 'Renamed during read');

    // A session folder that cannot be read says why.
    const broken = {};
    const brokenCtx = { sessionManager: { ...ctx.sessionManager, getSessionDir: () => current } };
    setupSessions(pi, { state: broken, onShownChange() {}, context: () => brokenCtx, changed: (data) => { data.version++; } });
    const brokenPanel = PANELS.get('sessions')({ state: broken, theme: () => theme, focused: () => false });
    for (let tries = 0; tries < 200 && !sessions(broken).error; tries++) {
      renderLayoutFrame(brokenPanel.component, 60, 6, () => {});
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    renderLayoutFrame(brokenPanel.component, 60, 6, () => {});
    assert.match(renderLayoutFrame(brokenPanel.component, 60, 6, () => {}).lines.map(plain).join('\n'), /ENOTDIR/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  console.log('sessions assertions passed');
}
