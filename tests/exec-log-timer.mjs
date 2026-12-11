// A running call in EXEC LOG counts from when it started, not from when the log was first drawn.
import assert from 'node:assert/strict';
import { api, harness, load, plain, renderLayoutFrame } from './support.mjs';

export default async function () {
  await load('panels/tools.ts');
  const { PANELS } = await load('panels/registry.ts');
  const { toolData, setupTools } = await load('features/tools.ts');
  const { pushLog, updateLog, toolResult } = await load('state/tools.ts');

  // Pi's renderers draw with its global theme.
  api.initTheme('dark');
  const h = await harness();
  setupTools({ on() {} }, { state: h.state, requestRender() {} });
  const bash = api.createBashToolDefinition(process.cwd());
  const ui = { requestRender() {} };
  const env = { ...h.panelEnv, focusPanel: () => {}, tui: () => ui, renderersFor: () => bash, cwd: () => process.cwd() };
  const data = toolData(h.state);
  pushLog(data, 'c1', 'bash', { command: 'sleep 100' }, Date.now() - 65_000);
  updateLog(data, 'c1', toolResult({ content: [{ type: 'text', text: 'working' }] }, false), true);
  const panel = PANELS.get('toollog')(env);
  // A sized panel learns its height from its first frame.
  const text = () => {
    renderLayoutFrame(panel.component, 80, 12, () => {});
    return renderLayoutFrame(panel.component, 80, 12, () => {}).lines.map(plain).join('\n');
  };
  assert.match(text(), /Elapsed 1m 5s/, 'drawn for the first time a minute after the call started');
  // The final result stops the renderer's clock.
  updateLog(data, 'c1', toolResult({ content: [{ type: 'text', text: 'done' }] }, false, 66_000), false);
  assert.match(text(), /Took 1m 6s/);
  data.log.length = 0;
  console.log('exec log timer assertions passed');
}
