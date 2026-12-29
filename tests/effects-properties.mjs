// ADR 0003/0004: EFFECTS may omit unchanged text, but not edits or their positions.
import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import { assistant, load, user } from './support.mjs';

// Repeated words make ambiguous matches common. Include empty lines and a final newline.
const word = fc.constantFrom('A', 'B', '改', '🌱', 'é', 'e\u0301');
const line = fc.oneof(word, fc.constant(''), fc.constant(' '), fc.string({ maxLength: 12 }));
const document = fc.array(line, { maxLength: 16 }).map(lines => lines.join('\n'));
const runs = { seed: 42, numRuns: 2000 };

export async function replayChanges() {
  const { textHunks } = await load('state/context-diff.ts');
  const lines = text => text === '' ? [] : text.split('\n');

  await fc.assert(fc.property(document, document, (before, after) => {
    const remaining = lines(before);
    const result = [];
    for (const change of textHunks(before, after)) {
      if (typeof change === 'number') {
        // An omitted passage stands for this many unchanged lines from the original.
        assert.ok(change > 0 && change <= remaining.length, 'omitted lines must exist in the original');
        result.push(...remaining.splice(0, change));
      } else {
        assert.deepEqual(change.removed, remaining.splice(0, change.removed.length), 'deleted lines in source order');
        result.push(...change.added);
      }
    }
    assert.deepEqual(remaining, [], 'the diff accounts for the entire original');
    assert.deepEqual(result, lines(after), 'applying the edits must give the observed text');
  }), runs);
}

export async function countUnchanged() {
  const { ContextMeter } = await load('state/context.ts');
  const { prepareRequestCapture } = await load('state/request-context.ts');
  const { atOnce } = await load('state/turns.ts');

  // The edited thought belongs to another model. Omitting it must not erase
  // either unchanged user message on its sides, or count the thought as unchanged.
  const messages = suffix => [
    user('first' + suffix), user('left'),
    assistant('', { content: [{ type: 'thinking', thinking: 'thought' + suffix }] }),
    user('right'), user('last' + suffix),
  ];
  const capture = atOnce(prepareRequestCapture(new ContextMeter(), { messages: messages(''), entries: [] },
    messages(' edited'), { leafId: null, hidden: new Set(), model: { provider: 'p', api: 'a', id: 'another' } }));
  assert.deepEqual(capture.conversation.map(gap => gap.common), [0, 2], 'left and right both separate the visible edits');

  // old A A -> A A new: the two edits surround two messages, not one distinct word.
  const middle = fc.array(word, { minLength: 1, maxLength: 12 });
  await fc.assert(fc.property(middle, unchanged => {
    const before = ['old', ...unchanged];
    const after = [...unchanged, 'new'];
    const recorded = { messages: before.map(text => user(text)), entries: [] };
    const observed = after.map(text => user(text));
    const input = atOnce(prepareRequestCapture(new ContextMeter(), recorded, observed,
      { leafId: null, hidden: new Set() }));

    const example = JSON.stringify(before) + ' -> ' + JSON.stringify(after);
    const gaps = input.conversation;
    assert.equal(gaps.length, 2, 'separate the two edits: ' + example);
    assert.equal(gaps[0].common, 0, 'messages before the deletion: ' + example);
    assert.equal(gaps[1].common, unchanged.length, 'messages between the edits: ' + example);
    assert.deepEqual(gaps.map(gap => ({
      removed: gap.before.map(part => part.text),
      added: gap.after.map(part => part.text),
    })), [
      { removed: ['old'], added: [] },
      { removed: [], added: ['new'] },
    ], example);
  }), runs);
}
