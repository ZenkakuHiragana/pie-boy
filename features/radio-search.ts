/**
 * SEARCH: the songs and the YouTube playlists a query finds, in `data.search`. A search
 * reads a page of each kind, as YouTube's search goes on without end. Asked for more of a kind, it reads a
 * page more of it. ytdl-core reads it from its first page again, as it keeps where a
 * search left off to itself; the search's own client keeps the pages it read
 * (radio-pages.ts), so that only the new page is asked of YouTube.
 */
import type { Ytdl } from "@distube/ytdl-core";
import { messageOf, PLAYLIST_PAGE, type RadioCore, SONG_PAGE } from "./radio-data.ts";
import { toPlaylist, toTrack } from "./radio-packages.ts";
import { searchPages } from "./radio-pages.ts";

export { PLAYLIST_PAGE, SONG_PAGE };

export interface Search {
  /** Search for `query`, dropping the search before. */
  search(query: string): void;
  /** Read a page more of one kind of what the search found. */
  more(kind: "song" | "playlist"): void;
  /** Drop the search under way and what was found. */
  clear(): void;
  /** Drop the search under way. */
  abort(): void;
}

export function createSearch(core: RadioCore): Search {
  const { data, changed } = core;
  let searchAbort: AbortController | undefined;
  const pages = searchPages();
  /** The search's own client: its requests go through the pages kept. */
  let client: Ytdl | undefined;
  const empty = (query: string, loading: boolean) => ({ query, errors: {}, results: [], playlists: [], songLimit: SONG_PAGE, playlistLimit: PLAYLIST_PAGE, loading });
  /** One kind of the search, up to `limit`. */
  const find = async (query: string, kind: "song" | "playlist", limit: number, signal: AbortSignal) => {
    const { loaded } = await core.ytdl();
    client ??= new loaded.Ytdl({ fetch: pages.fetch });
    if (kind === "song") return { results: (await client.search(query, { type: loaded.SearchType.Song, limit, signal })).map(toTrack) };
    return { playlists: (await client.search(query, { type: loaded.SearchType.Playlist, limit, signal })).map(toPlaylist) };
  };
  return {
    search: (query) => {
      const text = query.trim();
      searchAbort?.abort();
      pages.clear();
      data.search = empty(text, text !== "");
      changed();
      if (!text) return;
      const abort = new AbortController();
      searchAbort = abort;
      const signal = abort.signal;
      void (async () => {
        const [songs, lists] = await Promise.allSettled([find(text, "song", SONG_PAGE, signal), find(text, "playlist", PLAYLIST_PAGE, signal)]);
        if (signal.aborted) return;
        data.search = {
          ...empty(text, false),
          ...(songs.status === "fulfilled" ? songs.value : {}),
          ...(lists.status === "fulfilled" ? lists.value : {}),
          errors: {
            song: songs.status === "rejected" ? messageOf(songs.reason) : undefined,
            playlist: lists.status === "rejected" ? messageOf(lists.reason) : undefined,
          },
        };
        changed();
      })();
    },
    more: (kind) => {
      const search = data.search;
      const signal = searchAbort?.signal;
      if (!search.query || search.loading || search.loadingMore || !signal || signal.aborted) return;
      const limit = kind === "song" ? search.songLimit + SONG_PAGE : search.playlistLimit + PLAYLIST_PAGE;
      search.loadingMore = kind;
      changed();
      void find(search.query, kind, limit, signal).then(
        (found) => {
          if (signal.aborted || data.search !== search) return;
          data.search = { ...search, ...found, errors: { ...search.errors, [kind]: undefined }, ...(kind === "song" ? { songLimit: limit } : { playlistLimit: limit }), loadingMore: undefined };
          changed();
        },
        (error: unknown) => {
          if (signal.aborted || data.search !== search) return;
          data.search = { ...search, loadingMore: undefined, errors: { ...search.errors, [kind]: messageOf(error) } };
          changed();
        },
      );
    },
    clear: () => {
      searchAbort?.abort();
      pages.clear();
      data.search = empty("", false);
    },
    abort: () => searchAbort?.abort(),
  };
}
