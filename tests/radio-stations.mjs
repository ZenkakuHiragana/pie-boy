// Station edits preserve unrelated entries, playback identity and recoverable files.
import assert from 'node:assert/strict';
import fs, { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { load } from './support.mjs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const defaults = [
  { name: 'DIAMOND CITY RADIO', playlist: 'PLxprHD0XC6ct27PHzErvjgfExoHXaTr0s' },
  { name: 'CLASSICAL RADIO', playlist: 'PLoFLC-ZjkrXqnkKKL1HXmMaxnn3I83emj' },
];

/** Run `body` with environment variables set, then put them back. */
async function withEnv(env, body) {
  const saved = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  try {
    return await body();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

// The station file is written through these, so that a test can make one of them fail.
const faulty = ['writeFileSync', 'closeSync', 'renameSync', 'linkSync'];
const reals = Object.fromEntries(faulty.map(name => [name, fs[name]]));
const fakes = {};

/** Run `body` with `fs[name]` replaced by `fake`, which gets the real function first. */
function withFault(name, fake, body) {
  let hits = 0;
  fakes[name] = (...args) => { hits++; return fake(reals[name], ...args); };
  try {
    body();
  } finally {
    delete fakes[name];
  }
  assert.ok(hits > 0, `${name} was not called`);
}

/** Write the start of the text, then fail as a full disk would. */
const partialWrite = (real, target, text, ...rest) => {
  real(target, String(text).slice(0, 1), ...rest);
  throw Object.assign(new Error('injected write failure'), { code: 'ENOSPC' });
};
const failing = (what) => () => { throw Object.assign(new Error(`injected ${what} failure`), { code: 'EIO' }); };

export default async function radioStations() {
  if (!process.argv.includes('--radio-stations-worker')) {
    // The faults must be in place before the first import of the radio, and must not
    // reach the other suites.
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--radio-stations-worker'], { env: process.env, encoding: 'utf8', timeout: 60000 });
    assert.equal(child.status, 0, `${child.error ?? ''}\n${child.stdout}\n${child.stderr}`);
    if (child.stdout) process.stdout.write(child.stdout);
    return;
  }
  for (const name of faulty) fs[name] = (...args) => (fakes[name] ?? reals[name])(...args);
  syncBuiltinESMExports();
  try {
    await stationTests();
  } finally {
    Object.assign(fs, reals);
    syncBuiltinESMExports();
  }
}

if (process.argv.includes('--radio-stations-worker')) await radioStations();

async function stationTests() {
  const { stationsFile, defaultStationsText, readStationsText, writeStationsText, parseStations, createRadio, playsStation, retryWait } = await load('features/radio.ts');
  const { idleData } = await load('features/radio-data.ts');
  // After an error the radio waits 5 s, twice as long after each error in a row, up to 5 minutes.
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 10].map(retryWait), [5000, 10000, 20000, 40000, 80000, 160000, 300000, 300000]);
  await import('node:fs/promises').then(fs => fs.mkdir(join(process.env.PI_SCRATCHPAD ?? tmpdir(), 'pi'), { recursive: true }));
  const dir = await mkdtemp(join(process.env.PI_SCRATCHPAD ?? tmpdir(), 'pi', 'pie-boy-radio-'));
  try {
    // The place: pie-boy/radio.json in Pi's agent directory.
    assert.equal(stationsFile(join(dir, 'a')), join(dir, 'a', 'pie-boy', 'radio.json'));
    await withEnv({ PI_CODING_AGENT_DIR: join(dir, 'b') }, () => assert.equal(stationsFile(), join(dir, 'b', 'pie-boy', 'radio.json')));

    // No file is undefined, not an error; other errors are thrown.
    const missing = join(dir, 'none', 'pie-boy', 'radio.json');
    assert.equal(readStationsText(missing), undefined);
    assert.throws(() => readStationsText(dir), error => error.code !== 'ENOENT');

    // Writing makes the folder; writing a new list does not overwrite one made meanwhile.
    writeStationsText(missing, '[{"name":"A","playlist":"P"}]\n', true);
    assert.deepEqual(parseStations(readStationsText(missing)), [{ name: 'A', playlist: 'P' }]);
    assert.throws(() => writeStationsText(missing, '[]\n', true), error => error.code === 'EEXIST');
    writeStationsText(missing, '[]\n', false);
    assert.equal(readStationsText(missing), '[]\n');

    // The default stations are radio.default.json's.
    assert.deepEqual(parseStations(defaultStationsText()), defaults);

    // RADIO with no file: the default stations and no error; adding a station makes the file from them.
    const addAgent = join(dir, 'add-agent');
    await withEnv({ PI_CODING_AGENT_DIR: addAgent }, () => {
      const radio = createRadio();
      try {
        assert.deepEqual(radio.data.stations, defaults);
        assert.equal(radio.data.stationsError, undefined);
        radio.addPlaylist({ id: 'PL1', title: 'ONE', author: '', count: undefined });
        assert.equal(radio.data.saveError, undefined);
        const added = [...defaults, { name: 'ONE', playlist: 'PL1' }];
        assert.deepEqual(radio.data.stations, added);
        assert.deepEqual(JSON.parse(readFileSync(stationsFile(addAgent), 'utf8')), added);
      } finally {
        radio.dispose();
      }
    });

    // ADR 0005: Alpha vanished before confirmation. Beta is not a renamed Alpha.
    const aliases = join(dir, 'aliases');
    await withEnv({ PI_CODING_AGENT_DIR: aliases }, () => {
      const file = stationsFile(aliases);
      const alpha = { name: 'Alpha', query: 'rock' };
      const beta = { name: 'Beta', query: 'rock' };
      writeStationsText(file, JSON.stringify([alpha, beta]), true);
      const radio = createRadio();
      try {
        const selected = radio.data.stations[0];
        writeStationsText(file, JSON.stringify([beta]), false);
        radio.removeStation(selected);
        assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), [beta]);
        radio.removeStation(selected);
        assert.deepEqual(radio.data.stations, [beta], 'retry must not remove Beta either');
      } finally {
        radio.dispose();
      }
    });

    // ADR 0005: the station playing is the one selected, not another on the same source.
    const { watchStations } = await load('features/radio-stations.ts');
    /** Play `name` from the stations in radio.json, apply `edit`, and report what then plays and how often it was stopped. */
    const playing = (agent, stations, name, edit) => withEnv({ PI_CODING_AGENT_DIR: agent }, () => {
      const file = stationsFile(agent);
      writeStationsText(file, JSON.stringify(stations), true);
      const data = idleData();
      let halts = 0;
      const list = watchStations({ data, changed: () => data.version++, ytdl: () => assert.fail('no YouTube') }, () => { halts++; data.source = undefined; });
      try {
        data.source = { kind: 'station', station: data.stations.find(station => station.name === name) };
        assert.deepEqual(data.stations.filter(station => playsStation(data, station)).map(s => s.name), [name],
          'only the selected station is marked as playing');
        edit(list, file, data);
        return { halts, station: data.source?.station };
      } finally {
        list.dispose();
      }
    });
    const rock = name => ({ name, query: 'rock' });
    const removeAlpha = list => list.removeStation(rock('Alpha'));
    assert.deepEqual(await playing(join(dir, 'play-remove'), [rock('Alpha'), rock('Beta')], 'Alpha', removeAlpha), { halts: 1, station: undefined }, 'removing Alpha stops it rather than playing Beta');
    assert.deepEqual(await playing(join(dir, 'play-other'), [rock('Alpha'), rock('Beta')], 'Beta', removeAlpha), { halts: 0, station: rock('Beta') }, 'removing Alpha leaves Beta playing');
    /** Another editor writes `stations`; a removal of nothing makes the radio read them at once. */
    const external = (stations) => (list, file) => { writeStationsText(file, JSON.stringify(stations), false); list.removeStation({ name: 'none', query: 'none' }); };
    assert.deepEqual(await playing(join(dir, 'play-keep'), [rock('Beta'), rock('Alpha')], 'Alpha', external([rock('Beta'), rock('Alpha'), { name: 'X', query: 'x' }])), { halts: 0, station: rock('Alpha') }, 'Alpha stays Alpha when Beta comes first');
    assert.deepEqual(await playing(join(dir, 'play-rename'), [rock('Alpha')], 'Alpha', external([rock('Alpha 2')])), { halts: 0, station: rock('Alpha 2') }, 'the only station on its source renamed keeps playing');
    assert.deepEqual(await playing(join(dir, 'play-split'), [rock('Alpha')], 'Alpha', external([rock('Beta'), rock('Gamma')])), { halts: 1, station: undefined }, 'two stations replacing Alpha are not Alpha renamed');

    // Removing a default station makes the file without it; removing them all leaves an empty list.
    const removeAgent = join(dir, 'remove-agent');
    await withEnv({ PI_CODING_AGENT_DIR: removeAgent }, () => {
      const radio = createRadio();
      try {
        radio.removeStation(radio.data.stations[0]);
        assert.equal(radio.data.saveError, undefined);
        assert.deepEqual(radio.data.stations, defaults.slice(1));
        assert.deepEqual(JSON.parse(readFileSync(stationsFile(removeAgent), 'utf8')), defaults.slice(1));
        radio.removeStation(radio.data.stations[0]);
        assert.deepEqual(radio.data.stations, []);
        assert.deepEqual(JSON.parse(readFileSync(stationsFile(removeAgent), 'utf8')), []);
      } finally {
        radio.dispose();
      }
    });

    // A failed save leaves the list whole, as it was, and the same edit can be tried again.
    for (const [name, fake] of [['writeFileSync', partialWrite], ['closeSync', (real, fd) => { real(fd); failing('close')(); }], ['renameSync', failing('rename')]]) {
      const agent = join(dir, `update-${name}`);
      await withEnv({ PI_CODING_AGENT_DIR: agent }, () => {
        const file = stationsFile(agent);
        const before = `${JSON.stringify([{ name: 'A', query: 'a' }, { name: 'B', query: 'b' }])}\n`;
        mkdirSync(join(agent, 'pie-boy'), { recursive: true });
        writeFileSync(file, before);
        const radio = createRadio();
        try {
          withFault(name, fake, () => radio.addPlaylist({ id: 'PL1', title: 'ONE', author: '', count: undefined }));
          assert.match(radio.data.saveError, /injected/, name);
          assert.equal(readFileSync(file, 'utf8'), before, name);
          assert.deepEqual(readdirSync(join(agent, 'pie-boy')), ['radio.json'], name);
          withFault(name, fake, () => radio.removeStation(radio.data.stations[1]));
          assert.equal(readFileSync(file, 'utf8'), before, name);
          radio.addPlaylist({ id: 'PL1', title: 'ONE', author: '', count: undefined });
          radio.removeStation(radio.data.stations[1]);
          assert.equal(radio.data.saveError, undefined, name);
          assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), [{ name: 'A', query: 'a' }, { name: 'ONE', playlist: 'PL1' }], name);
          assert.deepEqual(readdirSync(join(agent, 'pie-boy')), ['radio.json'], name);
        } finally {
          radio.dispose();
        }
      });
    }

    // A failed first save makes no list, so the default stations stay; trying again makes it.
    for (const [name, fake] of [['writeFileSync', partialWrite], ['linkSync', failing('link')]]) {
      const agent = join(dir, `create-${name}`);
      await withEnv({ PI_CODING_AGENT_DIR: agent }, () => {
        const file = stationsFile(agent);
        const radio = createRadio();
        try {
          withFault(name, fake, () => radio.removeStation(radio.data.stations[0]));
          assert.match(radio.data.saveError, /injected/, name);
          assert.equal(readStationsText(file), undefined, name);
          assert.deepEqual(readdirSync(join(agent, 'pie-boy')), [], name);
          assert.deepEqual(radio.data.stations, defaults, name);
          radio.removeStation(radio.data.stations[0]);
          assert.equal(radio.data.saveError, undefined, name);
          assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), defaults.slice(1), name);
          assert.deepEqual(readdirSync(join(agent, 'pie-boy')), ['radio.json'], name);
        } finally {
          radio.dispose();
        }
      });
    }

    // A list made while the first one is written is kept, and nothing is left beside it.
    const raced = join(dir, 'raced', 'pie-boy', 'radio.json');
    withFault('linkSync', (real, from, to) => { writeFileSync(to, '[]\n'); return real(from, to); }, () => {
      assert.throws(() => writeStationsText(raced, '[{"name":"A","playlist":"P"}]\n', true), error => error.code === 'EEXIST');
    });
    assert.equal(readFileSync(raced, 'utf8'), '[]\n');
    assert.deepEqual(readdirSync(join(dir, 'raced', 'pie-boy')), ['radio.json']);

    // A list that is a link stays a link; the file it points to is changed.
    const linked = join(dir, 'linked');
    mkdirSync(join(linked, 'pie-boy'), { recursive: true });
    mkdirSync(join(linked, 'dotfiles'));
    const real = join(linked, 'dotfiles', 'radio.json');
    writeFileSync(real, '[]\n');
    let links = true;
    try {
      symlinkSync(real, stationsFile(linked), 'file');
    } catch (error) {
      if (!['EPERM', 'EACCES', 'ENOSYS'].includes(error.code)) throw error;
      links = false;
      console.log('radio-stations: symlink test skipped (OS permissions)');
    }
    if (links) {
      writeStationsText(stationsFile(linked), '[{"name":"A","playlist":"P"}]\n', false);
      assert.ok(lstatSync(stationsFile(linked)).isSymbolicLink());
      assert.equal(readFileSync(real, 'utf8'), '[{"name":"A","playlist":"P"}]\n');
      assert.deepEqual(readdirSync(join(linked, 'dotfiles')), ['radio.json']);
      assert.throws(() => writeStationsText(stationsFile(linked), '[]\n', true), error => error.code === 'EEXIST');
      assert.equal(readFileSync(real, 'utf8'), '[{"name":"A","playlist":"P"}]\n');
    }

    // The list keeps its permissions; one that cannot be written to is not replaced.
    const modes = join(dir, 'modes', 'pie-boy', 'radio.json');
    writeStationsText(modes, '[]\n', true);
    if (process.platform !== 'win32') {
      chmodSync(modes, 0o640);
      writeStationsText(modes, '[{"name":"A","playlist":"P"}]\n', false);
      assert.equal(statSync(modes).mode & 0o777, 0o640);
    }
    chmodSync(modes, 0o444);
    try {
      if (process.platform === 'win32' || process.getuid?.() !== 0) {
        const kept = readFileSync(modes, 'utf8');
        assert.throws(() => writeStationsText(modes, '[{"name":"B","playlist":"Q"}]\n', false), error => ['EACCES', 'EPERM'].includes(error.code));
        assert.equal(readFileSync(modes, 'utf8'), kept);
        assert.deepEqual(readdirSync(dirname(modes)), ['radio.json']);
      }
    } finally {
      chmodSync(modes, 0o644);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  console.log('radio station file assertions passed');
}
