/** SEARCH: the songs and the YouTube playlists a query finds, in `data.search`. */
import { messageOf, type RadioCore } from "./radio-data.ts";
import { toPlaylist, toTrack } from "./radio-packages.ts";

/** Songs a search shows. */
export const SEARCH_LIMIT = 20;
/** Playlists a search shows. */
export const PLAYLIST_LIMIT = 10;

export interface Search {
  /** Search for `query`, dropping the search before. */
  search(query: string): void;
  /** Drop the search under way and what was found. */
  clear(): void;
  /** Drop the search under way. */
  abort(): void;
}

export function createSearch(core: RadioCore): Search {
  const { data, changed } = core;
  let searchAbort: AbortController | undefined;
  return {
    search: (query) => {
      const text = query.trim();
      searchAbort?.abort();
      data.search = { query: text, results: [], playlists: [], loading: text !== "" };
      changed();
      if (!text) return;
      const abort = new AbortController();
      searchAbort = abort;
      const signal = abort.signal;
      void (async () => {
        try {
          const { client, loaded } = await core.ytdl();
          const [songs, lists] = await Promise.allSettled([
            client.search(text, { type: loaded.SearchType.Song, limit: SEARCH_LIMIT, signal }),
            client.search(text, { type: loaded.SearchType.Playlist, limit: PLAYLIST_LIMIT, signal }),
          ]);
          if (signal.aborted) return;
          const failed = songs.status === "rejected" ? songs : lists.status === "rejected" ? lists : undefined;
          data.search = {
            query: text,
            results: songs.status === "fulfilled" ? songs.value.map(toTrack) : [],
            playlists: lists.status === "fulfilled" ? lists.value.map(toPlaylist) : [],
            loading: false,
            error: failed && messageOf(failed.reason),
          };
        } catch (error) {
          if (signal.aborted) return;
          data.search = { query: text, results: [], playlists: [], loading: false, error: messageOf(error) };
        }
        changed();
      })();
    },
    clear: () => {
      searchAbort?.abort();
      data.search = { query: "", results: [], playlists: [], loading: false };
    },
    abort: () => searchAbort?.abort(),
  };
}
