// SEARCH reads a page of songs and of playlists; asked for more of a kind, it reads that
// kind again, twice as many. A new search drops what an older one is still reading, even
// when the older read ends after it.
import assert from 'node:assert/strict';
import { load } from './support.mjs';

export default async function () {
  const { createSearch, SONG_PAGE, PLAYLIST_PAGE } = await load('features/radio-search.ts');
  const { idleData } = await load('features/radio-data.ts');
  const asked = [];
  /** Reads of a query wait for its gate, when it has one. */
  const gates = new Map();
  const client = {
    async search(query, { type, limit }) {
      asked.push([query, type, limit]);
      await gates.get(query);
      // Songs without end; three playlists.
      const count = type === 'playlist' ? Math.min(3, limit) : limit;
      return Array.from({ length: count }, (_, index) => ({ id: type + index, title: query + ' ' + type + ' ' + index, author: { name: 'A' }, lengthSeconds: 3, videoCount: 5 }));
    },
  };
  const data = idleData();
  const search = createSearch({ data, changed() {}, ytdl: async () => ({ client, loaded: { SearchType: { Song: 'song', Playlist: 'playlist' } } }) });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

  search.search('jazz');
  assert.equal(data.search.loading, true);
  await settle();
  assert.equal(data.search.results.length, SONG_PAGE);
  assert.equal(data.search.playlists.length, 3);
  assert.deepEqual([data.search.songLimit, data.search.playlistLimit], [SONG_PAGE, PLAYLIST_PAGE]);

  // Twice as many songs, each time; a second ask while it reads is the same read.
  search.more('song');
  search.more('song');
  assert.equal(data.search.loadingMore, 'song');
  await settle();
  search.more('song');
  await settle();
  assert.equal(data.search.results.length, 4 * SONG_PAGE);
  assert.equal(data.search.songLimit, 4 * SONG_PAGE);
  assert.equal(data.search.loadingMore, undefined);
  assert.deepEqual(asked.filter(([, type]) => type === 'song').map(([, , limit]) => limit), [SONG_PAGE, 2 * SONG_PAGE, 4 * SONG_PAGE]);
  assert.equal(data.search.playlists.length, 3, 'the other kind stays');

  // A new search while more is read, the older read ending after it: it is dropped.
  let release;
  gates.set('jazz', new Promise((resolve) => { release = resolve; }));
  search.more('song');
  search.search('blues');
  await settle();
  assert.equal(data.search.query, 'blues');
  release();
  await settle();
  assert.equal(data.search.query, 'blues');
  assert.equal(data.search.results.length, SONG_PAGE);
  assert.ok(data.search.results.every((track) => track.title.startsWith('blues')));
  console.log('radio search assertions passed');
}
