// A diff drawn in parts (split-diff.ts): one column shows a change's removed lines before
// its added ones; a long line is drawn in pieces, numbered on the first, with the emphasis
// on the piece holding the change; a long diff, or a long line, is parsed and made into
// parts in turns.
import assert from 'node:assert/strict';
import { load, plain, theme } from './support.mjs';

export default async function () {
  const { parseDiff, prepareDiff, startParts, readyParts, drawDiffPart } = await load('split-diff.ts');
  const section = (body) => ({ path: 'x.txt', lines: ['diff --git a/x.txt b/x.txt', '--- a/x.txt', '+++ b/x.txt', `@@ -1,${body.filter((line) => !line.startsWith('+')).length} +1,${body.filter((line) => !line.startsWith('-')).length} @@`, ...body] });
  const text = (part, width) => drawDiffPart(part, width, theme).map(plain).join('\n');

  // One column (too narrow for two panes): the removed lines of a change, then the added ones.
  const change = parseDiff(section([' same', '-old 1', '+new 1', '-old 2', '+new 2', ' after']));
  const narrow = readyParts(change, 30).map((part) => text(part, 30)).join('\n');
  const order = ['same', 'old 1', 'old 2', 'new 1', 'new 2', 'after'].map((word) => narrow.indexOf(word));
  assert.deepEqual(order, [...order].sort((a, b) => a - b), narrow);
  assert.ok(order.every((at) => at >= 0));

  // A line of 5000 characters: three pieces of 2048; only the first has the line number.
  const long = parseDiff(section([`-${'x'.repeat(5000)}`, `+${'x'.repeat(4500)}y${'x'.repeat(499)}`]));
  const rows = readyParts(long, 200).filter((part) => part.kind === 'row');
  assert.equal(rows.length, 3);
  assert.match(text(rows[0], 200), /^\s+▌\s+1 x/);
  assert.doesNotMatch(text(rows[1], 200).split('\n')[0], /\b1 x/, 'no number on a later piece');
  // The emphasis on the changed middle (character 4500) is on the third piece only.
  const backgrounds = (part) => new Set(drawDiffPart(part, 200, theme).join('').match(/\x1b\[48;[0-9;]*m/g) ?? []).size;
  assert.ok(backgrounds(rows[2]) > backgrounds(rows[0]), 'the emphasis is on the piece with the change');

  // A diff of 100 000 changed lines is parsed and made into parts in turns: Pi gets the
  // event loop meanwhile, and the parts are not made at once when drawn.
  const big = section(Array.from({ length: 100_000 }, (_, index) => `+line ${index}`));
  let turns = 0;
  const tick = setInterval(() => turns++, 0);
  const parsed = await prepareDiff(big);
  assert.ok(turns > 0, 'parsing gave Pi turns');
  assert.equal(parseDiff(big), parsed, 'parsed once');
  assert.equal(readyParts(parsed, 200), undefined, 'a long diff has no parts until they are made');
  turns = 0;
  await startParts(parsed, 200);
  clearInterval(tick);
  assert.ok(turns > 0, 'making the parts gave Pi turns');
  assert.ok(readyParts(parsed, 200).length > 100_000);

  // A line of two million characters, not ASCII, changed: cut into pieces and its
  // emphasis found in turns too, so neither making the parts nor drawing one stops Pi.
  const line = 'あ'.repeat(2_000_000);
  const wide = parseDiff(section(['-' + line + 'い', '+' + line + 'う']));
  assert.equal(readyParts(wide, 200), undefined, 'a long line is not made into parts at once');
  let gap = 0;
  let at = performance.now();
  const watch = setInterval(() => { const now = performance.now(); gap = Math.max(gap, now - at); at = now; }, 1);
  await startParts(wide, 200);
  clearInterval(watch);
  assert.ok(gap < 150, 'Pi stopped for ' + Math.round(gap) + ' ms');
  const piece = readyParts(wide, 200).find((part) => part.kind === 'row' && part.piece === 500);
  const drawStart = performance.now();
  drawDiffPart(piece, 200, theme);
  assert.ok(performance.now() - drawStart < 100, 'a piece is drawn for its own characters');
  console.log('split diff assertions passed');
}
