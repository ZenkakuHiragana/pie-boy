// STAT › DETAIL's HISTORY: one column per response on the branch, the scale set by the
// columns shown with the left edge counting less, a cut column marked with its real size,
// a mark after a compaction, scrolling back through older responses, and the cost, cache
// hits and speed read from the whole session.
import assert from 'node:assert/strict';
import { load, plain, renderLayoutFrame, theme, tui } from './support.mjs';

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

  entries = branch = [first, compaction(), response({}, { stopReason: 'error' }), response({}, { stopReason: 'aborted' }),
    response({ cacheRead: 12 }, { stopReason: 'aborted' }), response({ output: 3 }, { stopReason: 'error' })];
  leaf = 'retry';
  await read();
  assert.deepEqual(vitals(state).history.map(c => [c.cacheRead, c.output, c.afterCompaction]),
    [[300, 100, false], [12, 0, true], [0, 3, false]]);
  assert.equal(panel.title(), 'HISTORY  3 responses');

  // The scale is taken from the columns shown with no outliers left out: a response far above the rest sets it.
  const ordinary = Array.from({ length: 25 }, () => response({ input: 1000 }));
  const huge = response({ input: 2_000_000 });
  entries = branch = [...ordinary.slice(0, 15), huge, ...ordinary.slice(15)];
  leaf = 'many';
  await read();
  lines = frame(40, 10).map(plain);
  assert.match(lines[1], /^ +2\.3M ┤/, 'the tallest plus 15%, not rounded');
  assert.match(column(lines, 15), /^[▁-▇]?█+$/, 'not cut');
  assert.equal(lines[0].trim(), '', 'nothing is cut');
  // Near the left edge a column counts less: the tall one there is cut, marked ▲, and its size is written above it.
  entries = branch = [...ordinary.slice(0, 2), huge, ...ordinary.slice(2)];
  leaf = 'left';
  await read();
  lines = frame(40, 10).map(plain);
  assert.equal(lines[0].slice(7 + 2, 7 + 6), '2.0M', 'the real size over the cut column');
  assert.match(column(lines, 2), /^▲█+$/);
  assert.match(lines[1], /^ +14k ┤/, 'the geometric mean of the tallest from each of the 9 leftmost columns on, plus 15%');
  // Only the newest columns that fit are drawn, newest at the right.
  lines = frame(7 + 20, 10).map(plain);
  assert.equal(lines.at(-2).match(/─+/)[0].length, 20);
  assert.equal(panel.title(), 'HISTORY  26 responses');

  // Two cut columns side by side: the larger size is written first, and the smaller, which would touch it, keeps only its ▲.
  entries = branch = [ordinary[0], response({ input: 2_000_000 }), response({ input: 3_000_000 }), ...ordinary.slice(1)];
  leaf = 'adjacent';
  await read();
  lines = frame(40, 10).map(plain);
  assert.equal(lines[0], `${' '.repeat(7 + 2)}3.0M`, 'only the larger size, over its column');
  assert.match(column(lines, 1), /^▲/);
  assert.match(column(lines, 2), /^▲/);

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
  lines = frame(40, 10).map(plain);
  assert.equal(lines.at(-2).match(/─+/)[0].length, 33);
  for (let index = 0; index < 33; index++) assert.match(column(lines, index), /█$/, `column ${index} is drawn`);

  // The wheel and the panel keys scroll back through older responses; the title tells which are shown.
  const { scroll } = panel;
  const terminal = { columns: 40, rows: 10, write() {}, hideCursor() {}, showCursor() {}, stop() {} };
  const screen = new tui.TuiAltScreen(terminal, true, undefined, { wheelScrollLines: 5 });
  screen.altScreenActive = true;
  screen.setLayoutRoot(panel.component);
  screen.renderNow();
  screen.handleTerminalInput('\x1b[<64;12;4M'); // wheel up over the chart
  screen.renderNow();
  frame(40, 10);
  assert.equal(panel.title(), 'HISTORY  413–445 / 450 responses');
  // While older ones are shown, they stay as new ones come.
  entries = branch = [...many, ...Array.from({ length: 5 }, () => response({ input: 1000 }))];
  leaf = 'grown';
  await read();
  frame(40, 10);
  assert.equal(panel.title(), 'HISTORY  413–445 / 455 responses');
  assert.equal(scroll.scrollBy(100), 90, 'what could not be scrolled');
  frame(40, 10);
  assert.equal(panel.title(), 'HISTORY  455 responses');
  // At the newest the panel follows new ones.
  entries = branch = [...branch, response({ input: 1000 })];
  leaf = 'followed';
  await read();
  frame(40, 10);
  assert.equal(panel.title(), 'HISTORY  456 responses');
  scroll.scrollToStart();
  frame(40, 10);
  assert.equal(panel.title(), 'HISTORY  1–33 / 456 responses');
  assert.equal(scroll.scrollBy(-1), -1);
  assert.equal(scroll.viewportHeight, 33, 'a page is the columns shown');
  scroll.scrollToEnd();
  frame(40, 10);
  assert.equal(panel.title(), 'HISTORY  456 responses');

  // A tall stretch scrolling in at the left edge raises the scale a step per column, not all at once.
  entries = branch = [...Array.from({ length: 10 }, () => response({ input: 100_000 })), ...Array.from({ length: 40 }, () => response({ input: 1000 }))];
  leaf = 'compacted';
  await read();
  const scale = () => {
    const [, number, unit] = plain(frame(7 + 20, 10)[1]).match(/([\d.]+)([kM]?) ┤/);
    return Number(number) * ({ k: 1e3, M: 1e6 }[unit] ?? 1);
  };
  frame(7 + 20, 10);
  scroll.scrollBy(-20);
  const scales = [scale()];
  for (let step = 0; step < 10; step++) {
    scroll.scrollBy(-1);
    scales.push(scale());
  }
  assert.equal(panel.title(), 'HISTORY  1–20 / 50 responses');
  assert.ok(scales[0] < 1200 && scales.at(-1) === 115_000, `${scales}`);
  for (let index = 1; index < scales.length - 1; index++) {
    const ratio = scales[index] / scales[index - 1];
    assert.ok(ratio > 1.4 && ratio < 1.9, `${scales}`);
  }
  console.log('history assertions passed');
}
