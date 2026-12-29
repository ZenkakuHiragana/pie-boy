import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { load } from './support.mjs';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * A logo setup on a fake Pi, reading Pi's agent directory `agentDir`. The timer that
 * looks at the folder is the test's: `tick` runs it, as a second passing would.
 */
async function logoOn(agentDir, setupLogo, logoData) {
  const handlers = new Map();
  const pi = { on: (name, handler) => handlers.set(name, handler) };
  const state = {};
  const listeners = [];
  let shown = true;
  const env = { state, changed: data => { data.version++; }, context: () => undefined, requestRender() {}, shows: (id) => shown && id === 'vitals', onShownChange: (listener) => listeners.push(listener) };
  const timers = [];
  /** Run `handler` with the test's setInterval and clearInterval. */
  const withTimers = (handler) => {
    const real = { setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval };
    globalThis.setInterval = (fn, ms) => { const timer = { fn, ms, cleared: false, unref() {} }; timers.push(timer); return timer; };
    globalThis.clearInterval = (timer) => { if (timers.includes(timer)) timer.cleared = true; else real.clearInterval(timer); };
    try { handler(); } finally { Object.assign(globalThis, real); }
  };
  const saved = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  try { setupLogo(pi, env); } finally {
    if (saved === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = saved;
  }
  return {
    start: () => withTimers(() => handlers.get('session_start')({}, { mode: 'tui', hasUI: true })),
    stop: () => withTimers(() => handlers.get('session_shutdown')({}, {})),
    timers,
    tick: () => { for (const timer of timers) if (!timer.cleared) timer.fn(); },
    /** STATUS opened or closed, as the shell tells on a page change. */
    show: (on) => { shown = on; for (const listener of listeners) listener(); },
    state,
    data: () => logoData(state),
    /** The first pixel of logo.*, as [r, g, b, a]; none without it. */
    pixel: () => { const bitmap = logoData(state).image?.[0].image.bitmap; return bitmap && Array.from(bitmap.slice(0, 4)); },
  };
}

/** Wait until `ready` holds (a read is done), up to three seconds. */
async function until(ready, what) {
  for (let i = 0; i < 300 && !ready(); i++) await wait(10);
  assert.ok(ready(), what);
}

export default async function logoAssets() {
  const { assetsFolder, setupLogo, logoData } = await load('features/logo.ts');
  const { Image } = await import('imagescript');
  const png = (color) => new Image(2, 2).fill(color).encodePNG();
  await mkdir(join(process.env.PI_SCRATCHPAD ?? tmpdir(), 'pi'), { recursive: true });
  const dir = await mkdtemp(join(process.env.PI_SCRATCHPAD ?? tmpdir(), 'pi', 'pie-boy-logo-'));
  try {
    const agent = join(dir, 'agent');
    const assets = assetsFolder(agent);
    assert.equal(assets, join(agent, 'pie-boy', 'assets'));
    const logo = await logoOn(agent, setupLogo, logoData);
    /** Do `action` and wait until the logo files are read. */
    const read = async (action, what) => {
      const version = logo.data().version;
      await action();
      await until(() => logo.data().version > version, what);
    };
    /**
     * Do `action` and see nothing read (a read takes well under this wait). Some time
     * passes first, as between two seconds' looks.
     */
    const unread = async (action, what) => {
      await wait(50);
      const version = logo.data().version;
      await action();
      await wait(600);
      assert.equal(logo.data().version, version, what);
    };

    // No folder: no logo (Pi's is shown) and no error. The session's start reads once,
    // and looks at the folder every second from then on.
    await read(() => logo.start(), 'read at session_start');
    assert.equal(logo.data().image, undefined);
    assert.equal(logo.data().error, undefined);
    assert.equal(logo.data().scenes.size, 0);
    assert.deepEqual(logo.timers.map((timer) => timer.ms), [1000]);

    // While STATUS is shown, each second looks at the folder: a folder made after the
    // session started is no logo either, and logo.png put in it is read.
    mkdirSync(assets, { recursive: true });
    await unread(() => logo.tick(), 'a folder without logo.* is no change');
    writeFileSync(join(assets, 'logo.png'), await png(0xff0000ff));
    await read(() => logo.tick(), 'logo.png is read');
    assert.equal(logo.data().error, undefined);
    assert.deepEqual(logo.pixel(), [255, 0, 0, 255]);
    await unread(() => logo.tick(), 'nothing changed: not read again');

    // logo.png replaced is read again, and a scene's image added too.
    writeFileSync(join(assets, 'logo.png'), await png(0x00ff00ff));
    await read(() => logo.tick(), 'the replaced logo.png is read');
    assert.deepEqual(logo.pixel(), [0, 255, 0, 255]);
    writeFileSync(join(assets, 'logo-tool.png'), await png(0x00ff00ff));
    await read(() => logo.tick(), 'logo-tool.png is read');
    assert.ok(logo.data().scenes.get('tool')?.length);

    // While STATUS is not shown, the folder is not looked at; opening STATUS looks at
    // once, without waiting for the next second.
    logo.show(false);
    writeFileSync(join(assets, 'logo.png'), await png(0x0000ffff));
    await unread(() => logo.tick(), 'not read while STATUS is not shown');
    assert.deepEqual(logo.pixel(), [0, 255, 0, 255]);
    await read(() => logo.show(true), 'read when STATUS is opened');
    assert.deepEqual(logo.pixel(), [0, 0, 255, 255]);

    // The folder removed: no logo, no error.
    rmSync(assets, { recursive: true, force: true });
    await read(() => logo.tick(), 'the removed folder is seen');
    assert.equal(logo.data().image, undefined);
    assert.equal(logo.data().scenes.size, 0);
    assert.equal(logo.data().error, undefined);

    // The folder made again later is read, without a new session.
    mkdirSync(assets, { recursive: true });
    writeFileSync(join(assets, 'logo.png'), await png(0xff0000ff));
    await read(() => logo.tick(), 'the logo of a folder made again is read');
    assert.deepEqual(logo.pixel(), [255, 0, 0, 255]);

    // The folder removed and made again at once: its logo is read, and so is a later
    // replacement.
    rmSync(assets, { recursive: true, force: true });
    mkdirSync(assets, { recursive: true });
    writeFileSync(join(assets, 'logo.png'), await png(0x00ff00ff));
    await read(() => logo.tick(), 'the logo of a folder made again at once is read');
    assert.deepEqual(logo.pixel(), [0, 255, 0, 255]);
    writeFileSync(join(assets, 'logo.png'), await png(0xff0000ff));
    await read(() => logo.tick(), 'its replacement is read');
    assert.deepEqual(logo.pixel(), [255, 0, 0, 255]);

    // A folder that cannot be read (here a file in its place) is an error, read once
    // and not again each second; the folder put back is read.
    rmSync(assets, { recursive: true, force: true });
    writeFileSync(assets, 'not a folder');
    await read(() => logo.tick(), 'the unreadable folder is read');
    assert.match(logo.data().error ?? '', /^logo: cannot read image/);
    await unread(() => logo.tick(), 'the same reason: not read again');
    rmSync(assets);
    mkdirSync(assets, { recursive: true });
    writeFileSync(join(assets, 'logo.png'), await png(0x00ff00ff));
    await read(() => logo.tick(), 'the folder put back is read');
    assert.equal(logo.data().error, undefined);
    assert.deepEqual(logo.pixel(), [0, 255, 0, 255]);

    // A logo file that cannot be looked at (a folder that can be listed but not
    // searched; not on Windows, and not for root, who can search it) is a read error,
    // read once and not again each second.
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      chmodSync(assets, 0o600);
      try {
        await read(() => logo.tick(), 'the logo file that cannot be looked at is read');
        assert.match(logo.data().error ?? '', /^logo: cannot read image/);
        await unread(() => logo.tick(), 'not read again each second');
      } finally {
        chmodSync(assets, 0o700);
      }
      await read(() => logo.tick(), 'read again once it can be looked at');
      assert.equal(logo.data().error, undefined);
      // A logo file that cannot be read is read again once it can be, with nothing in it
      // changed.
      chmodSync(join(assets, 'logo.png'), 0o000);
      await read(() => logo.tick(), 'the logo file that cannot be read is read');
      assert.match(logo.data().error ?? '', /^logo: cannot read image/);
      chmodSync(join(assets, 'logo.png'), 0o644);
      await read(() => logo.tick(), 'read again once it can be read');
      assert.equal(logo.data().error, undefined);
    }

    // The session's end stops looking, even while STATUS is shown; the next session
    // reads the folder again, changed or not.
    logo.stop();
    assert.ok(logo.timers.every((timer) => timer.cleared), 'the timer is stopped');
    assert.equal(logo.data().image, undefined);
    await read(() => logo.start(), 'read at the next session_start');
    assert.deepEqual(logo.pixel(), [0, 255, 0, 255]);
    // A second session_start in the same session does nothing: one timer, which the
    // session's end stops.
    await unread(() => logo.start(), 'a second session_start does not read');
    assert.equal(logo.timers.filter((timer) => !timer.cleared).length, 1);
    logo.stop();
    writeFileSync(join(assets, 'logo.png'), await png(0x0000ffff));
    await unread(() => { logo.tick(); logo.show(true); }, 'not looked at after the session ended');
    // A session that starts with STATUS not shown reads once, then only when STATUS
    // is opened.
    logo.show(false);
    await read(() => logo.start(), 'read at session_start without STATUS');
    assert.deepEqual(logo.pixel(), [0, 0, 255, 255]);
    writeFileSync(join(assets, 'logo.png'), await png(0x00ff00ff));
    await unread(() => logo.tick(), 'not read while STATUS is not shown');
    await read(() => logo.show(true), 'read when STATUS is opened');
    assert.deepEqual(logo.pixel(), [0, 255, 0, 255]);

    // An animation is read (in a worker), its same frames as one picture; with Kitty
    // images, the scene's pictures are made, and then shown.
    const { Animation, Frame } = await import('imagescript');
    const frame = (color) => new Frame(new Image(2, 2).fill(color), { duration: 100 });
    writeFileSync(join(assets, 'logo-tool.gif'), await new Animation([frame(0xff0000ff), frame(0x0000ffff), frame(0xff0000ff)]).encodeGIF());
    await read(() => logo.tick(), 'logo-tool.gif is read');
    const tool = logo.data().scenes.get('tool');
    assert.deepEqual(tool?.map((each) => each.key), [tool?.[0]?.key, tool?.[1]?.key, tool?.[0]?.key]);
    assert.notEqual(tool[0].key, tool[1].key);
    assert.deepEqual(tool.map(frame => frame.duration), [100, 100, 100], 'GIF frame durations in milliseconds');
    // A file that cannot be read is that scene's error only.
    writeFileSync(join(assets, 'logo-standby.png'), 'not an image');
    await read(() => logo.tick(), 'the broken file is read');
    assert.match(logo.data().errors.get('standby'), /^logo-standby: cannot read image/);
    assert.equal(logo.data().scenes.get('tool')?.length, 3);
    assert.deepEqual(logo.pixel(), [0, 255, 0, 255]);
    assert.equal(logo.data().error, undefined);
    rmSync(join(assets, 'logo-standby.png'));
    await read(() => logo.tick(), 'the broken file is gone');
    assert.equal(logo.data().errors.has('standby'), false);
    const { tui } = await import('./support.mjs');
    const capabilities = tui.getCapabilities();
    tui.setCapabilities({ ...capabilities, images: 'kitty' });
    try {
      const { logoPicture } = await load('features/logo.ts');
      assert.equal(logoPicture(logo.state, 40, [255, 255, 255], 'tool', 0), undefined, 'not until its pictures are made');
      let picture;
      for (let i = 0; i < 100 && !picture; i++) { await wait(10); picture = logoPicture(logo.state, 40, [255, 255, 255], 'tool', 0); }
      assert.ok(picture?.lines[0].includes('\x1b_G'), 'a Kitty image');
    } finally {
      tui.setCapabilities(capabilities);
    }
    logo.stop();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  console.log('logo assets folder assertions passed');
}
