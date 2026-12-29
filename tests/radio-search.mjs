// A newer search replaces both initial and paginated requests still in flight.
// Pagination reuses the pages already read for the same query.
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
  const made = [];
  class Ytdl {
    constructor(options) { made.push(options); }
    search(...args) { return client.search(...args); }
  }
  const search = createSearch({ data, changed() {}, ytdl: async () => ({ client: {}, loaded: { Ytdl, SearchType: { Song: 'song', Playlist: 'playlist' } } }) });
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  search.search('jazz');
  assert.equal(data.search.loading, true);
  await settle();
  assert.equal(data.search.results.length, SONG_PAGE);
  assert.equal(data.search.playlists.length, 3);
  assert.deepEqual([data.search.songLimit, data.search.playlistLimit], [SONG_PAGE, PLAYLIST_PAGE]);
  // One client of its own, made once, with the fetch that keeps the pages.
  assert.equal(made.length, 1);
  assert.equal(typeof made[0].fetch, 'function');

  // A page more of songs, each time; a second ask while it reads is the same read.
  search.more('song');
  search.more('song');
  assert.equal(data.search.loadingMore, 'song');
  await settle();
  search.more('song');
  await settle();
  assert.equal(data.search.results.length, 3 * SONG_PAGE);
  assert.equal(data.search.songLimit, 3 * SONG_PAGE);
  assert.equal(data.search.loadingMore, undefined);
  assert.deepEqual(asked.filter(([, type]) => type === 'song').map(([, , limit]) => limit), [SONG_PAGE, 2 * SONG_PAGE, 3 * SONG_PAGE]);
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
  assert.equal(made.length, 1, 'the client stays for the next search');

  // The client's fetch keeps a search's pages until another search starts.
  const realFetch = globalThis.fetch;
  let reached = 0;
  globalThis.fetch = async () => { reached++; return new Response('{}', { status: 200 }); };
  try {
    const url = 'https://music.youtube.com/youtubei/v1/search?prettyPrint=false';
    await made[0].fetch(url, { method: 'POST', body: '{"query":"blues"}' });
    await made[0].fetch(url, { method: 'POST', body: '{"query":"blues"}' });
    assert.equal(reached, 1);
    search.search('blues');
    await settle();
    await made[0].fetch(url, { method: 'POST', body: '{"query":"blues"}' });
    assert.equal(reached, 2, 'a new search drops the pages kept');
  } finally {
    globalThis.fetch = realFetch;
  }

  // The first rock results arrive after the replacement blues search has finished.
  let releaseRock;
  gates.set('rock', new Promise((resolve) => { releaseRock = resolve; }));
  search.search('rock');
  await settle();
  assert.equal(data.search.loading, true);
  assert.equal(asked.filter(([query]) => query === 'rock').length, 2, 'both requests are in flight');
  search.search('blues');
  await settle();
  assert.equal(data.search.query, 'blues');
  assert.equal(data.search.loading, false);
  releaseRock();
  await settle();
  assert.equal(data.search.query, 'blues');
  assert.equal(data.search.loading, false);
  assert.equal(data.search.results.length, SONG_PAGE);
  assert.ok(data.search.results.every((track) => track.title.startsWith('blues')), 'the songs are those of the newer search');
  assert.equal(data.search.playlists.length, 3);
  assert.ok(data.search.playlists.every((list) => list.title.startsWith('blues')), 'the playlists are those of the newer search');
  console.log('radio search assertions passed');
}
