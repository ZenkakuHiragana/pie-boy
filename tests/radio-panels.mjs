// RADIO's panels on a radio that plays nothing: removing a station takes two presses on
// the same station, the selection stays with a station while radio.json changes, `a`
// adds a playlist found on SEARCH, the keys change the volume, and NOW PLAYING, SEARCH
// and OUTPUT draw what the radio reports. No sound, device or network is used.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { load, plain, renderLayoutFrame, theme } from './support.mjs';

export default async function () {
  const radio = await load('features/radio.ts');
  const { setupRadio, radioData, heardLevels, SYSTEM_DEFAULT, SONG_PAGE, PLAYLIST_PAGE } = radio;
  await load('panels/radio.ts');
  const { PANELS } = await load('panels/registry.ts');
  const agent = mkdtempSync(join(process.env.PI_SCRATCHPAD, 'radio-panels-'));
  const file = join(agent, 'pie-boy', 'radio.json');
  mkdirSync(join(agent, 'pie-boy'));
  const writeStations = (stations) => writeFileSync(file, JSON.stringify(stations, null, 2) + '\n');
  const saved = (() => JSON.parse(readFileSync(file, 'utf8')).map((station) => station.name));
  writeStations([{ name: 'ONE', playlist: 'P1' }, { name: 'TWO', playlist: 'P2' }, { name: 'THREE', query: 'three' }]);
  const previousAgent = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agent;

  // The level history: what is heard by now, a whole number of steps, silence past what is kept.
  const levels = Array.from({ length: 10 }, (_, index) => (index + 1) / 10);
  assert.deepEqual(heardLevels({ levels, levelsFrom: 0 }, 1000, 4), { levels: [], nextAt: undefined }, 'nothing before the track is heard');
  // 100 ms at 48 kHz is 4800 frames: one step of four 960-frame levels, the next step at 160 ms.
  assert.deepEqual(heardLevels({ levels, levelsFrom: 0, heard: { frames: 0, at: 0 } }, 100, 4), { levels: [0.1, 0.2, 0.3, 0.4], nextAt: 160 });
  assert.deepEqual(heardLevels({ levels: levels.slice(0, 2), levelsFrom: 0, heard: { frames: 0, at: 0 } }, 100, 4).levels, [0.1, 0.2, 0, 0], 'silence where the queue ran dry');

  const handlers = new Map();
  const state = {};
  // YouTube, as far as SEARCH asks it: as many songs as asked for, one playlist.
  const failures = new Set();
  const client = {
    async search(query, { type, limit }) {
      if (failures.has(type)) throw new Error(type + ' unavailable');
      if (type === 'playlist') return [{ id: 'PL', title: 'Jazz List', author: { name: 'Someone' }, videoCount: 12 }];
      return Array.from({ length: limit }, (_, index) => ({ id: `s${index}`, title: `Song ${index}`, author: { name: 'Artist' }, lengthSeconds: 61 }));
    },
  };
  // SEARCH makes a client of its own; it searches as the one the player uses.
  const youtube = async () => ({ client, loaded: { Ytdl: class { search(...args) { return client.search(...args); } }, SearchType: { Song: 'song', Playlist: 'playlist' } } });
  setupRadio({ on: (name, fn) => handlers.set(name, fn) }, {
    state, context: () => undefined, shows: () => false, onShownChange: () => {}, changed: (data) => { data.version++; },
  }, youtube);
  // A reload: a radio of its own, not one another test left.
  handlers.get('session_start')({ reason: 'reload' }, { mode: 'tui', hasUI: true });
  const data = radioData(state);
  const env = { state, theme: () => theme, focused: () => true, now: () => 0, every: () => 0, redrawAt: () => {}, focusPanel: () => {}, cwd: () => '' };
  const make = (id) => PANELS.get(id)(env);
  const frame = (panel, width = 60, height = 20) => {
    renderLayoutFrame(panel.component, width, height, () => {});
    return renderLayoutFrame(panel.component, width, height, () => {}).lines.map(plain).join('\n');
  };
  /** Wait until radio.json is read again. */
  const reread = async (test) => {
    for (let tries = 0; tries < 100 && !test(); tries++) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(test(), 'radio.json was read again');
  };
  try {
    // STATIONS: Delete twice on one station removes it; moving away in between takes the first press back.
    const stations = make('stations');
    assert.match(frame(stations), /ONE[\s\S]*TWO[\s\S]*THREE/);
    stations.list.move(1);
    assert.equal(stations.list.key('d'), true);
    assert.match(frame(stations), /TWO +D AGAIN TO REMOVE/);
    stations.list.move(1);
    frame(stations);
    stations.list.key('d');
    stations.list.move(-1);
    frame(stations);
    stations.list.key('d');
    assert.deepEqual(saved(), ['ONE', 'TWO', 'THREE'], 'the presses were on two stations');
    // Leave TWO and come back before the next frame. The next d starts a new confirmation.
    stations.list.move(1);
    stations.list.move(-1);
    stations.list.key('d');
    assert.deepEqual(saved(), ['ONE', 'TWO', 'THREE'], 'leaving TWO cancels removal even without a redraw');
    assert.match(frame(stations), /TWO +D AGAIN TO REMOVE/);
    stations.list.key('d');
    assert.deepEqual(saved(), ['ONE', 'THREE']);
    assert.deepEqual(data.stations.map((station) => station.name), ['ONE', 'THREE']);

    // The selection stays with its station when radio.json changes: one renamed, one added before it.
    frame(stations);
    stations.list.move(1);
    stations.list.key('d');
    assert.match(frame(stations), /THREE +D AGAIN TO REMOVE/);
    const selected = stations.list.selectedKey;
    assert.equal(data.stations[stations.list.index].name, 'THREE');
    writeStations([{ name: 'NEW', playlist: 'P9' }, { name: 'ONE', playlist: 'P1' }, { name: 'THREE RENAMED', query: 'three' }]);
    await reread(() => data.stations.length === 3);
    frame(stations);
    assert.equal(stations.list.selectedKey, selected);
    assert.equal(data.stations[stations.list.index].name, 'THREE RENAMED');
    assert.doesNotMatch(frame(stations), /D AGAIN TO REMOVE/, 'a rename keeps the cursor, not permission to remove');
    // A file that cannot be used keeps the last good list.
    writeFileSync(file, '[{"name": ');
    await reread(() => data.stationsError !== undefined);
    assert.match(frame(stations).replace(/\s+/g, ' '), /NEW ONE .*THREE RENAMED radio\.json: .* \(showing the last good list\)/);
    writeStations([{ name: 'ONE', playlist: 'P1' }]);
    await reread(() => data.stationsError === undefined);

    // Enter on the station playing stops it.
    data.source = { kind: 'station', station: data.stations[0] };
    data.status = 'playing';
    stations.list.move(-5);
    stations.list.activate();
    assert.equal(data.status, 'idle');
    assert.equal(data.source, undefined);

    // The volume keys, in tenths, between 0 and 1.
    stations.list.key('+');
    assert.equal(data.volume, 1);
    for (let i = 0; i < 3; i++) stations.list.key('-');
    assert.equal(data.volume, 0.7);

    // NOW PLAYING: the track, its time, the volume, the station and the next track.
    const player = make('nowplaying');
    assert.match(frame(player), /ENTER OR CLICK A STATION TO TUNE IN/);
    const track = { id: 't1', title: 'Song', artist: 'Singer', seconds: 200 };
    Object.assign(data, { status: 'tuning', source: { kind: 'station', station: data.stations[0] }, track: undefined });
    assert.match(frame(player), /TUNING…\n +ONE/);
    Object.assign(data, { status: 'playing', track, playedFrames: 48_000 * 65, queue: [{ id: 't2', title: 'After', artist: 'Band', seconds: undefined }] });
    let text = frame(player, 70, 24);
    assert.match(text, /Song\n +Singer/);
    assert.match(text, /1:05 \/ 3:20/);
    assert.match(text, /VOL .* 70 +ONE/);
    assert.match(text, /NEXT {2}After — Band/);
    assert.match(text, /n next · \+\/= volume up · - volume down/);
    // The time left goes down as the wait goes by.
    Object.assign(data, { status: 'error', error: 'boom', retryAt: Date.now() + 9_500 });
    assert.match(frame(player, 70, 24), /NO SIGNAL[\s\S]*Song: boom \(trying again in (9|10) s\)/);
    data.retryAt = Date.now() + 4 * 60_000 + 20_500;
    assert.match(frame(player, 70, 24), /trying again in 4 min (20|21) s/);
    data.retryAt = Date.now() + 2_500;
    assert.match(frame(player, 70, 24), /trying again in (2|3) s/);
    // Without a time to try again, none is told.
    data.retryAt = undefined;
    assert.match(frame(player, 70, 24), /Song: boom/);
    assert.doesNotMatch(frame(player, 70, 24), /trying again/);
    stations.list.activate();
    assert.equal(data.status, 'idle', 'stopped after an error too');

    // SEARCH: playlists, then songs, a row to read more after a kind that found a full page, and `a` adds a playlist as a station.
    const search = make('radiosearch');
    radio.searchSongs(state, 'jazz');
    const until = async (test, what) => {
      for (let i = 0; i < 200 && !test(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
      assert.ok(test(), what);
    };
    await until(() => !data.search.loading, 'the search is done');
    text = frame(search, 60, 30);
    assert.match(text, /› jazz/);
    assert.match(text, /PLAYLISTS\n +Jazz List\n +Someone +12 songs\n +SONGS\n +Song 0\n +Artist +1:01/);
    assert.match(frame(search, 60, 80), /Song 19\n +Artist +1:01\n +▸ more songs/);
    assert.doesNotMatch(frame(search, 60, 80), /more playlists/, 'one playlist of a page of ten: no more');
    // The row reads twice as many songs.
    search.list.toEnd();
    search.list.activate();
    assert.match(frame(search, 60, 80), /reading more songs…/);
    await until(() => data.search.results.length === 2 * SONG_PAGE, 'more songs');
    frame(search, 60, 30);
    search.list.toEnd();
    assert.match(frame(search, 60, 30), /Song 39\s[\s\S]{0,120}▸ more songs/);
    search.list.toStart();
    search.list.move(1);
    assert.equal(search.list.key('a'), true);
    assert.deepEqual(saved(), ['ONE', 'Jazz List']);
    assert.match(frame(search, 60, 30), /Someone +STATION {2}12 song/);
    search.list.move(1);
    assert.equal(search.list.key('a'), false, 'a song is no playlist');

    // Failed playlists and a failed second page of songs: retrying songs fixes only songs.
    failures.add('playlist');
    radio.searchSongs(state, 'swing');
    await until(() => !data.search.loading, 'first page');
    failures.add('song');
    const moreSongs = async () => {
      frame(search, 60, 110);
      search.list.toEnd();
      search.list.activate();
      await until(() => !data.search.loadingMore, 'more songs finished');
      search.list.toStart();
      return frame(search, 60, 110);
    };
    text = await moreSongs();
    assert.match(text, /song unavailable/);
    assert.match(text, /playlist unavailable/);
    failures.delete('song');
    text = await moreSongs();
    assert.match(text, /Song 39\b/);
    assert.doesNotMatch(text, /song unavailable/);
    assert.match(text, /playlist unavailable/);

    // The confirmation stays on the selected line. Display text is not station identity.
    const raw = 'Left\r\nRight\tX\b\u0007';
    const clean = 'Left Right X';
    writeStations([{ name: raw, query: 'rock' }, { name: clean, query: 'rock' }]);
    await reread(() => data.stations[0]?.name === raw);
    stations.list.toStart();
    frame(stations);
    stations.list.key('d');
    assert.match(frame(stations), /Left Right X +D AGAIN TO REMOVE/);
    assert.deepEqual(saved(), [raw, clean]);
    stations.list.key('d');
    assert.deepEqual(saved(), [clean]);

    // OUTPUT: a device's adapter on its second line; the music goes to the device picked.
    const output = make('radiooutput');
    data.outputs = { devices: [SYSTEM_DEFAULT, { name: 'spk', label: 'Speakers (Realtek Audio)' }], loading: false };
    data.version++;
    assert.match(frame(output), /♪ SYSTEM DEFAULT\n▌ +the device the system uses\n +Speakers\n +Realtek Audio/);
    output.list.move(1);
    output.list.activate();
    assert.match(frame(output), / {2}SYSTEM DEFAULT[\s\S]*♪ Speakers/);

    // A picked device that is gone when the output opens: the music goes to the default, and the change is told so ♪ moves there.
    const { createOutput } = await load('features/radio-output.ts');
    let told = 0;
    const devices = [{ id: 1, name: 'spk' }];
    const opened = [];
    const playback = {
      devices,
      openDevice(device) { opened.push(device); return { closed: false, play() {}, close() { this.closed = true; }, clear() {} }; },
    };
    const out = createOutput({ data: { version: 0, outputs: data.outputs }, changed: () => { told++; }, ytdl: async () => { throw new Error('unused'); } });
    const speakers = { name: 'spk', label: 'spk' };
    out.pick(speakers);
    out.ensureOpen({ playback });
    assert.deepEqual([opened.at(-1).name, told], ['spk', 0]);
    assert.equal(opened.at(-1), devices[0]);
    devices.length = 0;
    out.close();
    out.ensureOpen({ playback });
    assert.equal(opened.at(-1), null, 'opened on the default');
    assert.deepEqual([out.playsOn(SYSTEM_DEFAULT), out.playsOn(speakers), told], [true, false, 1]);
  } finally {
    handlers.get('session_shutdown')({ reason: 'quit' });
    if (previousAgent === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgent;
    rmSync(agent, { recursive: true, force: true });
  }
  console.log('radio panel assertions passed');
}
