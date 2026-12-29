import assert from 'node:assert/strict';
import { load } from './support.mjs';

/** A player whose tracks start playing at once, and the ids of the tracks it played. */
function playerFor(createPlayer, data, client) {
  const played = [];
  const player = createPlayer(
    { data, changed() {}, ytdl: async () => ({ client, loaded: { SearchType: { Song: 'song' } } }) },
    { close() {}, clearQueue() {} },
    async (track, _signal, host) => {
      played.push(track.id);
      host.started({ end() {}, requeue() {} });
      data.status = 'playing';
      host.heard();
    },
  );
  return { player, played };
}

export default async function () {
  const { createPlayer } = await load('features/radio-player.ts');
  const { idleData } = await load('features/radio-data.ts');
  // The fake client and player resolve immediately. Let the pending promises finish.
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const video = (id) => ({ id, title: id, author: { name: 'A' }, lengthSeconds: 60 });

  // A playlist of A and B. The first pass is shuffled to A, B; the second pass is shuffled to
  // B, A, which would play B right after B, so it plays A first. NOW PLAYING counts 1, 2 in
  // each pass.
  const realRandom = Math.random;
  const draws = [0.99, 0, 0];
  Math.random = () => draws.shift() ?? 0.99;
  try {
    const data = idleData();
    const client = { getPlaylist: async () => ({ videos: [video('A'), video('B')] }) };
    const { player, played } = playerFor(createPlayer, data, client);
    const positions = [];
    player.playPlaylist({ id: 'PL', title: 'List', author: 'A', count: 2 });
    await settle();
    for (let i = 0; i < 3; i++) {
      positions.push(data.position.index);
      player.next();
      await settle();
    }
    positions.push(data.position.index);
    assert.deepEqual(played, ['A', 'B', 'A', 'B'], 'B, last of the first pass, does not start the second');
    assert.deepEqual(positions, [1, 2, 1, 2]);
    player.halt();
  } finally {
    Math.random = realRandom;
  }

  // The radio of song S. YouTube's related songs repeat S and X, already played; the radio
  // skips them, and asks for more from the song it played last, still seeded with S (while
  // that song plays, so that NEXT can show it).
  const data = idleData();
  const asked = [];
  const related = { S: ['S', 'X', 'Y'], Y: ['X', 'S', 'Z'] };
  const client = {
    getRelated: async (id, { radioSeed }) => {
      asked.push([id, radioSeed]);
      return (related[id] ?? []).map(video);
    },
  };
  const { player, played } = playerFor(createPlayer, data, client);
  player.playSong({ id: 'S', title: 'S', artist: 'A', seconds: 60 });
  await settle();
  player.next();
  await settle();
  player.next();
  await settle();
  player.next();
  await settle();
  assert.deepEqual(played, ['S', 'X', 'Y', 'Z']);
  assert.deepEqual(asked, [['S', 'S'], ['Y', 'S'], ['Z', 'S']]);
  player.halt();
}
