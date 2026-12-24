// Moved boundaries: the share a drag gives (shortestShare), which part a drag moves and
// where in the layout it is (screen/layout.ts), and how layout-sizes.ts keeps them: in the
// config file, one value in place in JSON, JSONC and YAML, the first entry for an inner tab
// written, the last size saved winning, and a file whose keys are written twice left
// alone; for a built-in layout, in sizes.json while pie-boy has that layout. The files are
// real, in a scratch folder.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { load, theme } from './support.mjs';

export default async function () {
  const { shortestShare, shareFraction } = await load('screen/layout-rules.ts');
  const { buildArrangement, setTopTitle, TitleLine } = await load('screen/layout.ts');
  const { createSizeStore, keptLayouts } = await load('layout-sizes.ts');
  const { createTabs } = await load('layout.ts');
  const { readConfig } = await load('config.ts');

  // --- the share: the fewest decimals that give the part its cells again
  assert.equal(shortestShare(71, 237), '30%');
  assert.equal(shortestShare(61, 200), '30.5%');
  assert.equal(shortestShare(3, 1000), '0.3%');
  for (let dimension = 10; dimension <= 1000; dimension += 7) {
    for (let cells = 1; cells < dimension; cells++) {
      const share = shortestShare(cells, dimension);
      assert.equal(Math.max(1, Math.round(shareFraction(share) * dimension)), cells, share + ' of ' + dimension);
      assert.match(share, /^\d+(\.\d)?%$/, 'one decimal is enough up to 1000 cells');
    }
  }

  // --- a drag tells where the part it moves is, and its new share
  const panel = () => ({ render: () => [], invalidate() {} });
  const press = (type, at, axis = 'row') => ({ type, button: 'left', screenX: axis === 'row' ? at : 0, screenY: axis === 'row' ? 5 : at, x: 0, y: axis === 'row' ? 5 : 0, width: axis === 'row' ? 1 : 40, height: axis === 'row' ? 40 : 1 });
  const drag = (handle, from, to, axis) => { handle.handleMouse(press('press', from, axis)); handle.handleMouse(press('drag', to, axis)); handle.handleMouse(press('release', to, axis)); };
  /** A row or column of `layout` built on a screen of `size`, and what its drags tell. */
  const built = (layout, size = { width: 200, height: 50 }) => {
    const told = [];
    const host = { size: () => size, preview() {} };
    const component = buildArrangement(layout, () => panel(), (text) => ({ ...panel(), text }), () => theme, host, (sizes) => told.push(...sizes.map(({ path, size }) => [path, size]))).component;
    return { component, told, size };
  };
  {
    const { component, told, size } = built({
      minWidth: 100,
      wide: { row: ['a', { panel: 'b', size: '30%' }] },
      narrow: { column: [{ row: ['a', { panel: 'b', size: '30%' }], size: '40%' }, 'c'] },
    });
    const [wide, narrow] = component.entries.map((entry) => entry.component);
    const wideRule = wide.entries[1].component;
    drag(wideRule, 139, 140);
    assert.deepEqual(told, [[['wide', 'row', 1], '29.5%']], '60 cells less one, of 200');
    drag(wideRule, 139, 139);
    assert.equal(told.length, 1, 'a boundary not moved is not told');
    drag(narrow.entries[0].component.entries[1].component, 139, 138);
    assert.deepEqual(told.at(-1), [['narrow', 'column', 0, 'row', 1], '30.5%'], 'a row in a column of the narrow layout');
    // The share kept is the one told: 66 of 237 cells is 28%, which gives 34 of 120 (66/237 of 120 would be 33).
    size.width = 237;
    drag(wideRule, 160, 164); // from 70 cells (29.5% of 237), 4 less
    assert.deepEqual(told.at(-1), [['wide', 'row', 1], '28%']);
    size.width = 120;
    drag(wideRule, 80, 79);
    assert.deepEqual(told.at(-1), [['wide', 'row', 1], '29%'], 'one more than 34 cells');
    // A terminal made smaller during the drag leaves the part as it was.
    wideRule.handleMouse(press('press', 80)); wideRule.handleMouse(press('drag', 40)); size.width = 30; wideRule.handleMouse(press('release', 40));
    assert.equal(told.length, 4);
  }
  {
    // A column: the title of the part below moves the boundary, here of the sized part before it (20 of 50 rows, then 25).
    const title = new TitleLine(() => ['title']);
    const below = panel();
    setTopTitle(below, title);
    const told = [];
    buildArrangement({ column: [{ panel: 'a', size: '40%' }, 'c'] }, (id) => (id === 'c' ? below : panel()), () => panel(), () => theme, { size: () => ({ width: 40, height: 50 }), preview() {} }, (sizes) => told.push(...sizes.map(({ path, size }) => [path, size])));
    drag(title, 20, 25, 'column');
    assert.deepEqual(told, [[['column', 0], '50%']]);
  }
  {
    // Parts without a size share what the others leave; a drag between two of them gives the first one a size.
    const two = built({ row: ['a', 'b'] }, { width: 100, height: 50 });
    drag(two.component.entries[1].component, 49, 51);
    assert.deepEqual(two.told, [[['row', 0], '51%']], 'from 49 of 99 cells, 2 more');
    // With a size for every part, the last takes the rest: the boundary before it moves the part before.
    const sized = built({ row: [{ panel: 'a', size: '20%' }, { panel: 'b', size: '30%' }] }, { width: 100, height: 50 });
    drag(sized.component.entries[1].component, 20, 25);
    assert.deepEqual(sized.told, [[['row', 0], '25%']]);
    // The part that moves leaves the parts without a size on one side, so the boundary lands where it is dropped.
    const around = built({ row: ['a', { panel: 'b', size: '20%' }, 'c'] }, { width: 100, height: 50 });
    drag(around.component.entries[3].component, 59, 61);
    assert.deepEqual(around.told, [[['row', 2], '37%']], 'c (39 of 100) gives 2 cells; a keeps taking the rest');
    // The part that grows follows the drag: c got a size, and a now takes the rest.
    const entries = around.component.entries;
    assert.deepEqual([entries[0].grow, entries[4].grow, entries[0].basis, entries[4].basis], [1, 0, 0, 37]);
    // Parts without a size follow the terminal's size, and a drag leaves each of them MIN_PART (3) cells.
    const three = built({ row: ['a', 'b', 'c'] }, { width: 100, height: 50 });
    assert.deepEqual(three.component.entries.map((entry) => entry.basis), [32, 1, 32, 1, 0]);
    three.size.width = 200;
    assert.deepEqual(three.component.entries.map((entry) => entry.basis), [66, 1, 66, 1, 0]);
    const room = built({ row: [{ panel: 'a', size: '20%' }, 'b', 'c'] }, { width: 100, height: 50 });
    drag(room.component.entries[1].component, 20, 99);
    assert.deepEqual(room.told, [[['row', 0], '92%']], '100 cells less 2 rules and 3 for b and for c');
    // Parts without a size on both sides beyond the neighbours: those on the side of the part that moves keep their
    // cells, so the boundary lands where it is dropped. Here b moves, and a keeps 24 of 97 cells.
    const four = built({ row: ['a', 'b', 'c', 'd'] }, { width: 100, height: 50 });
    drag(four.component.entries[3].component, 49, 51);
    assert.deepEqual(four.told, [[['row', 0], '24%'], [['row', 1], '26%']]);
    assert.deepEqual(four.component.entries.map((entry) => entry.basis), [24, 1, 26, 1, 23, 1, 0], 'c and d share the rest');
    // The neighbour with fewer of them on its side moves: d, which leaves e to keep (c leaves a and b).
    const five = built({ row: ['a', 'b', 'c', 'd', 'e'] }, { width: 100, height: 50 });
    drag(five.component.entries[5].component, 59, 57);
    assert.deepEqual(five.told, [[['row', 4], '20%'], [['row', 3], '21%']]);
    assert.deepEqual(five.component.entries.map((entry) => entry.basis), [18, 1, 18, 1, 0, 1, 21, 1, 20], 'c grows to 19 of the 96 cells, up to 57');
    // A part that cannot be shown is the placeholder, in its place.
    const broken = built({ row: [{ error: 'NO PANEL: x', raw: 'x' }, 'b'] });
    assert.equal(broken.component.entries[0].component.text, 'NO PANEL: x');
  }

  // --- the config file
  const scratch = mkdtempSync(join(process.env.PI_SCRATCHPAD, 'layout-sizes-'));
  let folders = 0;
  /** An agent directory with `files` in its pie-boy folder. */
  const agent = (files = {}) => {
    const dir = join(scratch, String(folders++));
    mkdirSync(join(dir, 'pie-boy'), { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, 'pie-boy', name), text);
    return dir;
  };
  const read = (dir, name) => readFileSync(join(dir, 'pie-boy', name), 'utf8');
  const context = () => ({ label: 'STATS', layout: { row: ['context', { panel: 'usage', size: '30%' }] } });
  const detail = () => ({ label: 'DETAIL', layout: { minWidth: 120, wide: { column: [{ row: ['context', { panel: 'usage', size: '45%' }], size: '45%' }, 'history'] }, narrow: 'history' }, primary: 'history', focus: 'panels' });
  try {
    // The entry with the layout: only its size changes, comments, trailing commas, CRLF and the BOM included.
    {
      const before = '\uFEFF{\r\n  // mine\r\n  "pages": [\r\n    { "tab": "DATA", "label": "STATS", "layout": { "row": ["context", { "panel": "usage", "size": "30%" }] } }, // here\r\n  ],\r\n}\r\n';
      const dir = agent({ 'config.jsonc': before });
      await createSizeStore(dir).resized('DATA', context(), [{ path: ['row', 1], size: '25.5%' }]);
      assert.equal(read(dir, 'config.jsonc'), before.replace('30%', '25.5%'));
      const { config, warnings } = await readConfig(dir);
      assert.deepEqual([warnings, config.pages[0].layout], [[], { row: ['context', { panel: 'usage', size: '25.5%' }] }]);
    }
    // YAML: the value's own text is replaced, quoted as it was.
    {
      const before = "# mine\npages:\n  - tab: DATA # context\n    label: STATS\n    layout:\n      row:\n        - context\n        - { panel: usage, size: \"30%\" }\n  - tab: MAP\n    label: TREE\n    layout: { row: [tree, { panel: location, size: 36% }] }\n  - tab: MAP\n    label: SESSIONS\n    layout: { row: [sessions, { panel: location, size: '20%' }] }\n";
      const dir = agent({ 'config.yaml': before });
      const store = createSizeStore(dir);
      await store.resized('DATA', context(), [{ path: ['row', 1], size: '25.5%' }]);
      await store.resized('MAP', { label: 'TREE', layout: { row: ['tree', { panel: 'location', size: '36%' }] } }, [{ path: ['row', 1], size: '40%' }]);
      await store.resized('MAP', { label: 'SESSIONS', layout: { row: ['sessions', { panel: 'location', size: '20%' }] } }, [{ path: ['row', 1], size: '25%' }]);
      assert.equal(read(dir, 'config.yaml'), before.replace('"30%"', '"25.5%"').replace('36%', '40%').replace("'20%'", "'25%'"));
    }
    // A part without a size gets one: a panel id becomes an object with it, and the rest stays (another Pi's 10%).
    {
      const dir = agent({ 'config.json': '{ "pages": [{ "tab": "DATA", "label": "STATS", "layout": { "row": ["context", "usage", { "panel": "models", "size": "10%" }] } }] }' });
      await createSizeStore(dir).resized('DATA', { label: 'STATS', layout: { row: ['context', 'usage', { panel: 'models', size: '20%' }] } }, [{ path: ['row', 0], size: '40%' }]);
      assert.deepEqual((await readConfig(dir)).config.pages[0].layout, { row: [{ panel: 'context', size: '40%' }, 'usage', { panel: 'models', size: '10%' }] });
    }
    // The sizes of one moved boundary are written together, in JSON and in YAML.
    {
      const sizes = [{ path: ['row', 0], size: '24%' }, { path: ['row', 1], size: '26%' }];
      const shown = { label: 'STATS', layout: { row: ['context', 'usage', 'thinking', 'tools'] } };
      const layout = { row: [{ panel: 'context', size: '24%' }, { panel: 'usage', size: '26%' }, 'thinking', 'tools'] };
      const dir = agent({ 'config.json': '{ "pages": [{ "tab": "DATA", "label": "STATS", "layout": { "row": ["context", "usage", "thinking", "tools"] } }] }' });
      await createSizeStore(dir).resized('DATA', shown, sizes);
      assert.deepEqual((await readConfig(dir)).config.pages[0].layout, layout);
      const yaml = agent({ 'config.yaml': '# keep\npages:\n  - tab: DATA\n    label: STATS\n    layout: { row: [context, usage, thinking, tools] }\n' });
      await createSizeStore(yaml).resized('DATA', shown, sizes);
      assert.ok(read(yaml, 'config.yaml').startsWith('# keep\n'), read(yaml, 'config.yaml'));
      assert.deepEqual((await readConfig(yaml)).config.pages[0].layout, layout);
    }
    // An entry without a layout gets the one on screen, in JSON and in YAML.
    {
      const dir = agent({ 'config.json': '{ "pages": [{ "tab": "STAT", "label": "DETAIL", "focus": "panels" }] }' });
      await createSizeStore(dir).resized('STAT', detail(), [{ path: ['wide', 'column', 0], size: '40%' }]);
      const { config } = await readConfig(dir);
      assert.deepEqual(config.pages, [{ tab: 'STAT', label: 'DETAIL', index: 0, focus: 'panels', layout: { ...detail().layout, wide: { column: [{ row: ['context', { panel: 'usage', size: '45%' }], size: '40%' }, 'history'] } } }]);
      const yaml = agent({ 'config.yaml': '# keep\npages:\n  - tab: STAT # here\n    label: DETAIL\n    layout: history\n' });
      await createSizeStore(yaml).resized('STAT', detail(), [{ path: ['wide', 'column', 0], size: '40%' }]);
      assert.ok(read(yaml, 'config.yaml').startsWith('# keep\npages:\n  - tab: STAT # here\n'), read(yaml, 'config.yaml'));
      assert.equal((await readConfig(yaml)).config.pages[0].layout.wide.column[0].size, '40%', 'a layout of another shape is replaced');
    }
    // A built-in layout: as it is on screen, it goes to sizes.json with the built-in one, and the config is
    // left as it was (an entry that sets only focus, no entry, empty pages, no config file, not even the folder).
    {
      const builtIn = detail().layout;
      const moved = structuredClone(builtIn);
      moved.wide.column[0].size = '42%';
      moved.wide.column[0].row[1].size = '33.5%';
      for (const [files, gone] of [
        [{ 'config.json': '{ "pages": [{ "tab": "STAT", "label": "DETAIL", "focus": "panels" }] }' }],
        [{ 'config.jsonc': '{\n  "quest": { "enabled": true } // on\n}\n' }],
        [{ 'config.yaml': 'pages: [] # none yet\n' }],
        [{}],
        [{}, true],
      ]) {
        const dir = agent(files);
        if (gone) rmSync(join(dir, 'pie-boy'), { recursive: true });
        const store = createSizeStore(dir);
        const page = { ...detail(), builtIn };
        await store.resized('STAT', page, [{ path: ['wide', 'column', 0], size: '40%' }]);
        await store.resized('STAT', page, [{ path: ['wide', 'column', 0, 'row', 1], size: '33.5%' }, { path: ['wide', 'column', 0], size: '42%' }]);
        for (const [name, text] of Object.entries(files)) assert.equal(read(dir, name), text, 'the config is left as it was');
        assert.deepEqual(readdirSync(join(dir, 'pie-boy')).sort(), [...Object.keys(files), 'sizes.json'].sort(), 'no config file is made');
        assert.deepEqual(keptLayouts(dir)('STAT', 'DETAIL', builtIn), moved, 'the next start shows it');
        assert.deepEqual(page.layout, builtIn, 'the layout the page was built from is not changed');
      }
    }
    // Kept on another built-in layout (before an update to pie-boy changed it): not used, and
    // replaced by the next sizes; another inner tab's stays.
    {
      const builtIn = detail().layout;
      const dir = agent({ 'sizes.json': JSON.stringify({ STAT: { DETAIL: { builtIn: 'history', layout: 'history' }, STATUS: { builtIn: 'vitals', layout: 'vitals' } } }) });
      assert.equal(keptLayouts(dir)('STAT', 'DETAIL', builtIn), undefined);
      assert.equal(keptLayouts(dir)('STAT', 'STATUS', 'vitals'), 'vitals');
      await createSizeStore(dir).resized('STAT', { ...detail(), builtIn }, [{ path: ['wide', 'column', 0], size: '40%' }]);
      const moved = structuredClone(builtIn);
      moved.wide.column[0].size = '40%';
      assert.deepEqual(JSON.parse(read(dir, 'sizes.json')), { STAT: { DETAIL: { builtIn, layout: moved }, STATUS: { builtIn: 'vitals', layout: 'vitals' } } });
    }
    // From a drag to the next start, and a drag after that start: layout.ts shows what was kept, and the
    // size kept before stays when another boundary of the layout shown is moved.
    {
      const dir = agent();
      const start = () => createTabs(undefined, [], keptLayouts(dir)).find((tab) => tab.label === 'INV').pages.find((page) => page.label === 'PROMPT');
      const first = start();
      await createSizeStore(dir).resized('INV', first, [{ path: ['wide', 'row', 0], size: '40%' }]);
      const second = start();
      assert.deepEqual([second.layout.wide.row[0].size, second.builtIn], ['40%', first.builtIn]);
      await createSizeStore(dir).resized('INV', second, [{ path: ['narrow', 'column', 0], size: '30%' }]);
      const third = start();
      assert.deepEqual([third.layout.wide.row[0].size, third.layout.narrow.column[0].size], ['40%', '30%']);
    }
    // A layout of the config's whose entry, or config file, is gone since pie-boy read it is written nowhere.
    {
      const shown = { label: 'TEST', layout: { row: ['context', 'usage'] } };
      const before = '{ "pages": [] }';
      const dir = agent({ 'config.json': before });
      await assert.rejects(createSizeStore(dir).resized('TERM', shown, [{ path: ['row', 0], size: '30%' }]), /config\.json: pages: no entry for TERM > TEST$/);
      assert.deepEqual([read(dir, 'config.json'), readdirSync(join(dir, 'pie-boy'))], [before, ['config.json']]);
      const none = agent();
      await assert.rejects(createSizeStore(none).resized('TERM', shown, [{ path: ['row', 0], size: '30%' }]), /no config file$/);
      assert.deepEqual(readdirSync(join(none, 'pie-boy')), []);
    }
    // The last size saved wins: another Pi's size of another boundary stays; a layout of
    // another shape is replaced by the one on screen, with what the file had where a part cannot be shown.
    {
      const other = { tab: 'STAT', label: 'DETAIL', layout: { minWidth: 120, wide: { column: [{ row: ['context', { panel: 'usage', size: '50%' }], size: '45%' }, 'history'] }, narrow: 'history' } };
      const dir = agent({ 'config.json': JSON.stringify({ pages: [other] }) });
      await createSizeStore(dir).resized('STAT', detail(), [{ path: ['wide', 'column', 0], size: '40%' }]);
      const { config } = await readConfig(dir);
      assert.deepEqual([config.pages[0].layout.wide.column[0].size, config.pages[0].layout.wide.column[0].row[1].size], ['40%', '50%']);
      const shown = { label: 'STATS', layout: { row: [{ error: 'NO PANEL: term:x', raw: 'term:x' }, { panel: 'usage', size: '30%' }] } };
      const changed = agent({ 'config.json': JSON.stringify({ pages: [{ tab: 'DATA', label: 'STATS', layout: 'context' }] }) });
      await createSizeStore(changed).resized('DATA', shown, [{ path: ['row', 1], size: '25%' }]);
      assert.deepEqual(JSON.parse(read(changed, 'config.json')).pages[0].layout, { row: ['term:x', { panel: 'usage', size: '25%' }] });
      // A part that cannot be shown and got a size: what the file had, with the size.
      for (const [raw, part] of [['term:x', { panel: 'term:x', size: '35%' }], [{ panel: 'term:y', size: '20%' }, { panel: 'term:y', size: '35%' }]]) {
        const again = agent({ 'config.json': JSON.stringify({ pages: [{ tab: 'DATA', label: 'STATS', layout: 'context' }] }) });
        await createSizeStore(again).resized('DATA', { label: 'STATS', layout: { row: [{ error: 'NO PANEL', raw, size: '20%' }, 'usage'] } }, [{ path: ['row', 0], size: '35%' }]);
        assert.deepEqual(JSON.parse(read(again, 'config.json')).pages[0].layout, { row: [part, 'usage'] });
      }
    }
    // The entry written is the first for the inner tab, the one layout.ts uses.
    {
      const layout = { row: ['context', { panel: 'usage', size: '30%' }] };
      const dir = agent({ 'config.json': JSON.stringify({ pages: [{ tab: 'DATA', label: 'STATS', layout }, { tab: 'DATA', label: 'STATS', layout }] }) });
      await createSizeStore(dir).resized('DATA', context(), [{ path: ['row', 1], size: '25%' }]);
      assert.deepEqual(JSON.parse(read(dir, 'config.json')).pages.map((entry) => entry.layout.row[1].size), ['25%', '30%']);
    }
    // Sizes are written one after another: two at once in an entry both stay.
    {
      const dir = agent({ 'config.json': JSON.stringify({ pages: [{ tab: 'STAT', label: 'DETAIL', layout: detail().layout }] }) });
      const store = createSizeStore(dir);
      const page = detail();
      await Promise.all([store.resized('STAT', page, [{ path: ['wide', 'column', 0], size: '40%' }]), store.resized('STAT', page, [{ path: ['wide', 'column', 0, 'row', 1], size: '33%' }])]);
      const column = (await readConfig(dir)).config.pages[0].layout.wide.column[0];
      assert.deepEqual([column.size, column.row[1].size], ['40%', '33%']);
    }
    // A file that cannot be read as written, or whose keys are written twice, is left alone, and why is told.
    for (const [text, why] of [
      ['{ "pages": [{ "tab": "DATA", "label": "STATS", "layout": "nope" ', /line 1, column \d+: /],
      ['{ "pages": [{ "tab": "DATA", "label": "STATS", "layout": { "row": ["context", { "panel": "usage", "size": "10%" }] } }], "pages": [] }', /each key is written once \(line 1, column \d+: "pages" is written twice/],
      ['{ "pages": {} }', /pages: must be an array/],
      ['[]', /must hold an object/],
    ]) {
      const dir = agent({ 'config.json': text });
      const store = createSizeStore(dir);
      const page = detail();
      await assert.rejects(store.resized('STAT', page, [{ path: ['wide', 'column', 0], size: '40%' }]), (error) => error.message.startsWith(join(dir, 'pie-boy', 'config.json') + ': ') && why.test(error.message), text);
      assert.equal(read(dir, 'config.json'), text, 'left as it was');
      // A size that was not saved does not stop the next one, which writes the layout on screen with it.
      writeFileSync(join(dir, 'pie-boy', 'config.json'), '{ "pages": [{ "tab": "STAT", "label": "DETAIL" }] }');
      await store.resized('STAT', page, [{ path: ['wide', 'column', 0, 'row', 1], size: '33%' }]);
      const column = (await readConfig(dir)).config.pages[0].layout.wide.column[0];
      assert.deepEqual([column.size, column.row[1].size], ['40%', '33%']);
    }
    // What would not read back as written is not written: a layout a YAML 1.1 merge key gives.
    {
      const before = '%YAML 1.1\n---\npages:\n  - &base\n    tab: TERM\n    label: SHELL\n    layout: { row: [transcript, { panel: term:sh, size: 40% }] }\n  - <<: *base\n    label: OTHER\n';
      const dir = agent({ 'config.yaml': before });
      await assert.rejects(createSizeStore(dir).resized('TERM', { label: 'OTHER', layout: { row: ['transcript', { panel: 'term:sh', size: '40%' }] } }, [{ path: ['row', 1], size: '35%' }]), /config\.yaml: not written: /);
      assert.equal(read(dir, 'config.yaml'), before);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
