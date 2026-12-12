/**
 * SEARCH: the songs and the YouTube playlists a query finds, in `data.search`. A search
 * reads a page of each kind, as YouTube's search goes on without end. Asked for more of a kind, it reads that
 * kind again from its start, as ytdl-core keeps where a search left off to itself, and
 * twice as many: what is read again over many asks stays about as much as is shown.
 */
import { messageOf, PLAYLIST_PAGE, type RadioCore, SONG_PAGE } from "./radio-data.ts";
import { toPlaylist, toTrack } from "./radio-packages.ts";

export { PLAYLIST_PAGE, SONG_PAGE };

export interface Search {
  /** Search for `query`, dropping the search before. */
  search(query: string): void;
  /** Read twice as many of one kind of what the search found. */
  more(kind: "song" | "playlist"): void;
  /** Drop the search under way and what was found. */
  clear(): void;
  /** Drop the search under way. */
  abort(): void;
}

export function createSearch(core: RadioCore): Search {
  const { data, changed } = core;
  let searchAbort: AbortController | undefined;
  const empty = (query: string, loading: boolean) => ({ query, results: [], playlists: [], songLimit: SONG_PAGE, playlistLimit: PLAYLIST_PAGE, loading });
  /** One kind of the search, up to `limit`. */
  const find = async (query: string, kind: "song" | "playlist", limit: number, signal: AbortSignal) => {
    const { client, loaded } = await core.ytdl();
    if (kind === "song") return { results: (await client.search(query, { type: loaded.SearchType.Song, limit, signal })).map(toTrack) };
    return { playlists: (await client.search(query, { type: loaded.SearchType.Playlist, limit, signal })).map(toPlaylist) };
  };
  return {
    search: (query) => {
      const text = query.trim();
      searchAbort?.abort();
      data.search = empty(text, text !== "");
      changed();
      if (!text) return;
      const abort = new AbortController();
      searchAbort = abort;
      const signal = abort.signal;
      void (async () => {
        const [songs, lists] = await Promise.allSettled([find(text, "song", SONG_PAGE, signal), find(text, "playlist", PLAYLIST_PAGE, signal)]);
        if (signal.aborted) return;
        const failed = songs.status === "rejected" ? songs : lists.status === "rejected" ? lists : undefined;
        data.search = {
          ...empty(text, false),
          ...(songs.status === "fulfilled" ? songs.value : {}),
          ...(lists.status === "fulfilled" ? lists.value : {}),
          error: failed && messageOf(failed.reason),
        };
        changed();
      })();
    },
    more: (kind) => {
      const search = data.search;
      const signal = searchAbort?.signal;
      if (!search.query || search.loading || search.loadingMore || !signal || signal.aborted) return;
      const limit = 2 * (kind === "song" ? search.songLimit : search.playlistLimit);
      search.loadingMore = kind;
      changed();
      void find(search.query, kind, limit, signal).then(
        (found) => {
          if (signal.aborted || data.search !== search) return;
          data.search = { ...search, ...found, ...(kind === "song" ? { songLimit: limit } : { playlistLimit: limit }), loadingMore: undefined };
          changed();
        },
        (error: unknown) => {
          if (signal.aborted || data.search !== search) return;
          data.search = { ...search, loadingMore: undefined, error: messageOf(error) };
          changed();
        },
      );
    },
    clear: () => {
      searchAbort?.abort();
      data.search = empty("", false);
    },
    abort: () => searchAbort?.abort(),
  };
}
