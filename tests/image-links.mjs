// An image link inside a code block stays a link: a fence closes as CommonMark closes it.
import assert from 'node:assert/strict';
import { load } from './support.mjs';

export default async function () {
  const { replaceImageLinks } = await load('features/image-links.ts');
  const shown = (text) => [...replaceImageLinks(text, { width: 20, cwd: process.cwd(), renderImage: (path) => [`IMG{${path.split(/[\\/]/).pop()}}`] })
    .matchAll(/IMG{([^}]+)}/g)].map((match) => match[1]);
  const block = (...lines) => [...lines, '![b](out.png)'].join('\n');

  assert.deepEqual(shown('![a](a.png)'), ['a.png']);
  // Closed by the same character, at least as long, without an info string.
  for (const [open, close] of [['```', '```'], ['~~~', '~~~'], ['```', '````'], ['```python', '```'], ['  ```', '```']]) {
    assert.deepEqual(shown(block(open, '![a](in.png)', close)), ['out.png'], `${open} … ${close}`);
  }
  assert.deepEqual(shown(block('````', '```python', '![a](in.png)', '```', '````')), ['out.png'], 'a shorter fence inside');
  assert.deepEqual(shown(block('~~~', '```', '![a](in.png)', '~~~')), ['out.png'], 'the other character inside');
  assert.deepEqual(shown(block('```', '![a](in.png)', '```python', '![c](in.png)', '```')), ['out.png'], 'an info string does not close');
  // Two backticks make no fence; a tilde fence's info string may hold a backtick; marked
  // closes with more ` or ~ after the run.
  assert.deepEqual(shown(['``', '![b](out.png)'].join('\n')), ['out.png']);
  assert.deepEqual(shown(block('~~~a`b', '![a](in.png)', '~~~')), ['out.png']);
  assert.deepEqual(shown(block('```', '![a](in.png)', '```~')), ['out.png']);
  // An unclosed fence runs to the end; a backtick in a backtick fence's info string makes no fence.
  assert.deepEqual(shown(['![b](out.png)', '```', '![a](in.png)'].join('\n')), ['out.png']);
  assert.deepEqual(shown(['```a`b', '![b](out.png)'].join('\n')), ['out.png']);
  console.log('image link assertions passed');
}
