// SESSIONS says when the list stopped at its limit and older sessions were left out.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { load, theme } from './support.mjs';

export default async function () {
  const { setupSessions, refreshSessions, sessions } = await load('features/sessions.ts');
  await load('panels/sessions.ts');
  const { PANELS } = await load('panels/registry.ts');
  const root = mkdtempSync(join(process.env.PI_SCRATCHPAD || process.env.TEMP || '/tmp', 'sessions-limit-'));
  const cwd = join(root, 'work');
  /** Session files 0 to count - 1, the higher the newer. */
  const write = (count) => {
    for (let i = 0; i < count; i++) {
      const file = join(root, `s${String(i).padStart(3, '0')}.jsonl`);
      writeFileSync(file, JSON.stringify({ type: 'session', version: 3, id: `s${i}`, timestamp: new Date(0).toISOString(), cwd }) + '\n');
      utimesSync(file, 1_000_000 + i, 1_000_000 + i);
    }
  };
  /** The list read from the folder, and the panel's title. */
  const list = async () => {
    const state = {};
    let ended;
    const done = new Promise((resolve) => { ended = resolve; });
    const ctx = { sessionManager: { getCwd: () => cwd, getSessionDir: () => root, getSessionFile: () => undefined } };
    setupSessions({ on() {}, registerCommand() {} }, { state, context: () => ctx, changed: () => { if (!sessions(state).loading) ended(); } });
    refreshSessions(state);
    await done;
    return { ...sessions(state), title: PANELS.get('sessions')({ state, theme: () => theme, focused: () => false }).title() };
  };
  try {
    write(200);
    let result = await list();
    assert.deepEqual([result.sessions.length, result.cut, result.title], [200, false, 'SESSIONS  200']);
    write(201);
    result = await list();
    assert.deepEqual([result.sessions.length, result.cut, result.title], [200, true, 'SESSIONS  newest 200']);
    assert.ok(result.sessions[0].path.endsWith('s200.jsonl') && !result.sessions.some((session) => session.path.endsWith('s000.jsonl')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  console.log('session list limit assertions passed');
}
