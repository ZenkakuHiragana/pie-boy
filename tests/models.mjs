// DATA › MODELS: the list starts scoped when the session has scoped models and `s`
// switches it; the lists are read again when Pi's change; the detail shows the picked
// model; and a switch Pi refuses or rejects is told beside that model.
import assert from 'node:assert/strict';
import { load, plain, renderLayoutFrame, theme } from './support.mjs';

export default async function () {
  const { setupModels, models, shownModels, modelFilter } = await load('features/models.ts');
  await load('panels/models.ts');
  const { PANELS } = await load('panels/registry.ts');
  const model = (provider, id, extra = {}) => ({ provider, id, api: 'test', name: id.toUpperCase(), contextWindow: 200_000, maxTokens: 32_000, reasoning: false, input: ['text'], cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }, ...extra });
  const alpha = model('a', 'alpha', { reasoning: true, input: ['text', 'image'] });
  const beta = model('b', 'beta');
  let available = [alpha, beta];
  let scoped = [{ model: { ...beta } }];
  let current = alpha;
  let thinking = 'high';
  let setModel = async () => true;
  const handlers = new Map();
  const state = {};
  const ctx = { modelRegistry: { getAvailable: () => available }, get scopedModels() { return scoped; }, get model() { return current; } };
  setupModels({ on: (name, fn) => handlers.set(name, fn), getThinkingLevel: () => thinking, setModel: (target) => setModel(target) },
    { state, context: () => ctx, changed: (data) => { data.version++; } });
  const env = { state, theme: () => theme, focused: () => true, now: () => 0, every: () => 0, redrawAt: () => {}, focusPanel: () => {}, cwd: () => '' };
  const list = PANELS.get('modellist')(env);
  const detail = PANELS.get('modeldetail')(env);
  const frame = (panel) => {
    renderLayoutFrame(panel.component, 70, 16, () => {});
    return renderLayoutFrame(panel.component, 70, 16, () => {}).lines.map(plain).join('\n');
  };

  // Scoped first, as /model starts; a scoped model is the available one of the same key, as Pi re-registered it.
  let data = models(state);
  assert.equal(modelFilter(data), 'scoped');
  assert.equal(shownModels(data)[0].model, beta);
  assert.match(list.title(), /^MODELS {2}SCOPED 1 {2}· {2}s: all$/);
  assert.match(frame(detail), /BETA/, 'the model in use is not listed: the first listed');
  const version = data.version;
  assert.equal(models(state).version, version, 'the same lists: the same version');
  thinking = 'low';
  assert.equal(models(state).version, version + 1, 'a new thinking level: a new version');

  // `s` shows all; the model in use is picked, its level marked among those it has.
  assert.equal(list.list.key('s'), true);
  assert.match(list.title(), /ALL 2 {2}· {2}s: scoped/);
  let text = frame(list);
  assert.match(text, /◆● a\/alpha +200k/);
  assert.match(text, / ○ b\/beta +200k/);
  text = frame(detail);
  assert.match(text, /MODEL {2}a\/alpha/);
  assert.match(text, /a\/alpha {2}· {2}in use/);
  assert.match(text, /INPUT +text, image/);
  assert.match(text, /COST +\$3 in · \$15 out · per 1M tokens/);
  assert.match(text, /CACHE +\$0\.3 read · \$3\.75 write/);
  assert.match(text, /off {2}minimal {2}\[low\] {2}medium {2}high/);

  // Picking another model shows it; a picked model the shown list no longer has is unpicked.
  list.list.move(1);
  text = frame(detail);
  assert.match(text, /b\/beta {2}· {2}enter or click to switch/);
  assert.match(text, /THINKING\n +off\b/);
  available = [alpha];
  frame(list);
  assert.match(frame(detail), /MODEL {2}a\/alpha/);

  // A switch Pi refuses, or rejects, is told beside the model; a new switch clears it.
  available = [alpha, beta];
  frame(list);
  list.list.move(1);
  setModel = async () => false;
  list.list.activate();
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(frame(detail), /No authentication is configured for b\./);
  setModel = async () => { throw new Error('cannot read the key'); };
  list.list.activate();
  await new Promise((resolve) => setImmediate(resolve));
  text = frame(detail);
  assert.match(text, /cannot read the key/);
  assert.doesNotMatch(text, /No authentication/);
  list.list.move(-1);
  assert.doesNotMatch(frame(detail), /cannot read the key/, 'the failure is told beside b/beta only');
  list.list.move(1);
  assert.match(frame(detail), /cannot read the key/);
  // A new switch to the same model clears the failure as it starts; when it succeeds, none is told.
  let succeed;
  setModel = () => new Promise((resolve) => { succeed = resolve; });
  list.list.activate();
  assert.doesNotMatch(frame(detail), /cannot read the key/, 'the failure clears as the new switch starts');
  succeed(true);
  await new Promise((resolve) => setImmediate(resolve));
  text = frame(detail);
  assert.match(text, /b\/beta {2}· {2}enter or click to switch/);
  assert.doesNotMatch(text, /cannot read the key|No authentication/, 'a successful switch leaves no failure');
  // An earlier attempt reports a failure only after a retry has succeeded.
  for (const outcome of ['missing credentials', 'rejected']) {
    const first = Promise.withResolvers();
    setModel = () => first.promise;
    list.list.activate();
    setModel = async () => true;
    list.list.activate();
    await new Promise(resolve => setImmediate(resolve));
    if (outcome === 'rejected') first.reject(new Error('old failure'));
    else first.resolve(false);
    await new Promise(resolve => setImmediate(resolve));
    assert.doesNotMatch(frame(detail), /old failure|No authentication/, outcome);
  }
  let asked = 0;
  setModel = async () => { asked++; return true; };
  list.list.move(-1);
  list.list.activate();
  assert.equal(asked, 0, 'the model in use is not switched to');

  // No scoped models: the list starts with all; scoped and empty, it says how to set them.
  scoped = [];
  thinking = 'off';
  const fresh = {};
  setupModels({ on() {}, getThinkingLevel: () => thinking, setModel: async () => true }, { state: fresh, context: () => ctx, changed: (data) => { data.version++; } });
  assert.equal(modelFilter(models(fresh)), 'all');
  const freshList = PANELS.get('modellist')({ ...env, state: fresh });
  freshList.list.key('s');
  assert.match(frame(freshList), /no scoped models \(\/scoped-models sets them\)/);
  console.log('models assertions passed');
}
