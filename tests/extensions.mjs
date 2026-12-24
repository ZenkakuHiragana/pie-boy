// DATA › EXTENSIONS: the title counts the list read, and a read that failed shows no count.
// Pi's package manager is replaced by one that answers what the test sets; nothing is read from disk.
import assert from 'node:assert/strict';
import { api, load, plain, renderLayoutFrame, theme } from './support.mjs';

export default async function () {
  const { setupExtensions } = await load('features/extensions.ts');
  await load('panels/extensions.ts');
  const { PANELS } = await load('panels/registry.ts');
  const { DefaultPackageManager } = api;
  const resolve = DefaultPackageManager.prototype.resolve;
  const item = (name, enabled) => ({ path: `/agent/extensions/${name}`, enabled, metadata: { source: 'auto', scope: 'user', baseDir: '/agent' } });
  let answer = async () => ({ extensions: [item('alpha.ts', false), item('beta.ts', true)] });
  DefaultPackageManager.prototype.resolve = function () { return answer(); };
  try {
    const handlers = new Map();
    const state = {};
    let changes = 0;
    setupExtensions({ on: (name, fn) => handlers.set(name, fn) }, {
      state, context: () => ({ cwd: '/work', isProjectTrusted: () => false }), shows: () => true, onShownChange: () => {},
      changed: (data) => { data.version++; changes++; },
    });
    const panel = PANELS.get('extensions')({ state, theme: () => theme, focused: () => false, now: () => 0, every: () => 0, redrawAt: () => {}, cwd: () => '' });
    const frame = () => renderLayoutFrame(panel.component, 60, 8, () => {}).lines.map(plain).join('\n');
    /** Draw until the read the drawing starts has ended. */
    const read = async () => {
      const before = changes;
      frame();
      for (let tries = 0; tries < 100 && changes === before; tries++) await new Promise((r) => setTimeout(r, 10));
      assert.ok(changes > before, 'the list was read');
      return frame();
    };

    let text = await read();
    assert.match(text, /EXTENSIONS {2}1 enabled \/ 2/);
    assert.match(text, /○ extensions\/alpha\.ts\n +● extensions\/beta\.ts/);

    // Read again after a session_start, and fail: the error, and no count from the read before.
    answer = async () => { throw new Error('simulated read failure'); };
    handlers.get('session_start')();
    text = await read();
    assert.match(text, /simulated read failure/);
    assert.doesNotMatch(text, /enabled/);
    assert.match(text, /^\S+ EXTENSIONS \S/);

    // The next read that works counts again.
    answer = async () => ({ extensions: [item('beta.ts', true)] });
    handlers.get('session_start')();
    text = await read();
    assert.match(text, /EXTENSIONS {2}1 enabled \/ 1/);
  } finally {
    DefaultPackageManager.prototype.resolve = resolve;
  }
  console.log('extensions assertions passed');
}
