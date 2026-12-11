// SESSIONS lists every session of the folder, and reads the title of a session only
// once its row is drawn.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { load, plain, renderLayoutFrame, theme } from './support.mjs';

export default async function () {
  const { setupSessions, refreshSessions, sessions } = await load('features/sessions.ts');
  await load('panels/sessions.ts');
  const { PANELS } = await load('panels/registry.ts');
  const root = mkdtempSync(join(process.env.PI_SCRATCHPAD || process.env.TEMP || '/tmp', 'sessions-list-'));
  const cwd = join(root, 'work');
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
    const state = {};
    let changed = () => {};
    const ctx = { sessionManager: { getCwd: () => cwd, getSessionDir: () => root, getSessionFile: () => undefined } };
    setupSessions({ on() {}, registerCommand() {} }, { state, context: () => ctx, changed: () => changed() });
    const until = (test) => new Promise((resolve) => {
      changed = () => { if (test()) resolve(); };
    });
    const listed = until(() => !sessions(state).loading);
    refreshSessions(state);
    await listed;
    const list = sessions(state).sessions;
    assert.equal(list.length, 250, 'every session is listed');
    assert.ok(list[0].path.endsWith('s249.jsonl'));
    assert.ok(list.every((session) => session.title === undefined), 'no title is read before a row is drawn');

    const panel = PANELS.get('sessions')({ state, theme: () => theme, focused: () => false });
    assert.equal(panel.title(), 'SESSIONS  250');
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
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  console.log('session list assertions passed');
}
