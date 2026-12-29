// An image link inside a code block stays a link: a fence closes as CommonMark closes it.
// An image with more pixels than its cells show is sent shrunk to them, once a worker has
// shrunk it; a smaller one is sent as it is. Pi's markdown keeps an image's rows, and its
// sequence on the row pi-tui put it. Counting the rows to keep for an image adds no Kitty
// image to those pi-tui keeps.
import assert from 'node:assert/strict';
import { utimesSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { load, loadPi, theme, themes, tui } from './support.mjs';

export default async function () {
  const { replaceImageLinks } = await load('features/image-links.ts');
  const shown = (text) => [...replaceImageLinks(text, { width: 20, cwd: process.cwd(), renderImage: (path) => [`IMG{${path.split(/[\\/]/).pop()}}`] })
    .matchAll(/IMG{([^}]+)}/g)].map((match) => match[1]);
  const block = (...lines) => [...lines, '![b](out.png)'].join('\n');

  assert.deepEqual(shown('![a](a.png)'), ['a.png']);
  // Never even ask the renderer to stat a network share.
  if (process.platform === 'win32') {
    for (const target of ['//server/share/a.png', String.raw`\\server\share\a.png`, '%5C%5Cserver%5Cshare%5Ca.png', 'file://server/share/a.png']) {
      assert.deepEqual(shown(`![share](${target})`), [], target);
    }
    assert.deepEqual(shown('![local](C:/work/a.png)'), ['a.png']);
    assert.deepEqual(shown('![local](file:///C:/work/a.png)'), ['a.png']);
    assert.deepEqual(shown('![local](a%20b.png)'), ['a b.png']);
    const text = '![relative](a.png)';
    assert.equal(replaceImageLinks(text, { cwd: '//server/share/work', width: 20, renderImage: () => assert.fail('relative link on a share') }), text);
  }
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

  // Drawn by Pi's markdown, an image keeps its rows, its sequence on the row pi-tui put it:
  // the first for Kitty, the last for iTerm2.
  const markdownTheme = themes.getMarkdownTheme();
  for (const rendered of [['SEQ', '', '', ''], ['', '', '', 'SEQ'], ['', 'SEQ']]) {
    const text = replaceImageLinks('![a](a.png)', { width: 20, cwd: process.cwd(), renderImage: () => rendered });
    const rows = new tui.Markdown(text, 0, 0, markdownTheme).render(40);
    const expected = Math.max(3, rendered.length);
    assert.equal(rows.length, expected, JSON.stringify(rendered));
    const at = rows.findIndex((row) => row.includes('SEQ'));
    assert.equal(at, rendered.indexOf('SEQ') === 1 ? 2 : rendered.indexOf('SEQ'), JSON.stringify(rendered));
  }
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
  await mkdir(join(process.env.PI_SCRATCHPAD ?? tmpdir(), 'pi'), { recursive: true });
  const dir = await mkdtemp(join(process.env.PI_SCRATCHPAD ?? tmpdir(), 'pi', 'pie-boy-image-'));
  const capabilities = tui.getCapabilities();
  const cell = tui.getCellDimensions();
  try {
    const big = await new Image(2000, 1000).fill(0x336699ff).encodePNG();
    const small = await new Image(40, 20).fill(0x996633ff).encodePNG();
    await writeFile(join(dir, 'big.png'), big);
    await writeFile(join(dir, 'small.png'), small);
    await writeFile(join(dir, 'big.jpg'), await new Image(2000, 1000).fill(0x336699ff).encodeJPEG());

    let transform;
    let invalidations = 0;
    const events = new Map();
    const pi = { registerMarkdownTransformer: (fn) => { transform = fn; }, on: (name, fn) => events.set(name, fn) };
    const env = { state: {}, context: () => ({ cwd: dir, ui: { theme } }), requestRender() {}, invalidate: () => { invalidations++; }, changed() {}, shows: () => true, onShownChange() {} };
    setupImages(pi, env);
    const draw = (name, width) => transform(`![a](${name})`, { availableWidth: width }).split('\n');
    const until = async (count) => {
      for (let i = 0; i < 1000 && invalidations < count; i++) await wait(10);
      assert.equal(invalidations, count, 'the shrunk image is drawn again');
    };
    const size = async (data) => { const image = await Image.decode(data); return [image.width, image.height]; };
    // The rows of the tallest Kitty image pi-tui keeps: what an image drawn registers.
    const { getMaxKittyImageRows: registered } = await loadPi('pi-tui/dist/terminal-image.js');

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
    // Its rows are counted, taller than any image drawn yet, and no image is registered.
    const tallest = registered();
    const counting = draw('big.png', 60);
    assert.ok(tallest < counting.length, 'taller than any image drawn yet');
    assert.equal(registered(), tallest, 'counting its rows registers no image');
    await until(2);
    await wait(200);
    assert.equal(invalidations, 2, 'the width left is not drawn');
    const wider = draw('big.png', 60);
    assert.deepEqual(await size(sent(wider)), [580, 290]);
    assert.equal(registered(), wider.length, 'drawing it registers it');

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


    // Many replies with an image each, every reply drawn again when one is done: each is
    // shrunk once, one at a time, and in the end all are shown.
    const many = 20;
    for (let i = 0; i < many; i++) await writeFile(join(dir, 'm' + i + '.png'), await new Image(400, 200).fill(0x10203000 + i).encodePNG());
    const before = invalidations;
    const all = () => Array.from({ length: many }, (_, i) => draw('m' + i + '.png', 20));
    all();
    // Wait for each worker, not a machine-dependent deadline for the whole queue.
    for (let completed = 1; completed <= many; completed++) {
      await until(before + completed);
      all();
    }
    await wait(200);
    for (const [i, lines] of all().entries()) {
      const data = sent(lines);
      assert.ok(data, `m${i}.png is shown`);
      assert.deepEqual(await size(data), [180, 90], `m${i}.png is shrunk to 18 cells, not sent unchanged`);
    }
    assert.equal(invalidations, before + many, 'each image shrunk once');

    // A new session: what was kept goes, and an image is shrunk again for it.
    events.get('session_start')();
    assert.match(draw('m0.png', 20)[0], /\[Image: /);
    await until(before + many + 1);

    // Resize before the first worker can finish. Only the running job and the final
    // size of big.png need workers: at 50 columns m1.png fits without shrinking.
    let workers = 0;
    const started = () => { workers++; };
    process.on('worker', started);
    try {
      const previous = invalidations;
      draw('big.png', 30);
      draw('m1.png', 20);
      draw('m1.png', 50);
      draw('big.png', 40);
      draw('big.png', 50);
      draw('big.png', 60);
      await until(previous + 1);
      assert.deepEqual(await size(sent(draw('big.png', 60))), [580, 290]);
      assert.deepEqual(await size(sent(draw('m1.png', 50))), [400, 200]);
      assert.equal(workers, 2, 'superseded widths must not start workers');
    } finally {
      process.off('worker', started);
    }

    // A file rewritten at the same path: only its new revision is shrunk and kept. Its old
    // revision, still waiting behind big.png, starts no worker, and once the old file is
    // back it is shrunk again rather than shown from what was kept for it.
    {
      const file = join(dir, 'rev.png');
      const wide = await new Image(2000, 1000).fill(0x123456ff).encodePNG();
      const square = await new Image(1000, 1000).fill(0x654321ff).encodePNG();
      // Stay in one turn until both revisions have been queued behind big.png.
      const revise = (data, seconds) => { writeFileSync(file, data); utimesSync(file, seconds, seconds); };
      workers = 0;
      process.on('worker', started);
      try {
        const previous = invalidations;
        draw('big.png', 70);
        revise(wide, 1_000_000);
        assert.match(draw('rev.png', 40)[0], /\[Image: /);
        revise(square, 2_000_000);
        assert.match(draw('rev.png', 40)[0], /\[Image: /);
        await until(previous + 2);
        assert.equal(invalidations, previous + 2, 'the old revision is not drawn');
        assert.equal(workers, 2, 'the old revision starts no worker');
        assert.deepEqual(await size(sent(draw('rev.png', 40))), [380, 380], 'the new revision');
        revise(wide, 1_000_000);
        assert.match(draw('rev.png', 40)[0], /\[Image: /, 'the old revision was not kept');
        await until(previous + 3);
        assert.deepEqual(await size(sent(draw('rev.png', 40))), [380, 190], 'the old revision again');
      } finally {
        process.off('worker', started);
      }
    }

    // POSIX names can contain a bell. Neither the waiting row nor Pi's
    // fallback may emit it, and the worker must still open the original file.
    if (process.platform !== 'win32') {
      const name = 'beep\x07.png';
      await writeFile(join(dir, name), big);
      const before = invalidations;
      const pending = draw('beep%07.png', 200);
      assert.match(pending[0], /\[Image: /);
      assert.doesNotMatch(pending[0], /beep\x07/);
      await until(before + 1);
      assert.deepEqual(await size(sent(draw('beep%07.png', 200))), [960, 480]);
      tui.setCapabilities({ ...capabilities, images: null });
      const fallback = draw('beep%07.png', 200)[0];
      assert.match(fallback, /\[Image: /);
      assert.doesNotMatch(fallback, /beep\x07/);
      tui.setCapabilities({ ...capabilities, images: 'kitty' });
    }

    // An image whose pixels would take too much memory to decode is sent as it is, at once,
    // for the terminal to scale: a PNG header of 10 000 x 10 000 pixels in a few bytes.
    const header = Buffer.alloc(33);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
    header.writeUInt32BE(13, 8);
    header.write('IHDR', 12);
    header.writeUInt32BE(10_000, 16);
    header.writeUInt32BE(10_000, 20);
    header.writeUInt8(8, 24);
    header.writeUInt8(6, 25);
    await writeFile(join(dir, 'vast.png'), header);
    const counted = invalidations;
    assert.deepEqual(sent(draw('vast.png', 40)), header);
    await wait(100);
    assert.equal(invalidations, counted, 'not shrunk');

    // A terminal other than Kitty gets a photo as a JPEG.
    tui.setCapabilities({ ...capabilities, images: 'iterm2' });
    draw('big.jpg', 40);
    await until(counted + 1);
    const jpeg = sent(draw('big.jpg', 40));
    assert.deepEqual([...jpeg.subarray(0, 2)], [0xff, 0xd8], 'a JPEG');
    assert.deepEqual(await size(jpeg), [380, 190], 'the worker shrinks the JPEG too');
    tui.setCapabilities({ ...capabilities, images: 'kitty' });

    // Without images there is nothing to shrink: pi-tui's text, at once.
    tui.setCapabilities({ ...capabilities, images: null });
    await writeFile(join(dir, 'other.png'), big);
    assert.match(draw('other.png', 40)[0], /\[Image: /);
    const last = invalidations;
    await wait(100);
    assert.equal(invalidations, last);
  } finally {
    tui.setCapabilities(capabilities);
    tui.setCellDimensions(cell);
    await rm(dir, { recursive: true, force: true });
  }
}
