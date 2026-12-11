// The tool lists keep every call on the branch, and STATUS's TOOLS and FAIL count them all.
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
}
