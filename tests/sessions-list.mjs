// SESSIONS lists every session of the folder, and reads the title of a session only
// once its row is on screen; a title that cannot be read says why, once; a folder that
// cannot be read shows its error instead of the list.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { load, plain, renderLayoutFrame, theme } from './support.mjs';

export default async function () {
  const { setupSessions, refreshSessions, sessions } = await load('features/sessions.ts');
  await load('panels/sessions.ts');
  const { PANELS } = await load('panels/registry.ts');
  const top = mkdtempSync(join(process.env.PI_SCRATCHPAD || process.env.TEMP || '/tmp', 'sessions-list-'));
  const root = join(top, 'sessions');
  mkdirSync(root);
  const cwd = join(top, 'work');
  /** Session files 0 to count - 1, the higher the newer, each with a first message. */
  const write = (count) => {
    for (let i = 0; i < count; i++) {
      const file = join(root, `s${String(i).padStart(3, '0')}.jsonl`);
      writeFileSync(file, [
        { type: 'session', version: 3, id: `s${i}`, timestamp: new Date(0).toISOString(), cwd },
        { type: 'message', id: `m${i}`, parentId: null, timestamp: new Date(0).toISOString(), message: { role: 'user', content: `hello ${i}`, timestamp: 0 } },
      ].map((line) => JSON.stringify(line)).join('\n') + '\n');
      utimesSync(file, 1_000_000 + i, 1_000_000 + i);
    }
  };
  try {
    write(250);
    // Blank or invalid lines before the header are skipped, as Pi does, in a small file too.
    const header = JSON.stringify({ type: 'session', version: 3, id: 'odd', timestamp: new Date(0).toISOString(), cwd });
    writeFileSync(join(root, 'blank-first.jsonl'), `\n${header}\n`);
    writeFileSync(join(root, 'invalid-first.jsonl'), `not json\n${header}\n`);
    for (const name of ['blank-first.jsonl', 'invalid-first.jsonl']) utimesSync(join(root, name), 1, 1);
    const state = {};
    let changed = () => {};
    let dir = root;
    const events = new Map();
    const ctx = { sessionManager: { getCwd: () => cwd, getSessionDir: () => dir, getSessionFile: () => undefined } };
    setupSessions({ on: (name, fn) => events.set(name, fn), registerCommand() {} }, { state, onShownChange() {}, context: () => ctx, changed: () => changed() });
    const until = (test) => new Promise((resolve) => {
      changed = () => { if (test()) resolve(); };
    });
    const listed = until(() => !sessions(state).loading);
    refreshSessions(state);
    await listed;
    const list = sessions(state).sessions;
    assert.equal(list.length, 252, 'every session is listed');
    assert.ok(['blank-first.jsonl', 'invalid-first.jsonl'].every((name) => list.some((session) => session.path.endsWith(name))));
    assert.ok(list[0].path.endsWith('s249.jsonl'));
    assert.ok(list.every((session) => session.title === undefined), 'no title is read before a row is drawn');

    const panel = PANELS.get('sessions')({ state, theme: () => theme, focused: () => false });
    assert.equal(panel.title(), 'SESSIONS  252');
    const frame = () => {
      renderLayoutFrame(panel.component, 60, 9, () => {});
      return renderLayoutFrame(panel.component, 60, 9, () => {}).lines.map(plain);
    };
    const shown = until(() => sessions(state).sessions.slice(0, 4).every((session) => session.title !== undefined));
    frame();
    await shown;
    assert.match(frame().join('\n'), /hello 249/);
    const read = sessions(state).sessions.filter((session) => session.title !== undefined).length;
    assert.ok(read <= 5, `read the titles of the 4 sessions shown, not ${read}`);

    // A file gone after the list was read: its row says why, and it is not read on every frame.
    // The last session, never on screen yet.
    const gone = sessions(state).sessions.at(-1);
    assert.equal(gone.title, undefined);
    unlinkSync(gone.path);
    panel.list.toEnd();
    const told = until(() => sessions(state).sessions.find((session) => session.path === gone.path)?.unreadable !== undefined);
    frame();
    await told;
    assert.match(frame().join('\n'), /ENOENT/);
    const settled = () => sessions(state).sessions.slice(-4).every((session) => session.title !== undefined || session.unreadable !== undefined);
    if (!settled()) await until(settled);
    let reads = 0;
    changed = () => reads++;
    for (let i = 0; i < 5; i++) frame();
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(reads, 0, 'an unreadable title is not read again on each frame');

    // The folder cannot be read any more: the error shows instead of the list.
    writeFileSync(join(top, 'not-a-folder'), '');
    dir = join(top, 'not-a-folder');
    const failed = until(() => !sessions(state).loading && sessions(state).error !== undefined);
    events.get('agent_end')();
    frame();
    await failed;
    const rows = frame().join('\n');
    assert.match(rows, /ENOTDIR/);
    assert.doesNotMatch(rows, /hello/, 'no stale list under the error');
    assert.equal(panel.title(), 'SESSIONS');
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
  console.log('session list assertions passed');
}
