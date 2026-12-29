import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { load, theme, renderLayoutFrame, tui } from './support.mjs';

export default async function () {
  const { shareProblem, allocate, moveBoundary } = await load('screen/layout-rules.ts');
  const { buildArrangement, setTopTitle, TitleLine } = await load('screen/layout.ts');
  const { createSizeStore, keptLayouts } = await load('layout-sizes.ts');
  const { createTabs } = await load('layout.ts');
  const { readConfig } = await load('config.ts');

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
  const widths = (component, width) => renderLayoutFrame(component, width, 40, () => {}).root.children.map(child => child.rect.width);
  {
    const { component, told, size } = built({
      minWidth: 100,
      wide: { leftToRight: [{ leftToRight: [{ panel: 'a', size: '50%' }, 'b'], size: '50%' }, 'c'] },
      narrow: { topToBottom: [{ leftToRight: ['a', 'b'], size: '40%' }, 'c'] },
    }, { width: 203, height: 40 });
    const [wide, narrow] = component.entries.map(entry => entry.component);
    const inner = wide.entries[0].component;
    assert.deepEqual(widths(wide, 203), [101, 1, 101]);
    assert.deepEqual(widths(inner, 101), [50, 1, 50], 'half of the parent after its own rule');
    const handle = inner.entries[1].component;
    drag(handle, 50, 60);
    assert.deepEqual(told, [[['wide', 'leftToRight', 0, 'leftToRight', 0], '60%']]);
    assert.deepEqual(widths(inner, 101), [60, 1, 40]);
    drag(handle, 60, 60);
    handle.handleMouse(press('press', 60)); handle.handleMouse(press('drag', 40));
    size.width = 81;
    handle.handleMouse(press('release', 40));
    assert.equal(told.length, 1, 'neither a click nor a resize during a drag commits a move');
    drag(narrow.entries[0].component.entries[1].component, 40, 48);
    assert.deepEqual(told.at(-1), [['narrow', 'topToBottom', 0, 'leftToRight', 0], '60%']);
  }
  {
    const title = new TitleLine(() => ['title']);
    const below = panel();
    setTopTitle(below, title);
    const told = [];
    const size = { width: 40, height: 50 };
    const { component } = buildArrangement({ topToBottom: [{ panel: 'a', size: '40%' }, 'c'] }, id => id === 'c' ? below : panel(), panel, () => theme, { size: () => size, preview() {} }, sizes => told.push(...sizes));
    drag(title, 20, 25, 'column');
    assert.deepEqual(told, [{path: ['topToBottom', 0], size: '50%'}]);
    size.height = 30;
    assert.deepEqual(renderLayoutFrame(component, 40, 30, () => {}).root.children.map(child => child.rect.height), [15, 15]);
  }
  {
    const { component, told } = built({ leftToRight: [
      { panel: 'a', size: '30%' }, { panel: 'b', size: '40%' }, { panel: 'c', size: '30%' },
    ] }, { width: 102, height: 40 });
    drag(component.entries[1].component, 30, 40);
    assert.deepEqual(widths(component, 102), [40, 1, 30, 1, 30]);
    assert.deepEqual(told, [[['leftToRight', 0], '40%'], [['leftToRight', 1], '30%']]);
    const broken = built({ leftToRight: [{ error: 'NO PANEL: x', raw: 'x' }, 'b'] });
    assert.equal(broken.component.entries[0].component.text, 'NO PANEL: x');
  }

  // Input grows in a 40-row terminal. Both panels share what the two bars and Pi's dock leave.
  {
    const { pageSpace } = await load('screen/page-space.ts');
    const space = pageSpace({ size: () => ({ width: 100, height: 40 }), preview() {} });
    const page = buildArrangement({ topToBottom: [{ panel: 'parts', size: '25%' }, 'text'] }, panel, panel, () => theme, space.body);
    let dockRows = 6;
    const dock = new tui.VStack([{ ...panel(), render: () => Array(dockRows).fill('input') }]);
    const root = new tui.VStack([
      { component: panel(), basis: 2 },
      { component: page.component, basis: 0, grow: 1 },
      { component: space.measureDock(dock), basis: 'auto' },
    ]);
    const heights = () => renderLayoutFrame(root, 100, 40, () => {}).root.children[1].children.map(child => child.rect.height);
    assert.deepEqual(heights(), [8, 24]);
    dockRows = 14;
    assert.deepEqual(heights(), [6, 18], 'the same frame uses the new input height');
    dockRows = 6;
    assert.deepEqual(heights(), [8, 24]);
  }

  const problem = sizes => shareProblem(sizes.map(size => ({panel: 'x', size})));
  for (const sizes of [['50%', '50%'], Array(3).fill('33.333333%'), Array(6).fill('16.7%')]) {
    assert.equal(problem(sizes), undefined, String(sizes));
  }
  for (const sizes of [['50%', '51%'], ['50%', '50%', undefined], Array(3).fill('30%'), Array(3).fill('40%')]) {
    assert.ok(problem(sizes), String(sizes));
  }

  // e.g. [25,25,25,25] becomes [25,27,23,25] when moving the middle rule by two cells.
  for (const sizes of [Array(4).fill(undefined), ['25%', undefined, '25%', undefined], Array(3).fill('33%'), ['20%', '30%', '50%']]) {
    for (let space = 21; space <= 301; space += 7) {
      const before = allocate(sizes, space);
      for (let i = 0; i < sizes.length - 1; i++) {
        const moved = moveBoundary(sizes, space, i, 2);
        const expected = before.slice();
        expected[i] += 2;
        expected[i + 1] -= 2;
        const context = JSON.stringify({sizes, space, boundary: i, delta: 2, before, moved});
        assert.equal(problem(moved), undefined, context);
        assert.deepEqual(allocate(moved, space), expected, context);
      }
    }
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
  /** The layout the config of `dir` gives the inner tab `label` of `tab`. */
  const layoutOf = async (dir, tab, label) => (await readConfig(dir)).config.pages.find((page) => page.tab === tab && page.label === label)?.layout;
  const context = () => ({ label: 'STATS', layout: { leftToRight: ['context', { panel: 'usage', size: '30%' }] } });
  const detail = () => ({ label: 'DETAIL', layout: { minWidth: 120, wide: { topToBottom: [{ leftToRight: ['context', { panel: 'usage', size: '45%' }], size: '45%' }, 'history'] }, narrow: 'history' } });
  try {
    // The inner tab's layout: only its size changes, comments, trailing commas, CRLF and the BOM included.
    {
      const before = '\uFEFF{\r\n  // mine\r\n  "tabs": {\r\n    "DATA": { "STATS": { "layout": { "leftToRight": ["context", { "panel": "usage", "size": "30%" }] } } }, // here\r\n  },\r\n}\r\n';
      const dir = agent({ 'config.jsonc': before });
      await createSizeStore(dir).resized('DATA', context(), [{ path: ['leftToRight', 1], size: '25.5%' }]);
      assert.equal(read(dir, 'config.jsonc'), before.replace('30%', '25.5%'));
      const { config, warnings } = await readConfig(dir);
      assert.deepEqual([warnings, config.pages[0].layout], [[], { leftToRight: ['context', { panel: 'usage', size: '25.5%' }] }]);
    }
    // YAML: the value's own text is replaced, quoted as it was.
    {
      const before = "# mine\ntabs:\n  DATA: # context\n    STATS:\n      layout:\n        leftToRight:\n          - context\n          - { panel: usage, size: \"30%\" }\n  MAP:\n    TREE:\n      layout: { leftToRight: [tree, { panel: location, size: 36% }] }\n    SESSIONS:\n      layout: { leftToRight: [sessions, { panel: location, size: '20%' }] }\n";
      const dir = agent({ 'config.yaml': before });
      const store = createSizeStore(dir);
      await store.resized('DATA', context(), [{ path: ['leftToRight', 1], size: '25.5%' }]);
      await store.resized('MAP', { label: 'TREE', layout: { leftToRight: ['tree', { panel: 'location', size: '36%' }] } }, [{ path: ['leftToRight', 1], size: '40%' }]);
      await store.resized('MAP', { label: 'SESSIONS', layout: { leftToRight: ['sessions', { panel: 'location', size: '20%' }] } }, [{ path: ['leftToRight', 1], size: '25%' }]);
      assert.equal(read(dir, 'config.yaml'), before.replace('"30%"', '"25.5%"').replace('36%', '40%').replace("'20%'", "'25%'"));
    }
    // A part without a size gets one: a panel id becomes an object with it, and the rest stays (another Pi's 10%).
    {
      const dir = agent({ 'config.json': '{ "tabs": { "DATA": { "STATS": { "layout": { "leftToRight": ["context", "usage", { "panel": "models", "size": "10%" }] } } } } }' });
      await createSizeStore(dir).resized('DATA', { label: 'STATS', layout: { leftToRight: ['context', 'usage', { panel: 'models', size: '20%' }] } }, [{ path: ['leftToRight', 0], size: '40%' }]);
      assert.deepEqual(await layoutOf(dir, 'DATA', 'STATS'), { leftToRight: [{ panel: 'context', size: '40%' }, 'usage', { panel: 'models', size: '10%' }] });
    }
    // The sizes of one moved boundary are written together, in JSON and in YAML.
    {
      const sizes = [{ path: ['leftToRight', 0], size: '24%' }, { path: ['leftToRight', 1], size: '26%' }];
      const shown = { label: 'STATS', layout: { leftToRight: ['context', 'usage', 'thinking', 'tools'] } };
      const layout = { leftToRight: [{ panel: 'context', size: '24%' }, { panel: 'usage', size: '26%' }, 'thinking', 'tools'] };
      const dir = agent({ 'config.json': '{ "tabs": { "DATA": { "STATS": { "layout": { "leftToRight": ["context", "usage", "thinking", "tools"] } } } } }' });
      await createSizeStore(dir).resized('DATA', shown, sizes);
      assert.deepEqual(await layoutOf(dir, 'DATA', 'STATS'), layout);
      const yaml = agent({ 'config.yaml': '# keep\ntabs:\n  DATA:\n    STATS:\n      layout: { leftToRight: [context, usage, thinking, tools] }\n' });
      await createSizeStore(yaml).resized('DATA', shown, sizes);
      assert.ok(read(yaml, 'config.yaml').startsWith('# keep\n'), read(yaml, 'config.yaml'));
      assert.deepEqual(await layoutOf(yaml, 'DATA', 'STATS'), layout);
    }
    // An inner tab without a layout gets the one on screen, in JSON and in YAML.
    {
      const dir = agent({ 'config.json': '{ "tabs": { "DATA": { "DETAIL": {} } } }' });
      await createSizeStore(dir).resized('DATA', detail(), [{ path: ['wide', 'topToBottom', 0], size: '40%' }]);
      const { config } = await readConfig(dir);
      assert.deepEqual(config.pages, [{ tab: 'DATA', label: 'DETAIL', layout: { ...detail().layout, wide: { topToBottom: [{ leftToRight: ['context', { panel: 'usage', size: '45%' }], size: '40%' }, 'history'] } } }]);
      const yaml = agent({ 'config.yaml': '# keep\ntabs:\n  DATA: # here\n    DETAIL:\n      layout: history\n' });
      await createSizeStore(yaml).resized('DATA', detail(), [{ path: ['wide', 'topToBottom', 0], size: '40%' }]);
      assert.match(read(yaml, 'config.yaml'), /^# keep\ntabs:\n  DATA:\s+# here\n/, 'comments stay');
      assert.equal((await layoutOf(yaml, 'DATA', 'DETAIL')).wide.topToBottom[0].size, '40%', 'a layout of another shape is replaced');
    }
    // Tabs and inner tabs named with numbers: their own entries get the sizes, and the file keeps its order
    // (JavaScript would put "1" before "2" and "10"), in JSON and in YAML, where the names are numbers.
    {
      const inner = (size) => ({ label: '10', layout: { leftToRight: ['context', 'history', { panel: 'usage', size }] } });
      const order = async (dir) => (await readConfig(dir)).config.pages.map((page) => page.tab + ' > ' + page.label);
      const before = '{ "tabs": { "2": { "10": { "layout": { "leftToRight": ["context", "history", { "panel": "usage", "size": "30%" }] } }, "1": { "layout": "history" } }, "1": { "10": { "layout": "context" } } } }';
      const dir = agent({ 'config.json': before });
      await createSizeStore(dir).resized('2', inner('30%'), [{ path: ['leftToRight', 2], size: '25%' }]);
      assert.equal(read(dir, 'config.json'), before.replace('30%', '25%'));
      assert.deepEqual(await order(dir), ['2 > 10', '2 > 1', '1 > 10']);
      const yaml = agent({ 'config.yaml': 'tabs:\n  2:\n    10:\n      layout: { leftToRight: [context, history, { panel: usage, size: 30% }] }\n    1:\n      layout: history\n  1:\n    10:\n      layout: context\n' });
      const store = createSizeStore(yaml);
      await store.resized('2', inner('30%'), [{ path: ['leftToRight', 2], size: '25%' }]);
      assert.equal(read(yaml, 'config.yaml'), 'tabs:\n  2:\n    10:\n      layout: { leftToRight: [context, history, { panel: usage, size: 25% }] }\n    1:\n      layout: history\n  1:\n    10:\n      layout: context\n');
      // A part without a size: the file is written again, with the names it had.
      await store.resized('2', inner('25%'), [{ path: ['leftToRight', 0], size: '40%' }]);
      const { config, warnings } = await readConfig(yaml);
      assert.deepEqual([warnings, await order(yaml)], [[], ['2 > 10', '2 > 1', '1 > 10']], read(yaml, 'config.yaml'));
      assert.deepEqual(config.pages[0].layout, { leftToRight: [{ panel: 'context', size: '40%' }, 'history', { panel: 'usage', size: '25%' }] });
      assert.doesNotMatch(read(yaml, 'config.yaml'), /["']/, 'no name is written again as a string');
    }
    // A built-in layout: as it is on screen, it goes to sizes.json with the built-in one, and the config is
    // left as it was (an inner tab without a layout, no inner tab, empty tabs, no config file, not even the folder).
    {
      const builtIn = detail().layout;
      const moved = structuredClone(builtIn);
      moved.wide.topToBottom[0].size = '42%';
      moved.wide.topToBottom[0].leftToRight[1].size = '33.5%';
      for (const [files, gone] of [
        [{ 'config.json': '{ "tabs": { "DATA": { "DETAIL": {} } } }' }],
        [{ 'config.jsonc': '{\n  "features": { "quest": true } // on\n}\n' }],
        [{ 'config.yaml': 'tabs: {} # none yet\n' }],
        [{}],
        [{}, true],
      ]) {
        const dir = agent(files);
        if (gone) rmSync(join(dir, 'pie-boy'), { recursive: true });
        const store = createSizeStore(dir);
        const page = { ...detail(), builtIn };
        await store.resized('DATA', page, [{ path: ['wide', 'topToBottom', 0], size: '40%' }]);
        await store.resized('DATA', page, [{ path: ['wide', 'topToBottom', 0, 'leftToRight', 1], size: '33.5%' }, { path: ['wide', 'topToBottom', 0], size: '42%' }]);
        for (const [name, text] of Object.entries(files)) assert.equal(read(dir, name), text, 'the config is left as it was');
        assert.deepEqual(readdirSync(join(dir, 'pie-boy')).sort(), [...Object.keys(files), 'sizes.json'].sort(), 'no config file is made');
        assert.deepEqual(keptLayouts(dir)('DATA', 'DETAIL', builtIn), moved, 'the next start shows it');
        assert.deepEqual(page.layout, builtIn, 'the layout the page was built from is not changed');
      }
    }
    // Kept on another built-in layout (before an update to pie-boy changed it): not used, and
    // replaced by the next sizes; another inner tab's stays.
    {
      const builtIn = detail().layout;
      const dir = agent({ 'sizes.json': JSON.stringify({ DATA: { DETAIL: { builtIn: 'history', layout: 'history' }, STATUS: { builtIn: 'vitals', layout: 'vitals' } } }) });
      assert.equal(keptLayouts(dir)('DATA', 'DETAIL', builtIn), undefined);
      assert.equal(keptLayouts(dir)('DATA', 'STATUS', 'vitals'), 'vitals');
      await createSizeStore(dir).resized('DATA', { ...detail(), builtIn }, [{ path: ['wide', 'topToBottom', 0], size: '40%' }]);
      const moved = structuredClone(builtIn);
      moved.wide.topToBottom[0].size = '40%';
      assert.deepEqual(JSON.parse(read(dir, 'sizes.json')), { DATA: { DETAIL: { builtIn, layout: moved }, STATUS: { builtIn: 'vitals', layout: 'vitals' } } });
    }
    // From a drag to the next start, and a drag after that start: layout.ts shows what was kept, and the
    // size kept before stays when another boundary of the layout shown is moved.
    {
      const dir = agent();
      const start = () => createTabs(undefined, [], keptLayouts(dir)).find((tab) => tab.label === 'INV').pages.find((page) => page.label === 'PROMPT');
      const first = start();
      await createSizeStore(dir).resized('INV', first, [{ path: ['wide', 'leftToRight', 0], size: '40%' }]);
      const second = start();
      assert.deepEqual([second.layout.wide.leftToRight[0].size, second.builtIn], ['40%', first.builtIn]);
      await createSizeStore(dir).resized('INV', second, [{ path: ['narrow', 'topToBottom', 0], size: '30%' }]);
      const third = start();
      assert.deepEqual([third.layout.wide.leftToRight[0].size, third.layout.narrow.topToBottom[0].size], ['40%', '30%']);
    }
    // A layout of the config's whose inner tab, or config file, is gone since pie-boy read it is written nowhere.
    {
      const shown = { label: 'TEST', layout: { leftToRight: ['context', 'usage'] } };
      for (const before of ['{ "tabs": {} }', '{ "tabs": { "TERM": { "SHELL": {} } } }']) {
        const dir = agent({ 'config.json': before });
        await assert.rejects(createSizeStore(dir).resized('TERM', shown, [{ path: ['leftToRight', 0], size: '30%' }]), /config\.json: tabs: no inner tab TERM > TEST$/);
        assert.deepEqual([read(dir, 'config.json'), readdirSync(join(dir, 'pie-boy'))], [before, ['config.json']]);
      }
      const none = agent();
      await assert.rejects(createSizeStore(none).resized('TERM', shown, [{ path: ['leftToRight', 0], size: '30%' }]), /no config file$/);
      assert.deepEqual(readdirSync(join(none, 'pie-boy')), []);
    }
    // The last size saved wins: another Pi's size of another boundary stays; a layout of
    // another shape is replaced by the one on screen, with what the file had where a part cannot be shown.
    {
      const other = { layout: { minWidth: 120, wide: { topToBottom: [{ leftToRight: ['context', { panel: 'usage', size: '50%' }], size: '45%' }, 'history'] }, narrow: 'history' } };
      const dir = agent({ 'config.json': JSON.stringify({ tabs: { DATA: { DETAIL: other } } }) });
      await createSizeStore(dir).resized('DATA', detail(), [{ path: ['wide', 'topToBottom', 0], size: '40%' }]);
      const column = (await layoutOf(dir, 'DATA', 'DETAIL')).wide.topToBottom[0];
      assert.deepEqual([column.size, column.leftToRight[1].size], ['40%', '50%']);
      const file = () => JSON.stringify({ tabs: { DATA: { STATS: { layout: 'context' } } } });
      const shown = { label: 'STATS', layout: { leftToRight: [{ error: 'NO PANEL: terminal:x', raw: 'terminal:x' }, { panel: 'usage', size: '30%' }] } };
      const changed = agent({ 'config.json': file() });
      await createSizeStore(changed).resized('DATA', shown, [{ path: ['leftToRight', 1], size: '25%' }]);
      assert.deepEqual(JSON.parse(read(changed, 'config.json')).tabs.DATA.STATS.layout, { leftToRight: ['terminal:x', { panel: 'usage', size: '25%' }] });
      // A part that cannot be shown and got a size: what the file had, with the size.
      for (const [raw, part] of [['terminal:x', { panel: 'terminal:x', size: '35%' }], [{ panel: 'terminal:y', size: '20%' }, { panel: 'terminal:y', size: '35%' }]]) {
        const again = agent({ 'config.json': file() });
        await createSizeStore(again).resized('DATA', { label: 'STATS', layout: { leftToRight: [{ error: 'NO PANEL', raw, size: '20%' }, 'usage'] } }, [{ path: ['leftToRight', 0], size: '35%' }]);
        assert.deepEqual(JSON.parse(read(again, 'config.json')).tabs.DATA.STATS.layout, { leftToRight: [part, 'usage'] });
      }
    }
    // Sizes are written one after another: two at once in a layout both stay.
    {
      const dir = agent({ 'config.json': JSON.stringify({ tabs: { DATA: { DETAIL: { layout: detail().layout } } } }) });
      const store = createSizeStore(dir);
      const page = detail();
      await Promise.all([store.resized('DATA', page, [{ path: ['wide', 'topToBottom', 0], size: '40%' }]), store.resized('DATA', page, [{ path: ['wide', 'topToBottom', 0, 'leftToRight', 1], size: '33%' }])]);
      const column = (await layoutOf(dir, 'DATA', 'DETAIL')).wide.topToBottom[0];
      assert.deepEqual([column.size, column.leftToRight[1].size], ['40%', '33%']);
    }
    // YAML number 2 and string "2" would both address the same tab. Do not guess which one to edit.
    {
      const before = 'tabs:\n  DATA:\n    2: { layout: history }\n    "2": { layout: { leftToRight: [usage, context] } }\n';
      const dir = agent({ 'config.yaml': before });
      const page = { label: '2', layout: { leftToRight: ['usage', 'context'] } };
      await assert.rejects(createSizeStore(dir).resized('DATA', page, [{path: ['leftToRight', 0], size: '30%'}]), /"2" is written twice/);
      assert.equal(read(dir, 'config.yaml'), before);
    }
    // A file that cannot be read as written, or whose keys are written twice, is left alone, and why is told.
    for (const [text, why] of [
      ['{ "tabs": { "DATA": { "DETAIL": { "layout": "nope" ', /line 1, column \d+: /],
      ['{ "tabs": { "DATA": { "DETAIL": { "layout": "history" } } }, "tabs": {} }', /each key is written once \(line 1, column \d+: "tabs" is written twice/],
      ['{ "tabs": [] }', /tabs: must be an object$/],
      ['{ "tabs": { "DATA": [] } }', /tabs\.DATA: must be an object$/],
      ['[]', /must hold an object/],
    ]) {
      const dir = agent({ 'config.json': text });
      const store = createSizeStore(dir);
      const page = detail();
      await assert.rejects(store.resized('DATA', page, [{ path: ['wide', 'topToBottom', 0], size: '40%' }]), (error) => error.message.startsWith(join(dir, 'pie-boy', 'config.json') + ': ') && why.test(error.message), text);
      assert.equal(read(dir, 'config.json'), text, 'left as it was');
      // A size that was not saved does not stop the next one, which writes the layout on screen with it.
      writeFileSync(join(dir, 'pie-boy', 'config.json'), '{ "tabs": { "DATA": { "DETAIL": {} } } }');
      await store.resized('DATA', page, [{ path: ['wide', 'topToBottom', 0, 'leftToRight', 1], size: '33%' }]);
      const column = (await layoutOf(dir, 'DATA', 'DETAIL')).wide.topToBottom[0];
      assert.deepEqual([column.size, column.leftToRight[1].size], ['40%', '33%']);
    }
    // What would not read back as written is not written: a layout a YAML 1.1 merge key gives.
    {
      const before = '%YAML 1.1\n---\ntabs:\n  TERM:\n    SHELL: &base\n      layout: { leftToRight: [transcript, { panel: terminal:sh, size: 40% }] }\n    OTHER:\n      <<: *base\n';
      const dir = agent({ 'config.yaml': before });
      await assert.rejects(createSizeStore(dir).resized('TERM', { label: 'OTHER', layout: { leftToRight: ['transcript', { panel: 'terminal:sh', size: '40%' }] } }, [{ path: ['leftToRight', 1], size: '35%' }]), /config\.yaml: not written: /);
      assert.equal(read(dir, 'config.yaml'), before);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
