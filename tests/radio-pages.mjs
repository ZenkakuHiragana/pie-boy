// A search's pages kept for it (features/radio-pages.ts): a page asked again is not asked of
// YouTube again, until the search is dropped; a failed page is asked again; requests other
// than a search's pass on.
import assert from 'node:assert/strict';
import { load } from './support.mjs';

export default async function () {
  const { searchPages } = await load('features/radio-pages.ts');
  const asked = [];
  let fail = false;
  let gate;
  const net = async (input, init) => {
    asked.push(init?.body ?? String(input));
    await gate;
    if (fail) return new Response('busy', { status: 503 });
    return new Response(JSON.stringify({ page: asked.length, of: init?.body }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const pages = searchPages(net);
  const url = 'https://music.youtube.com/youtubei/v1/search?prettyPrint=false';
  const post = (body) => pages.fetch(url, { method: 'POST', body });
  const read = async (body) => (await post(body)).json();

  // The first page, then the next by its token; asked again, both come from what was kept.
  const first = await read('{"query":"jazz"}');
  const next = await read('{"continuation":"t1"}');
  assert.deepEqual(await read('{"query":"jazz"}'), first);
  assert.deepEqual(await read('{"continuation":"t1"}'), next);
  assert.equal(asked.length, 2);
  // Asked twice at once, a page is read once.
  let release;
  gate = new Promise((resolve) => { release = resolve; });
  const both = Promise.all([read('{"continuation":"t2"}'), read('{"continuation":"t2"}')]);
  release();
  const [a, b] = await both;
  assert.deepEqual(a, b);
  assert.equal(asked.length, 3);
  gate = undefined;

  // A page that failed goes to ytdl-core as it came, and is not kept.
  fail = true;
  const busy = await post('{"continuation":"t3"}');
  assert.equal(busy.status, 503);
  fail = false;
  assert.equal((await post('{"continuation":"t3"}')).status, 200);
  assert.equal(asked.length, 5);

  // A request that is not a search's passes on, every time.
  await pages.fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', { method: 'POST', body: '{"videoId":"x"}' });
  await pages.fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', { method: 'POST', body: '{"videoId":"x"}' });
  assert.equal(asked.length, 7);

  // Dropped with its search: asked again, a page is read again. A read under way when the
  // search is dropped is not kept for the next.
  pages.clear();
  await read('{"query":"jazz"}');
  assert.equal(asked.length, 8);
  gate = new Promise((resolve) => { release = resolve; });
  const late = read('{"query":"blues"}');
  pages.clear();
  release();
  await late;
  gate = undefined;
  await read('{"query":"blues"}');
  assert.equal(asked.length, 10);
  console.log('radio search pages assertions passed');
}
