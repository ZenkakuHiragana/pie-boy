// THINKING shows the whole thinking text, and a delta wraps again only what changed.
import assert from 'node:assert/strict';
import { harness, load, plain, renderLayoutFrame } from './support.mjs';

export default async function () {
  await load('panels/thinking.ts');
  const { PANELS } = await load('panels/registry.ts');
  const { toolData, setupTools } = await load('features/tools.ts');
  const { appendThinking, thinkingLines } = await load('state/tools.ts');
  const h = await harness();
  setupTools({ on() {} }, { state: h.state, requestRender() {} });
  const data = toolData(h.state);
  const panel = PANELS.get('thinking')({ ...h.panelEnv, focusPanel: () => {}, tui: () => undefined, renderersFor: () => undefined });
  const rows = () => {
    renderLayoutFrame(panel.component, 60, 8, () => {});
    return renderLayoutFrame(panel.component, 60, 8, () => {}).lines.slice(1).map(plain).map((row) => row.replace(/[│┃]\s*$/, '').trim()).filter(Boolean);
  };
  assert.deepEqual(rows(), ['-- no thinking yet --']);

  appendThinking(data, 'first line\nsec');
  appendThinking(data, 'ond line\n\nthird');
  assert.deepEqual(data.thinking, ['first line', 'second line', '', 'third']);
  assert.deepEqual(rows(), ['first line', 'second line', 'third']);
  // The blank line between paragraphs is drawn.
  const drawn = () => renderLayoutFrame(panel.component, 60, 8, () => {}).lines.slice(1, 5).map(plain).map((row) => row.replace(/[│┃]\s*$/, '').trim());
  assert.deepEqual(drawn(), ['first line', 'second line', '', 'third']);

  // A long text: the start is not dropped, and the end stays in view as it grows.
  for (let i = 0; i < 20000; i++) appendThinking(data, `\nthought ${i} ${'word '.repeat(20)}`);
  const t0 = performance.now();
  for (let i = 0; i < 50; i++) {
    appendThinking(data, ' more');
    rows();
  }
  const perDelta = (performance.now() - t0) / 50;
  assert.ok(perDelta < 20, `a delta takes ${perDelta.toFixed(1)} ms with ${data.thinking.length} lines`);
  assert.match(rows().at(-1), /more$/);
  assert.equal(data.thinking[0], 'first line');
  panel.scroll.scrollToStart();
  assert.equal(rows()[0], 'first line');

  // The finished message's text replaces the streamed one: its thinking blocks, a blank line apart.
  assert.deepEqual(thinkingLines({ role: 'assistant', content: [{ type: 'thinking', thinking: 'a\nb' }, { type: 'text', text: 'x' }, { type: 'thinking', thinking: 'c' }] }), ['a', 'b', '', 'c']);
  assert.deepEqual(thinkingLines({ role: 'assistant', content: [{ type: 'text', text: 'x' }] }), []);
  console.log('thinking assertions passed');
}
