// A running call in EXEC LOG counts from when it started, not from when the log was first drawn;
// its clock stops when it ends off screen, while the panel is not drawn, or leaves the log. A call opened stays open
// when its component is let go off screen and made again.
import assert from 'node:assert/strict';
import { api, harness, load, plain, renderLayoutFrame } from './support.mjs';

export default async function () {
  await load('panels/tools.ts');
  const { PANELS } = await load('panels/registry.ts');
  const { toolData, setupTools } = await load('features/tools.ts');
  const { pushLog, updateLog, toolResult, toggleLog, rebuildFromBranch } = await load('state/tools.ts');

  // Pi's renderers draw with its global theme.
  api.initTheme('dark');
  const h = await harness();
  const handlers = new Map();
  setupTools({ on(name, handler) { handlers.set(name, handler); } }, { state: h.state, requestRender() {} });
  const bash = api.createBashToolDefinition(process.cwd());
  let renders = 0;
  const ui = { requestRender() { renders++; } };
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

  // A call that ends while scrolled off screen: its renderer's clock (a 1 s timer) stops.
  /** Requests to render while waiting a little over the timer's second. */
  const ticks = async () => {
    renders = 0;
    await new Promise((resolve) => setTimeout(resolve, 1300));
    return renders;
  };
  for (let i = 0; i < 30; i++) {
    pushLog(data, `o${i}`, 'bash', { command: `echo ${i}` });
    updateLog(data, `o${i}`, toolResult({ content: [{ type: 'text', text: 'x' }] }, false, 10), false);
  }
  pushLog(data, 'c2', 'bash', { command: 'sleep 200' }, Date.now() - 5000);
  updateLog(data, 'c2', toolResult({ content: [{ type: 'text', text: 'working' }] }, false), true);
  assert.match(text(), /Elapsed/);
  assert.ok((await ticks()) > 0, 'a running call on screen ticks');
  panel.list.toStart();
  assert.doesNotMatch(text(), /sleep 200/);
  updateLog(data, 'c2', toolResult({ content: [{ type: 'text', text: 'done' }] }, false, 6000), false);
  text();
  assert.equal(await ticks(), 0, 'a call that ended off screen stops ticking');
  panel.list.toEnd();
  assert.match(text(), /sleep 200[\s\S]*Took 6/);

  // A running call that leaves the log (built again for another branch) stops ticking.
  pushLog(data, 'c3', 'bash', { command: 'sleep 300' }, Date.now() - 5000);
  updateLog(data, 'c3', toolResult({ content: [{ type: 'text', text: 'working' }] }, false), true);
  assert.match(text(), /Elapsed/);
  data.log.length = 0;
  text();
  assert.equal(await ticks(), 0, 'a call gone from the log stops ticking');

  // A call that ends while EXEC LOG is not drawn at all (another tab): its clock stops too.
  pushLog(data, 'c4', 'bash', { command: 'sleep 400' }, Date.now() - 5000);
  updateLog(data, 'c4', toolResult({ content: [{ type: 'text', text: 'working' }] }, false), true);
  panel.list.toEnd();
  assert.match(text(), /sleep 400/);
  updateLog(data, 'c4', toolResult({ content: [{ type: 'text', text: 'done' }] }, false, 6000), false);
  assert.equal(await ticks(), 0, 'a call that ended while the panel was not drawn stops ticking');

  // Opened, scrolled off (its component let go), and back: still open.
  const output = Array.from({ length: 40 }, (_, line) => `output line ${line}`).join('\n');
  pushLog(data, 'big', 'bash', { command: 'seq 40' });
  updateLog(data, 'big', toolResult({ content: [{ type: 'text', text: output }] }, false, 5), false);
  for (let i = 0; i < 30; i++) {
    pushLog(data, `after${i}`, 'bash', { command: `echo ${i}` });
    updateLog(data, `after${i}`, toolResult({ content: [{ type: 'text', text: 'x' }] }, false, 10), false);
  }
  toggleLog(data.log.find((item) => item.id === 'big'));
  const tall = () => {
    renderLayoutFrame(panel.component, 80, 60, () => {});
    return renderLayoutFrame(panel.component, 80, 60, () => {}).lines.map(plain).join('\n');
  };
  panel.list.toEnd();
  for (let i = 0; i < 31; i++) panel.list.move(-1);
  assert.match(tall(), /output line 0\b/, 'open: its first line shows');
  panel.list.toEnd();
  tall();
  tall();
  for (let i = 0; i < 31; i++) panel.list.move(-1);
  assert.match(tall(), /output line 0\b/, 'still open after its component was made again');
  // An interrupted assistant response can contain a call that never ran.
  for (const [stopReason, errorMessage, expected] of [
    ['aborted', undefined, 'Operation aborted'],
    ['error', 'Provider disconnected', 'Provider disconnected'],
    ['error', undefined, 'Error'],
  ]) {
    const call = { type: 'toolCall', id: 'pending', name: 'bash', arguments: { command: 'echo pending' } };
    const message = { role: 'assistant', stopReason, errorMessage, content: [call] };
    const scenario = errorMessage ?? stopReason;
    rebuildFromBranch(data, { getLeafEntry: () => ({ type: 'message', parentId: null, message }) });
    assert.deepEqual(data.tools.map(tool => tool.status), ['unfinished'], scenario);
    assert.deepEqual([data.ok, data.failed, data.logOk, data.logFailed], [0, 0, 0, 0], scenario);
    assert.equal(data.log[0].result, undefined, 'the assistant interruption is not a tool result');
    const screen = text();
    assert.ok(screen.includes(expected), `${scenario}: expected ${expected} in:
${screen}`);
    assert.doesNotMatch(screen, /Elapsed/, scenario);
    assert.equal(data.clocks.size, 0, scenario);
  }
  // Shutdown can precede the final result. Do not leave Pi's redraw interval running.
  pushLog(data, 'shutdown', 'bash', { command: 'sleep 10' }, Date.now() - 5000);
  updateLog(data, 'shutdown', toolResult({ content: [{ type: 'text', text: 'working' }] }, false), true);
  try {
    assert.match(text(), /Elapsed/);
    assert.ok(data.clocks.size > 0);
    await handlers.get('session_shutdown')?.();
    assert.equal(await ticks(), 0, 'no renderer ticks after session shutdown');
    assert.equal(data.clocks.size, 0);
  } finally {
    rebuildFromBranch(data, { getLeafEntry: () => undefined });
  }
  console.log('exec log timer assertions passed');
}
