import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { load } from './support.mjs';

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

export default async function radioStations() {
  const { stationsFile, defaultStationsText, readStationsText, writeStationsText, parseStations, createRadio, retryWait } = await load('features/radio.ts');
  // After an error the radio waits 5 s, twice as long after each error in a row, up to 5 minutes.
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 10].map(retryWait), [5000, 10000, 20000, 40000, 80000, 160000, 300000, 300000]);
  await import('node:fs/promises').then(fs => fs.mkdir(join(tmpdir(), 'pi'), { recursive: true }));
  const dir = await mkdtemp(join(tmpdir(), 'pi', 'pie-boy-radio-'));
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

  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  console.log('radio station file assertions passed');
}
