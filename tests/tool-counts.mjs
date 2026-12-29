// The tool lists keep every call on the branch, and STATUS's TOOLS and FAIL count them all.
// Built from the branch, the lists are in the calls' order, point to Pi's arguments and
// results rather than copies, and THINKING takes the latest assistant thinking.
import assert from 'node:assert/strict';
import { load, plain, theme, tui } from './support.mjs';

export default async function () {
  const { createToolData, pushTool, finishTool, rebuildFromBranch } = await load('state/tools.ts');

  // Live: every call is kept and counted.
  const live = createToolData();
  for (let i = 0; i < 350; i++) {
    pushTool(live, { id: `c${i}`, name: 'bash', summary: '', status: 'running', nested: false });
    finishTool(live, `c${i}`, i % 7 === 0, 1);
  }
  assert.equal(live.tools.length, 350);
  assert.deepEqual([live.ok, live.failed], [300, 50]);

  // Resumed: the whole branch is counted, however long.
  const entries = [];
  const add = (message) => entries.push({ type: 'message', id: `e${entries.length}`, parentId: entries.length ? `e${entries.length - 1}` : null, message });
  for (let i = 0; i < 4000; i++) {
    add({ role: 'assistant', content: [{ type: 'toolCall', id: `t${i}`, name: 'read', arguments: { path: 'x' } }] });
    add({ role: 'toolResult', toolCallId: `t${i}`, isError: i % 4 === 0, content: [{ type: 'text', text: 'ok' }] });
  }
  add({ role: 'assistant', content: [{ type: 'toolCall', id: 'open', name: 'bash', arguments: {} }] });
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const resumed = createToolData();
  rebuildFromBranch(resumed, { getLeafEntry: () => entries.at(-1), getEntry: (id) => byId.get(id) });
  assert.equal(resumed.tools.length, 4001);
  assert.equal(resumed.log.length, 4001);
  assert.deepEqual([resumed.logOk, resumed.logFailed], [3000, 1000]);
  assert.deepEqual([resumed.ok, resumed.failed], [3000, 1000], 'a call without its result yet is not counted');

  // An interrupted response does not invalidate a result Pi already recorded.
  const interrupted = {
    type: 'message', parentId: null,
    message: { role: 'assistant', stopReason: 'aborted', content: [
      { type: 'toolCall', id: 'done', name: 'read', arguments: { path: 'a' } },
      { type: 'toolCall', id: 'pending', name: 'read', arguments: { path: 'b' } },
    ] },
  };
  const recordedResult = {
    type: 'message', parentId: 'response',
    message: { role: 'toolResult', toolCallId: 'done', isError: false, content: [{ type: 'text', text: 'ok' }] },
  };
  const restored = createToolData();
  rebuildFromBranch(restored, { getLeafEntry: () => recordedResult, getEntry: () => interrupted });
  assert.deepEqual(restored.tools.map(tool => tool.status), ['ok', 'unfinished']);
  assert.deepEqual([restored.ok, restored.failed, restored.logOk, restored.logFailed], [1, 0, 1, 0]);

  // In order, Pi's own objects, and the latest thinking.
  const small = [];
  const push = (message) => small.push({ type: 'message', id: `s${small.length}`, parentId: small.length ? `s${small.length - 1}` : null, message });
  const firstArgs = { path: 'a' };
  const firstContent = [{ type: 'text', text: 'first result' }];
  push({ role: 'assistant', content: [{ type: 'thinking', thinking: 'older thought' }, { type: 'toolCall', id: 'a', name: 'read', arguments: firstArgs }, { type: 'toolCall', id: 'b', name: 'grep', arguments: { pattern: 'x' } }] });
  push({ role: 'toolResult', toolCallId: 'a', isError: false, content: firstContent, details: { kept: true } });
  push({ role: 'toolResult', toolCallId: 'b', isError: true, content: [{ type: 'text', text: 'no' }] });
  push({ role: 'assistant', content: [{ type: 'thinking', thinking: 'newest\nthought' }, { type: 'toolCall', id: 'c', name: 'bash', arguments: { command: 'ls' } }] });
  const smallById = new Map(small.map((entry) => [entry.id, entry]));
  const built = createToolData();
  rebuildFromBranch(built, { getLeafEntry: () => small.at(-1), getEntry: (id) => smallById.get(id) });
  assert.deepEqual(built.tools.map((tool) => tool.id), ['a', 'b', 'c']);
  assert.deepEqual(built.log.map((item) => item.id), ['a', 'b', 'c']);
  assert.deepEqual(built.tools.map((tool) => tool.status), ['ok', 'error', 'running']);
  assert.equal(built.log[0].args, firstArgs, "the call's arguments are Pi's object");
  assert.equal(built.log[0].result.content, firstContent, "the result's content is Pi's array");
  assert.deepEqual(built.log[0].result.details, { kept: true });
  assert.equal(built.log[2].result, undefined, 'a call without its result yet');
  assert.deepEqual(built.thinking, ['newest', 'thought'], 'the latest thinking, by lines');

  push({ role: 'assistant', content: [{ type: 'text', text: 'done' }] });
  rebuildFromBranch(built, { getLeafEntry: () => small.at(-1), getEntry: (id) => smallById.get(id) });
  assert.deepEqual(built.thinking, [], 'no thinking in the latest response, so none');

  // Reopening a branch restores the calls Pi recorded, not just their parent.
  const { setupTools, toolData } = await load('features/tools.ts');
  const state = {}, handlers = new Map();
  setupTools({ on: (event, handler) => handlers.set(event, handler) }, { state, requestRender() {} });
  const data = toolData(state);
  const start = (toolCallId, toolName, args, parentToolCallId) =>
    handlers.get('tool_execution_start')({ toolCallId, toolName, args, parentToolCallId });
  const finish = (toolCallId, isError, durationMs, parentToolCallId) =>
    handlers.get('tool_execution_end')({ toolCallId, isError, durationMs, parentToolCallId, result: { content: [] } });
  start('p', 'codemode', {});
  start('p/1', 'bash', { command: 'one' }, 'p');
  finish('p/1', false, 10, 'p');
  start('p/2', 'bash', { command: 'two' }, 'p');
  finish('p/2', true, 20, 'p');
  finish('p', false, 40);
  const counts = () => [data.ok + data.failed, data.failed, data.logOk, data.logFailed];
  assert.deepEqual(counts(), [3, 1, 1, 0]);
  const before = structuredClone(data.tools);
  const parent = { type: 'toolCall', id: 'p', name: 'codemode', arguments: {} };
  const result = { role: 'toolResult', toolCallId: 'p', isError: false, content: [], durationMs: 40, nestedCalls: {
    complete: true, calls: [
      { id: 'p/1', name: 'bash', arguments: { command: 'one' }, status: 'ok', durationMs: 10 },
      { id: 'p/2', name: 'bash', arguments: { command: 'two' }, status: 'error', durationMs: 20 },
    ],
  } };
  const restore = (event, messages) => {
    const branch = messages.map((message, i) => ({ type: 'message', message, parentId: i ? String(i - 1) : null }));
    handlers.get(event)({}, { sessionManager: { getLeafEntry: () => branch.at(-1), getEntry: id => branch[Number(id)] } });
  };
  const turn = [{ role: 'assistant', content: [parent] }, result];
  restore('session_start', turn);
  assert.deepEqual(counts(), [3, 1, 1, 0], 'resume keeps TOOLS and FAIL; EXEC LOG counts only the parent');
  assert.deepEqual(data.tools, before);
  restore('session_tree', []);
  assert.deepEqual(counts(), [0, 0, 0, 0]);
  restore('session_tree', turn);
  assert.deepEqual(data.tools, before);
  assert.deepEqual(counts(), [3, 1, 1, 0]);
  assert.deepEqual(data.log.map(item => item.id), ['p']);
  assert.equal(data.lastErrorAt, undefined);

  // A missing argument is not a missing call. An unfinished call is neither a
  // failure nor still active. Keep Pi's order even when sibling results arrive out of order.
  const sibling = { ...parent, id: 'q' };
  const partial = { ...result, toolCallId: 'q', nestedCalls: { complete: false, calls: [
    { id: 'q/1', name: 'read', argumentsBytes: 9014, status: 'ok', durationMs: 0 },
    { id: 'q/1/1', name: 'bash', arguments: { command: 'pending' }, status: 'unfinished' },
  ] } };
  restore('session_tree', [{ role: 'assistant', content: [parent, sibling] }, partial, result]);
  assert.deepEqual(data.tools.map(t => t.id), ['p', 'p/1', 'p/2', 'q', 'q/1', 'q/1/1']);
  assert.deepEqual(counts(), [5, 1, 2, 0]);
  assert.equal(data.tools.at(-1).status, 'unfinished');
  assert.equal(data.tools.at(-2).durationMs, 0);
  assert.match(data.tools.at(-2).summary, /9014/);
  assert.equal(data.active.size, 0);
  assert.deepEqual(data.log.map(item => item.id), ['p', 'q']);

  // After layout, the rows must appear without a key press or a tool event.
  await load('panels/tool-list.ts');
  const { PANELS } = await load('panels/registry.ts');
  const terminal = { columns: 80, rows: 3, write() {}, hideCursor() {}, showCursor() {}, stop() {} };
  const screen = new tui.TuiAltScreen(terminal, true);
  screen.altScreenActive = true;
  const panel = PANELS.get('tools')({ state, theme: () => theme, focused: () => false, tui: () => screen });
  try {
    screen.setLayoutRoot(panel.component);
    for (const [rows, expected] of [[3, '↳… bash pending'], [7, '↳✗ bash two']]) {
      terminal.rows = rows;
      screen.renderNow();
      const shown = () => screen.getScreenLines().some(line => plain(line).includes(expected));
      for (let i = 0; i < 50 && !shown(); i++) await new Promise(r => setTimeout(r, 10));
      assert.ok(shown(), 'TOOL LOG draws ' + expected + ' at height ' + rows);
    }
  } finally { screen.stop(); }

  // A repeated call id does not give an earlier, unanswered call the later call's children.
  restore('session_tree', [turn[0], ...turn]);
  assert.deepEqual(data.tools.map(t => t.id), ['p', 'p', 'p/1', 'p/2']);
  assert.deepEqual(counts(), [3, 1, 1, 0]);
}
