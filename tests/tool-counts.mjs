// The tool lists keep every call on the branch, and STATUS's TOOLS and FAIL count them all.
// Built from the branch, the lists are in the calls' order, point to Pi's arguments and
// results rather than copies, and THINKING takes the latest assistant thinking.
import assert from 'node:assert/strict';
import { load } from './support.mjs';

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
}
