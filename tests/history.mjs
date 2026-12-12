// STAT › DETAIL's HISTORY: one column per response on the branch, the scale set by all
// but the tallest few, a cut column marked with its real size, a mark after a
// compaction, and the cost, cache hits and speed read from the whole session.
import assert from 'node:assert/strict';
import { load, plain, renderLayoutFrame, theme } from './support.mjs';

export default async function () {
  const { setupVitals, vitals } = await load('features/vitals.ts');
  await load('panels/history.ts');
  const { PANELS } = await load('panels/registry.ts');

  const usage = ({ input = 0, output = 0, cacheRead = 0, cacheWrite = 0, cost = 0 }) =>
    ({ input, output, cacheRead, cacheWrite, totalTokens: input + output + cacheRead + cacheWrite, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost } });
  let id = 0;
  const response = (tokens, extra = {}) => ({ type: 'message', id: `a${id++}`, message: { role: 'assistant', content: [], usage: usage(tokens), ...extra } });
  const compaction = () => ({ type: 'compaction', id: `c${id++}`, usage: usage({ cost: 0.5 }) });

  let entries = [], branch = [], leaf = 'start';
  const handlers = new Map();
  const state = {};
  let changed = () => {};
  const ctx = { sessionManager: { getSessionId: () => 's', getLeafId: () => leaf, getEntries: () => entries, getBranch: () => branch } };
  setupVitals({ on: (name, fn) => handlers.set(name, fn) }, { state, context: () => ctx, changed: (data) => { data.version++; changed(); } });
  /** Read the session as a panel drawing it would. The read's timer does not keep the process alive; this one does. */
  const read = async () => {
    const keep = setInterval(() => {}, 1000);
    const done = new Promise((resolve) => { changed = resolve; });
    vitals(state);
    await done;
    clearInterval(keep);
  };
  const panel = PANELS.get('history')({ state, theme: () => theme, focused: () => false });
  /** The panel's lines below its title: the sizes of cut columns, the chart's rows (top first), the axis and the legend. */
  const frame = (width = 40, height = 10) => {
    renderLayoutFrame(panel.component, width, height, () => {});
    return renderLayoutFrame(panel.component, width, height, () => {}).lines.slice(1);
  };
  /** Column `index` of the chart, top first. */
  const column = (lines, index) => lines.slice(1, -2).map((row) => row[7 + index]).join('');

  assert.equal(panel.title(), 'HISTORY');
  assert.match(frame().map(plain).join('\n'), /no responses yet/);

  // The cost is the whole session's, the columns and cache hits the branch's; the speed is the latest response's with a duration.
  const other = response({ input: 100, output: 10, cost: 1 });
  const first = response({ cacheRead: 300, input: 100, output: 100, cost: 0.25 }, { durationMs: 5000 });
  const second = response({ cacheRead: 600, cacheWrite: 100, input: 100, output: 200, cost: 0.25 });
  entries = [other, first, compaction(), second];
  branch = [first, entries[2], second];
  leaf = 'two';
  await read();
  assert.equal(vitals(state).responses, 3);
  assert.equal(panel.title(), 'HISTORY  2 responses');
  assert.deepEqual(vitals(state).history.map((column) => column.afterCompaction), [false, true]);
  let lines = frame(80, 10).map(plain);
  assert.match(lines.at(-1), /\$2\.00 · hit 75% · 20 t\/s$/);
  assert.match(column(lines, 1), /^▼ *█+$/, 'the column after a compaction has its mark at the top');
  assert.match(column(lines, 0), /^ +[▁-▇]?█+$/);
  // Each cell takes the colour of the part that fills most of it: cache read at the bottom, output at the top.
  const colored = frame(80, 10);
  assert.ok(colored.at(-3).includes(theme.fg('muted', '██')), 'cache read at the bottom');
  assert.ok(colored.slice(1, -2).some((row) => row.includes(theme.fg('success', '█'))), 'output at the top');

  // A response far above the rest is cut, marked ▲, and its size is written above it; the scale stays with the rest.
  const ordinary = Array.from({ length: 25 }, () => response({ input: 1000 }));
  const huge = response({ input: 2_000_000 });
  entries = branch = [...ordinary.slice(0, 10), huge, ...ordinary.slice(10)];
  leaf = 'many';
  await read();
  lines = frame(40, 10).map(plain);
  assert.equal(lines[0].slice(7 + 10, 7 + 14), '2.0M', 'the real size over the cut column');
  assert.match(column(lines, 10), /^▲█+$/);
  assert.match(column(lines, 9), /^ ▇?█+$/);
  assert.match(lines[1], /^ +1\.2k ┤/, 'the scale: the tallest once the top 5% are left out, plus 15%, rounded up');
  // Only the newest columns that fit are drawn, newest at the right.
  lines = frame(7 + 20, 10).map(plain);
  assert.equal(lines.at(-2).match(/─+/)[0].length, 20);
  assert.match(column(lines, 4), /^▲/, 'the 20 newest of 26 columns');

  // A move in the tree reads the session again even when it comes back to a leaf read before.
  branch = ordinary.slice(0, 3);
  handlers.get('session_tree')();
  await read();
  assert.equal(panel.title(), 'HISTORY  3 responses');

  // However many responses, every one is kept: the panel draws the newest that fit.
  const many = Array.from({ length: 450 }, () => response({ input: 1000 }));
  entries = branch = many;
  leaf = 'many more';
  await read();
  assert.equal(vitals(state).history.length, 450);
  assert.equal(panel.title(), 'HISTORY  450 responses');
  console.log('history assertions passed');
}
