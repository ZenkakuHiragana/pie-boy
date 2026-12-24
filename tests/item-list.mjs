// A list drawn item by item (screen/item-list.ts): it scrolls by lines, follows its end,
// shows a selected item, and draws only what is on screen.
import assert from 'node:assert/strict';
import { harness, load, plain, renderLayoutFrame } from './support.mjs';

export default async function () {
  const { ItemList } = await load('screen/item-list.ts');
  const { framed } = await load('screen/frame.ts');
  const { Selection, withCursor } = await load('panels/common.ts');
  const h = await harness();
  const env = { ...h.panelEnv, focused: () => true };

  // Item i is (i % 3) + 1 lines: "i.0", "i.1", ...
  let items = Array.from({ length: 100 }, (_, i) => i);
  let drawn = new Set();
  const make = (follow, extra = {}) => {
    const list = new ItemList({
      items: () => items,
      draw: (item, _index, width) => {
        drawn.add(item);
        return Array.from({ length: (item % 3) + 1 }, (_, line) => `${item}.${line}`.slice(0, width));
      },
      follow, theme: env.theme, ...extra,
    });
    const panel = framed(env.theme, () => 'LIST', list, { sized: () => undefined }, () => true);
    list.sized = panel.scroll;
    const rows = () => {
      renderLayoutFrame(panel.component, 30, 11, () => {});
      return renderLayoutFrame(panel.component, 30, 11, () => {}).lines.slice(1).map(plain).map((line) => line.trimEnd());
    };
    return { list, rows };
  };
  const first = (rows) => rows[0].replace(/[│┃]$/, '').trim();
  const last = (rows) => rows.at(-1).replace(/[│┃]$/, '').trim();

  // Following the end: the last line of the last item is on the last row, and only
  // the items on screen were drawn.
  const end = make('end');
  drawn = new Set();
  let rows = end.rows();
  assert.equal(rows.length, 10);
  assert.equal(last(rows), '99.0');
  assert.ok(drawn.size < 10, `drew ${drawn.size} items`);
  assert.ok(rows.some((row) => row.endsWith('┃')), 'a scrollbar while not everything fits');
  // Scrolled up, it stays where it is as items come; scrolled back to the end, it follows again.
  assert.equal(end.list.scrollBy(-4), 0);
  rows = end.rows();
  const shown = rows.join();
  items = [...items, 100];
  assert.equal(end.rows().join(), shown, 'scrolled up: a new item does not move the view');
  assert.equal(end.list.scrollBy(1000) > 0, true, 'what could not be scrolled comes back');
  items = [...items, 101];
  assert.equal(last(end.rows()), '101.2', 'at the end again: it follows');
  // Up to the start, and no further.
  assert.equal(end.list.scrollBy(-100000) < 0, true);
  assert.equal(first(end.rows()), '0.0');

  // From the start: lines move one by one across items.
  items = Array.from({ length: 100 }, (_, i) => i);
  const start = make('start');
  assert.equal(first(start.rows()), '0.0');
  start.list.scrollBy(2);
  assert.equal(first(start.rows()), '1.1');
  start.list.scrollBy(-1);
  assert.equal(first(start.rows()), '1.0');
  // A list that fits has no scrollbar and stays at its start.
  items = [0, 1];
  rows = start.rows();
  assert.equal(first(rows), '0.0');
  assert.ok(!rows.some((row) => /[│┃]$/.test(row)));

  // With a Selection: the arrow keys move the selected item into view, PageUp selects
  // the item at the top, Home and End go to the ends, a click picks the item.
  items = Array.from({ length: 100 }, (_, i) => i);
  let acted = [];
  const selection = new (class extends Selection {
    unselected() { return this.keys().length - 1; }
  })(() => items, (index) => acted.push(index));
  let clicked = [];
  const sel = make('end', {
    begin: () => selection.reset(),
    placed: (index, top, height) => selection.place(index, top, height),
    decorate: (rows) => withCursor(env, selection, 'list', rows),
    click: (index) => clicked.push(index),
  });
  selection.drawnBy(sel.list);
  const firstSel = (rows) => rows[0].slice(1).replace(/[│┃]$/, '').trim();
  const marked = (rows) => rows.filter((row) => row.startsWith('▌')).map((row) => row.slice(1).replace(/[│┃]$/, '').trim());
  assert.deepEqual(marked(sel.rows()), ['99.0'], 'the newest item is selected');
  for (let i = 0; i < 6; i++) selection.move(-1);
  rows = sel.rows();
  assert.deepEqual(marked(rows), ['93.0'], 'moved up six items');
  assert.equal(firstSel(rows), '93.0', 'and shown at the top');
  selection.scroll((height) => -height);
  rows = sel.rows();
  assert.equal(marked(rows)[0], firstSel(rows), 'PageUp selects the item at the top');
  selection.toStart();
  rows = sel.rows();
  assert.deepEqual(marked(rows), ['0.0']);
  assert.equal(firstSel(rows), '0.0');
  selection.toEnd();
  assert.deepEqual(marked(sel.rows()), ['99.0']);
  selection.activate();
  assert.deepEqual(acted, [99]);
  // Rows of the view, not of the list: a click on the third row is on item 98 (98.0, 98.1, 98.2 end at 99.0's row).
  sel.list.handleMouse({ type: 'click', button: 'left', x: 2, y: 7 });
  assert.deepEqual(clicked, [98]);
  sel.list.handleMouse({ type: 'wheel', wheelDelta: -3, x: 2, y: 2 });
  assert.notEqual(last(sel.rows()), '99.0', 'the wheel scrolls');

  // An item that gets shorter under the top of the view keeps its place.
  let tall = true;
  items = Array.from({ length: 10 }, (_, i) => i);
  const shrink = new ItemList({
    items: () => items,
    draw: (item) => Array.from({ length: item === 2 && tall ? 30 : 1 }, (_, line) => `${item}.${line}`),
    follow: 'start', theme: env.theme,
  });
  const shrinkPanel = framed(env.theme, () => 'S', shrink, { sized: () => undefined }, () => true);
  shrink.sized = shrinkPanel.scroll;
  const shrinkRows = () => {
    renderLayoutFrame(shrinkPanel.component, 30, 6, () => {});
    return renderLayoutFrame(shrinkPanel.component, 30, 6, () => {}).lines.slice(1).map(plain).map((line) => line.replace(/[│┃]\s*$/, '').trim());
  };
  shrinkRows();
  shrink.scrollBy(20);
  assert.equal(shrinkRows()[0], '2.18');
  tall = false;
  assert.deepEqual(shrinkRows().slice(0, 2), ['2.0', '3.0'], 'collapsed: its last line stays at the top');

  // `seen` tells the items with a row on screen; a scroll that measures the end of the
  // list draws its last item without telling it seen.
  let seen = [];
  items = Array.from({ length: 100 }, (_, index) => index);
  const told = make('start', { seen: (indices) => { seen = [...indices]; } });
  told.rows();
  drawn = new Set();
  told.list.scrollBy(1);
  assert.ok(drawn.has(99), 'the scroll measured the end');
  told.rows();
  assert.ok(seen.length > 0 && !seen.includes(99), `seen ${seen}`);
  assert.deepEqual(seen, [...seen].sort((a, b) => a - b));
  told.list.scrollToEnd();
  told.rows();
  assert.equal(seen.at(-1), 99, 'the last item, once on screen');

  // Items come before the one at the top: the view stays on that item.
  let keys = 0;
  items = Array.from({ length: 50 }, (_, index) => index * 3);
  const kept = make('start', { key: (item) => { keys++; return item; } });
  kept.rows();
  kept.list.scrollBy(10);
  const top = first(kept.rows());
  items = [1, 2, 4, 5, ...items];
  assert.equal(first(kept.rows()), top, 'the same item at the top');
  // The item at the top gone: the view stays where it was, and the item is not searched
  // for again on every frame.
  const index = items.findIndex((item) => String(item) === top.split('.')[0]);
  items = items.map((item) => item + 1000);
  assert.ok(kept.rows().length > 0);
  keys = 0;
  for (let i = 0; i < 5; i++) kept.rows();
  assert.ok(keys < 5 * 20, keys + ' keys read in five frames');
  assert.ok(first(kept.rows()).startsWith(String(items[index])), 'the place stays');
  console.log('item list assertions passed');
}
