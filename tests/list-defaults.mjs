// Lists select an item from the start: the first (a list being read follows its first),
// the newest call in EXEC LOG, the model in use in MODELS.
import assert from 'node:assert/strict';
import { harness, load, theme } from './support.mjs';

export default async function () {
  const { Selection } = await load('panels/common.ts');
  for (const path of ['panels/tools.ts', 'panels/models.ts']) await load(path);
  const { PANELS } = await load('panels/registry.ts');
  const { toolData } = await load('features/tools.ts');
  const { setupModels, models } = await load('features/models.ts');

  // The default follows the list until an item is selected, and comes back when it goes.
  const items = ['b'];
  const acted = [];
  const list = new Selection(() => items, (index) => acted.push(items[index]));
  assert.equal(new Selection(() => [], () => {}).index, -1);
  assert.equal(list.index, 0);
  items.unshift('a');
  assert.equal(list.selectedKey, 'a', 'a list being read: its first item now');
  list.activate();
  assert.deepEqual(acted, ['a']);
  list.move(1);
  assert.equal(list.selectedKey, 'b');
  items.unshift('z');
  assert.equal(list.selectedKey, 'b', 'a selected item stays selected');
  items.splice(items.indexOf('b'), 1);
  assert.equal(list.selectedKey, 'z', 'once it went, the default');

  const h = await harness();
  const env = { ...h.panelEnv, focusPanel: () => {}, tui: () => undefined, renderersFor: () => undefined };
  // EXEC LOG: the newest call, the last, also as calls come.
  const log = toolData(h.state).log;
  log.push({ id: 'c1' }, { id: 'c2' });
  const execLog = PANELS.get('toollog')(env).list;
  assert.equal(execLog.selectedKey, 'c2');
  log.push({ id: 'c3' });
  assert.equal(execLog.selectedKey, 'c3');
  log.length = 0;

  // MODELS: the model in use, else the first listed.
  const model = (id) => ({ provider: 'p', id, api: 'test', name: id, contextWindow: 1000, maxTokens: 100, reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } });
  const [alpha, beta] = [model('alpha'), model('beta')];
  const state = {};
  let current = beta;
  const ctx = { modelRegistry: { getAvailable: () => [alpha, beta] }, get scopedModels() { return []; }, get model() { return current; } };
  setupModels({ on() {}, getThinkingLevel: () => 'off' }, { state, context: () => ctx, changed() {} });
  const modelList = PANELS.get('modellist')({ ...env, state, theme: () => theme }).list;
  assert.equal(modelList.selectedKey, 'p/beta');
  current = model('gamma');
  models(state);
  assert.equal(modelList.selectedKey, 'p/alpha', 'a model in use that is not listed: the first');
  console.log('list default selection assertions passed');
}
