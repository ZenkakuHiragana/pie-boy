// A tool definition reads the same in INV and EFFECTS: three columns of arguments, the whole definition for one side, the changes for two.
import assert from 'node:assert/strict';
import { load, plain, theme, tui } from './support.mjs';

const schema = (properties, required = [], extra = {}) => ({ type: 'object', properties, required, ...extra });
const share = (required, maximum, description = '文書の共有リンクを発行する。') => ({
  description,
  parameters: schema({ document_id: { type: 'string', description: '文書ID' }, expires_in_days: { type: 'integer', description: '有効日数', maximum } }, required),
});

export default async function () {
  const { toolDefinitionLines } = await load('panels/tool-definition.ts');
  const rows = (width, before, after) => {
    const lines = toolDefinitionLines(theme, width, before, after);
    for (const line of lines) assert.ok(tui.visibleWidth(line) <= width, `${JSON.stringify(plain(line))} is wider than ${width}`);
    return lines.map((line) => plain(line).trimEnd());
  };
  const body = (lines) => lines.filter(Boolean).map((line) => line.replace(/ ─+$/, ''));

  // One side: DESCRIPTION and PARAMETERS whole; the need under the name, the constraint under the type.
  assert.deepEqual(body(rows(60, undefined, share(['document_id'], 30))), [
    ' DESCRIPTION',
    '   文書の共有リンクを発行する。',
    ' PARAMETERS',
    '   document_id      string      文書ID',
    '   required',
    '   expires_in_days  integer     有効日数',
    '   optional         maximum 30',
  ]);
  const headed = rows(60, share([], 30), undefined);
  assert.match(headed[0], /^ DESCRIPTION ─+$/);
  assert.equal(tui.visibleWidth(headed[0]), 59, 'the rule leaves a margin as on the left');
  assert.equal(headed.filter((line) => line === '').length, 2, 'a blank line before PARAMETERS and between arguments');

  // Both sides: the need made required and the maximum lowered at once, by column; the unchanged argument is left out.
  assert.deepEqual(body(rows(60, share(['document_id'], 30), share(['document_id', 'expires_in_days'], 7))), [
    ' PARAMETERS',
    '   expires_in_days  integer     有効日数',
    ' − optional         maximum 30',
    ' + required         maximum  7',
  ]);
  assert.deepEqual(rows(60, share([], 30), share([], 30)), []);
  assert.deepEqual(rows(60, undefined, undefined), []);

  const long = (maxLength, required) => ({description:'Question.', parameters: schema({
    question:{type:'string', maxLength, description:'A specific question about earlier in this conversation: an output, source of a finding, reason for a decision, or evidence behind notes.'}
  },required)});
  const revised = rows(65,long(30,[]),long(10,['question']));
  assert.match(revised[1], /question  string +A specific question/);
  assert.match(revised[2], /− optional  maxLength 30 +this conversation/);
  assert.match(revised[3], /\+ required  maxLength 10 +of a finding/);
  assert.match(revised.at(-1), /or evidence behind notes\./);

  // Several constraints line up their values; a long description wraps in its own column.
  const expand = {
    description: 'Expand.',
    parameters: schema({
      text: { type: 'string', description: 'Literal text copied from the compacted stub or truncated passage to expand.', minLength: 1, maxLength: 4000 },
      cursor: { type: 'string', description: 'Continuation cursor.' },
    }, ['text']),
  };
  assert.deepEqual(body(rows(50, expand, undefined)).slice(2), [
    ' PARAMETERS',
    '   text      string          Literal text copied',
    '   required  minLength    1  from the compacted',
    '             maxLength 4000  stub or truncated',
    '                             passage to expand.',
    '   cursor    string          Continuation cursor.',
    '   optional',
  ]);
  // Narrow: the name and the type wrap so the description keeps room, and nothing is cut.
  const tight = rows(30, { description: '', parameters: schema({ a_very_long_argument_name: { type: 'string', description: 'Long words wrap.' } }) }, undefined);
  assert.deepEqual(tight.slice(1), ['   a_very_l  string  Long', '   ong_argu          words', '   ment_nam          wrap.', '   e', '   optional']);
  for (let width = 10; width <= 90; width += 7) rows(width, expand, { ...expand, description: '説明'.repeat(40) });

  // An argument added or removed is shown whole with its sign on every row; a changed type keeps the name only.
  const search = (properties, extra) => ({ description: 'Search.', parameters: schema(properties, [], extra) });
  const limit = { type: 'integer', minimum: 1, maximum: 10 };
  const lang = { type: 'string', description: '検索対象の言語', enum: ['ja', 'en'] };
  const plus = body(rows(70, search({ limit }), search({ limit, lang }))).slice(1);
  assert.deepEqual(plus, [' + lang      string            検索対象の言語', ' + optional  enum ["ja","en"]']);
  assert.ok(body(rows(70, search({ limit, lang }), search({ limit }))).slice(1).every((line) => line.startsWith(' − ')));
  assert.deepEqual(body(rows(70, search({ limit }), search({ limit: { ...limit, type: 'number' } }))).slice(1), [
    '   limit',
    '   optional',
    ' −           integer',
    ' +           number',
  ]);
  // A root constraint alone is a change too.
  assert.deepEqual(body(rows(70, search({ limit }, { additionalProperties: true }), search({ limit }, { additionalProperties: false }))).slice(1), [
    ' − additionalProperties true',
    ' + additionalProperties false',
  ]);

  // OPTIONS: the constrained sampling, whole and changed.
  assert.ok(rows(70, { ...search({ limit }), constrainedSampling: { strict: true } }, undefined).includes('   constrainedSampling {"strict":true}'));
  assert.deepEqual(body(rows(70, search({ limit }), { ...search({ limit }), constrainedSampling: false })), [' OPTIONS', ' + constrainedSampling false']);

  // A schema the table cannot show: whole as JSON, and its change from the text diff.
  const nested = (maxItems) => ({ description: 'Ask.', parameters: schema({ questions: { type: 'array', maxItems, items: { type: 'object' } } }) });
  assert.ok(rows(70, nested(3), undefined).includes('         "maxItems": 3,'));
  const changed = rows(70, nested(3), nested(5)).join('\n');
  assert.match(changed, /PARAMETERS/);
  assert.match(changed, /"maxItems": 3/);
  assert.match(changed, /"maxItems": 5/);
  assert.match(rows(70, search({ limit }), nested(3)).join('\n'), /"questions"/, 'one side the table cannot show compares both as JSON');
  // A changed description comes from the text diff.
  assert.match(rows(70, share([], 30), share([], 30, '有効期限つきの共有リンクを発行する。')).join('\n'), /DESCRIPTION[^]*有効期限つき/);
  // Values JSON cannot hold do not throw.
  const cycle = {};
  cycle.self = cycle;
  for (const parameters of [undefined, null, 'text', 12n, cycle, { type: 'object', properties: {} }]) rows(40, { description: 'x', parameters }, undefined);

  // Text from an extension never reaches the terminal as a command, nor reorders itself.
  const hostile = '\x1b]52;c;ZXZpbA==\x07evil\x9b31m\u202eredro\ttab\r\nnext';
  const raw = toolDefinitionLines(theme, 60, undefined, {
    description: hostile,
    parameters: schema({ [hostile]: { type: 'string', description: hostile, enum: [hostile] } }),
    constrainedSampling: hostile,
  }).join('\n').replace(/\x1b\[[0-9;]*m/g, '');
  assert.doesNotMatch(raw, /[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/);
  assert.match(raw, /evil31mredro {4}tab/);
}
