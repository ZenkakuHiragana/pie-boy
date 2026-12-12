// An image link inside a code block stays a link: a fence closes as CommonMark closes it.
// An image with more pixels than its cells show is sent shrunk to them, once a worker has
// shrunk it; a smaller one is sent as it is.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { load, theme, tui } from './support.mjs';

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
  await shrinking();
  console.log('image link assertions passed');
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/** The data an image line sends, decoded: Kitty's chunks joined, or iTerm2's file. */
function sent(lines) {
  const text = lines.join('\n');
  const kitty = [...text.matchAll(/\x1b_G[^;]*;([^\x1b]*)\x1b\\/g)].map(match => match[1]).join('');
  const iterm = /\x1b\]1337;File=[^:]*:([^\x07]*)\x07/.exec(text)?.[1];
  const base64 = kitty || iterm;
  return base64 ? Buffer.from(base64, 'base64') : undefined;
}

async function shrinking() {
  const { setupImages } = await load('features/image.ts');
  const { Image } = await import('imagescript');
  await mkdir(join(tmpdir(), 'pi'), { recursive: true });
  const dir = await mkdtemp(join(tmpdir(), 'pi', 'pie-boy-image-'));
  const capabilities = tui.getCapabilities();
  const cell = tui.getCellDimensions();
  try {
    const big = await new Image(2000, 1000).fill(0x336699ff).encode();
    const small = await new Image(40, 20).fill(0x996633ff).encode();
    await writeFile(join(dir, 'big.png'), big);
    await writeFile(join(dir, 'small.png'), small);
    await writeFile(join(dir, 'big.jpg'), await new Image(2000, 1000).fill(0x336699ff).encodeJPEG());

    let transform;
    let invalidations = 0;
    const pi = { registerMarkdownTransformer: (fn) => { transform = fn; } };
    const env = { state: {}, context: () => ({ cwd: dir, ui: { theme } }), requestRender() {}, invalidate: () => { invalidations++; }, changed() {}, shows: () => true, onShownChange() {} };
    setupImages(pi, env);
    const draw = (name, width) => transform(`![a](${name})`, { availableWidth: width }).split('\n');
    const until = async (count) => {
      for (let i = 0; i < 1000 && invalidations < count; i++) await wait(10);
      assert.equal(invalidations, count, 'the shrunk image is drawn again');
    };
    const size = async (data) => { const image = await Image.decode(data); return [image.width, image.height]; };

    tui.setCapabilities({ ...capabilities, images: 'kitty' });
    tui.setCellDimensions({ widthPx: 10, heightPx: 20 });

    // Small enough: the file itself, at once.
    assert.deepEqual(sent(draw('small.png', 40)), Buffer.from(small));
    assert.equal(invalidations, 0);

    // 38 columns (two fewer than the width) of 10 pixels: 380 x 190. Until the worker is
    // done, its rows hold the text pi-tui shows for an image it cannot draw.
    const waiting = draw('big.png', 40);
    assert.equal(sent(waiting), undefined);
    assert.match(waiting[0], /\[Image: /);
    await until(1);
    const shrunk = draw('big.png', 40);
    assert.deepEqual(await size(sent(shrunk)), [380, 190]);
    // The same rows as the placeholder: the transcript does not move when it is done.
    assert.equal(shrunk.length, waiting.length);
    assert.deepEqual(draw('big.png', 40), shrunk, 'kept for the same width');
    assert.equal(invalidations, 1);

    // Another width shrinks it again; a shrinking for a width left is not shown.
    draw('big.png', 30);
    draw('big.png', 60);
    await until(2);
    await wait(200);
    assert.equal(invalidations, 2, 'the width left is not drawn');
    assert.deepEqual(await size(sent(draw('big.png', 60))), [580, 290]);

    // A taller cell keeps 24 rows at most: 24 x 10 = 240 pixels high, 480 wide.
    tui.setCellDimensions({ widthPx: 10, heightPx: 10 });
    draw('big.png', 200);
    await until(3);
    assert.deepEqual(await size(sent(draw('big.png', 200))), [480, 240]);

    // Kitty takes PNG only, so a photo is sent as PNG.
    tui.setCellDimensions({ widthPx: 10, heightPx: 20 });
    draw('big.jpg', 40);
    await until(4);
    const png = sent(draw('big.jpg', 40));
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    assert.deepEqual(await size(png), [380, 190]);

    // A file that cannot be decoded is sent as it is.
    const broken = Buffer.concat([big.subarray(0, 33), Buffer.alloc(64)]);
    await writeFile(join(dir, 'broken.png'), broken);
    draw('broken.png', 40);
    await until(5);
    assert.deepEqual(sent(draw('broken.png', 40)), broken);

    // Without images there is nothing to shrink: pi-tui's text, at once.
    tui.setCapabilities({ ...capabilities, images: null });
    await writeFile(join(dir, 'other.png'), big);
    assert.match(draw('other.png', 40)[0], /\[Image: /);
    await wait(100);
    assert.equal(invalidations, 5);
  } finally {
    tui.setCapabilities(capabilities);
    tui.setCellDimensions(cell);
    await rm(dir, { recursive: true, force: true });
  }
}
