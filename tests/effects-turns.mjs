// A large edit within one message must leave time for Pi input, not just yield between messages.
import assert from 'node:assert/strict';
import { load, user } from './support.mjs';

export default async function () {
  const { prepareRequestCapture } = await load('state/request-context.ts');
  const { startTurns } = await load('state/turns.ts');
  // "keep 0 / old 0 / keep 1 / old 1" becomes "keep 0 / new 0 / keep 1 / new 1".
  const pairs = Array.from({ length: 1000 }, (_, i) => i);
  const message = word => user(pairs.map(i => `keep ${i}\n${word} ${i}`).join('\n'));
  const recorded = { messages: [message('old')], entries: [] };
  // Exclude token measurement: a pause there says nothing about the diff itself.
  const meter = { *measuring() { return []; } };
  const work = prepareRequestCapture(meter, recorded, [message('new')], { leafId: null, hidden: new Set() });
  let snapshot;
  // As in context-counting, advance a synthetic clock so scheduling does not depend on CPU speed.
  const now = performance.now;
  let clock = 0;
  try {
    performance.now = () => (clock += 10);
    startTurns(work, value => { snapshot = value; });
  } finally {
    performance.now = now;
  }
  assert.ok(!snapshot, 'Pi gets a turn before the edit is ready');
  for (let turn = 0; !snapshot && turn < 1000; turn++) {
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.ok(snapshot, 'the diff resumes and finishes');
  assert.equal(snapshot.conversation.length, 1);
  const hunks = snapshot.conversation[0].hunks;
  assert.equal(hunks.length, 2 * pairs.length);
  for (const i of pairs) {
    assert.equal(hunks[2 * i], 1, `keep line ${i}`);
    assert.deepEqual(hunks[2 * i + 1], { removed: [`old ${i}`], added: [`new ${i}`] });
  }
}
