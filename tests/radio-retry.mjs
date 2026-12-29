// RADIO's Opus packets become 16-bit interleaved stereo PCM, clamped, and a packet that
// cannot be decoded is an error. A source that keeps failing is tried again after a wait
// that doubles with each error in a row, and starts from the shortest again once stopped
// or once a track is heard.
import { PassThrough } from 'node:stream';
import assert from 'node:assert/strict';
import { load } from './support.mjs';

export default async function () {
  const { decodePacket } = await load('features/radio-track.ts');
  const { createPlayer, RETRY_MS } = await load('features/radio-player.ts');
  const { idleData } = await load('features/radio-data.ts');
  const { OpusDecoder } = await import('opus-decoder');

  // A real decoder: Opus's silent packet is 960 frames of silence.
  const decoder = new OpusDecoder({ forceStereo: true });
  await decoder.ready;
  const silence = decodePacket(decoder, new Uint8Array([0xf8, 0xff, 0xfe]));
  assert.equal(silence.length, 960 * 2 * 2);
  assert.ok(silence.every((byte) => byte === 0));
  decoder.free();
  // Samples past full scale are clamped; channels interleave.
  const fake = (channelData, errors = []) => ({ decodeFrame: () => ({ channelData, samplesDecoded: channelData[0].length, errors }) });
  const pcm = decodePacket(fake([new Float32Array([2, 0.5]), new Float32Array([-2, -0.5])]), new Uint8Array());
  assert.deepEqual([0, 2, 4, 6].map((offset) => pcm.readInt16LE(offset)), [32767, -32767, 16384, -16383]);
  assert.throws(() => decodePacket(fake([new Float32Array(0)], [{ message: 'corrupted stream' }]), new Uint8Array()), /Opus: corrupted stream/);

  // Halting cancels the download and ends the current track. Both refer to one decoder.
  {
    let releases = 0;
    const loaded = {
      OpusDecoder: class { free() { releases++; } },
      WebmDemuxer: PassThrough,
    };
    const client = { download: () => new PassThrough() };
    const core = { data: idleData(), changed() {}, ytdl: async () => ({ client, loaded }) };
    const player = createPlayer(core, { ensureOpen() {}, clearQueue() {}, close() {} });
    player.playSong({ id: 'one', title: 'One', author: 'A' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(releases, 0);
    player.halt();
    assert.equal(releases, 1, 'release the active decoder exactly once');
  }

  // Retries, with the timers caught rather than waited for.
  const timers = [];
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  globalThis.setTimeout = (fn, ms) => {
    const timer = { fn, ms, unref() {} };
    timers.push(timer);
    return timer;
  };
  globalThis.clearTimeout = (timer) => {
    const at = timers.indexOf(timer);
    if (at >= 0) timers.splice(at, 1);
  };
  try {
    const data = idleData();
    data.stations = [{ name: 'Offline', query: 'anything' }];
    const core = { data, changed() {}, ytdl: () => Promise.reject(new Error('offline')) };
    const output = { close() {}, clearQueue() {} };
    const player = createPlayer(core, output);
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    const waits = [];
    player.playStation(0);
    for (let i = 0; i < 4; i++) {
      await settle();
      assert.equal(data.status, 'error');
      const timer = timers.at(-1);
      waits.push(timer.ms);
      assert.ok(Math.abs(data.retryAt - Date.now() - timer.ms) < 1000, 'retryAt is when the timer fires');
      timers.length = 0;
      timer.fn();
    }
    assert.deepEqual(waits, [RETRY_MS, 2 * RETRY_MS, 4 * RETRY_MS, 8 * RETRY_MS]);
    // Stopped and started again: the shortest wait.
    await settle();
    player.halt();
    timers.length = 0;
    player.playStation(0);
    await settle();
    assert.equal(timers.at(-1).ms, RETRY_MS);
    player.halt();

    // A track heard: the wait starts from the shortest again. Three tracks fail, the fourth
    // is heard and then fails.
    let plays = 0;
    const songs = Array.from({ length: 10 }, (_, index) => ({ id: 'v' + index, title: 'Song ' + index, author: { name: 'A' }, lengthSeconds: 60 }));
    const playing = idleData();
    playing.stations = [{ name: 'Music', query: 'anything' }];
    const client = { search: async () => [songs[0]], getRelated: async () => songs.slice(1) };
    const heardPlayer = createPlayer(
      { data: playing, changed() {}, ytdl: async () => ({ client, loaded: { SearchType: { Song: 'song' } } }) },
      output,
      async (_track, _signal, host) => {
        plays++;
        if (plays === 4) host.heard();
        throw new Error('cut off');
      },
    );
    timers.length = 0;
    heardPlayer.playStation(0);
    const heardWaits = [];
    for (let i = 0; i < 4; i++) {
      for (let tries = 0; tries < 20 && !timers.length; tries++) await settle();
      const timer = timers.pop();
      heardWaits.push(timer.ms);
      timer.fn();
    }
    assert.deepEqual(heardWaits, [RETRY_MS, 2 * RETRY_MS, 4 * RETRY_MS, RETRY_MS]);
    heardPlayer.halt();
  } finally {
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
  }
  console.log('radio retry assertions passed');
}
