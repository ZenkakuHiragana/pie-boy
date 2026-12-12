/**
 * The source playing and its queue. A station with `playlist`, and a playlist found
 * on SEARCH, play the playlist shuffled, shuffling again after each pass; a station
 * with `query` plays the YouTube Music radio of the first song the query finds, and
 * a song found on SEARCH plays its radio. An error shows on NOW PLAYING and is tried
 * again after a wait (retryWait) that grows while errors follow each other: the next
 * track, or what failed to be fetched.
 */
import { clearPosition, messageOf, type Playlist, type RadioCore, type Source, type Track } from "./radio-data.ts";
import type { AudioOutput } from "./radio-output.ts";
import { toTrack } from "./radio-packages.ts";
import { type PlayingTrack, playTrack } from "./radio-track.ts";

/**
 * How long an error shows before the radio tries again: RETRY_MS after the first error
 * in a row, twice as long after each one more, up to RETRY_MAX_MS, so that a source
 * that cannot be played is not fetched again every few seconds for as long as Pi runs,
 * while one that comes back (the network) still plays again.
 */
export const RETRY_MS = 5000;
const RETRY_MAX_MS = 5 * 60_000;

/** How long to wait before trying again after `before` errors in a row and one more. */
export function retryWait(before: number): number {
  return Math.min(RETRY_MS * 2 ** before, RETRY_MAX_MS);
}

function shuffled<T>(items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

export interface Player {
  playStation(index: number): void;
  playSong(track: Track): void;
  playPlaylist(playlist: Playlist): void;
  /** Stop the sound and drop the source. */
  halt(): void;
  /** `n`: skip the track playing. Ignored while one is being looked up or loaded (tuning). */
  next(): void;
  setVolume(volume: number): void;
  /** Move the track playing to the output device now picked. */
  moveOutput(): void;
}

/** `play`: how a track is played; tests give another. */
export function createPlayer(core: RadioCore, output: AudioOutput, play: typeof playTrack = playTrack): Player {
  const { data, changed } = core;
  /** Aborts the current source's track downloads, queue refills and retries; a new one per source. */
  let session = new AbortController();
  /** Track IDs this source played, so that a radio refill does not repeat them. */
  let played = new Set<string>();
  /** A playlist's tracks; each pass plays them shuffled. */
  let pass: Track[] = [];
  /** The track this source started last, which a radio refill goes on from. */
  let last: Track | undefined;
  /** The refill under way, which the next track waits for instead of starting another. */
  let refilling: Promise<void> | undefined;
  /** The current track, until another track or source replaces it. */
  let current: PlayingTrack | undefined;
  /** What trying again after an error does: start the source again until its tracks are found, then the next track. */
  let retry: () => void = () => {};
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** Errors in a row since a track last played or the source was started. */
  let failures = 0;

  /** Stop the current track: its download and its sound. */
  const dropTrack = () => {
    current?.end();
    current = undefined;
  };

  const halt = () => {
    session.abort();
    session = new AbortController();
    refilling = undefined;
    clearTimeout(retryTimer);
    retryTimer = undefined;
    failures = 0;
    dropTrack();
    output.close();
    data.status = "idle";
    data.error = undefined;
    data.retryAt = undefined;
    data.source = undefined;
    data.track = undefined;
    data.queue = [];
    data.position = undefined;
    clearPosition(data);
    changed();
  };

  /**
   * Stop the track and show why, with the track when the error is that track's, so
   * that NOW PLAYING can say what failed; then try again after RETRY_MS, longer when
   * errors come in a row. The source keeps its queue.
   */
  const fail = (error: unknown, track?: Track) => {
    dropTrack();
    data.status = "error";
    data.error = messageOf(error);
    data.track = track;
    clearPosition(data);
    clearTimeout(retryTimer);
    const signal = session.signal;
    const wait = retryWait(failures);
    data.retryAt = Date.now() + wait;
    failures++;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      if (!signal.aborted) retry();
    }, wait);
    retryTimer.unref?.();
    changed();
  };

  /** Tracks to play after the queue runs out, for the current source. */
  const refill = async (signal: AbortSignal): Promise<Track[]> => {
    const source = data.source;
    if (!source) return [];
    if (source.kind === "playlist" || (source.kind === "station" && "playlist" in source.station)) {
      // Another pass over the same playlist, shuffled again, not starting with the track played last.
      const again = shuffled(pass);
      if (again.length > 1 && again[0]!.id === last?.id) again.push(again.shift()!);
      return again;
    }
    const seed = source.kind === "song" ? source.seed.id : played.values().next().value;
    if (!last || !seed) return [];
    const { client } = await core.ytdl();
    const related = await client.getRelated(last.id, { music: true, radioSeed: seed, signal });
    return related.map(toTrack).filter((track) => !played.has(track.id));
  };

  /** Add the tracks after the queue to it; a refill under way is shared, not started twice. */
  const fill = (signal: AbortSignal): Promise<void> => {
    refilling ??= refill(signal)
      .then((tracks) => {
        if (signal.aborted) return;
        data.queue.push(...tracks);
        changed();
      })
      .finally(() => {
        if (!signal.aborted) refilling = undefined;
      });
    return refilling;
  };

  /** Go on to the queue's next track. */
  const skip = () => {
    dropTrack();
    void advance();
  };

  /** What the track playing is told by, and tells, this source. */
  const host = {
    core,
    output,
    started: (playing: PlayingTrack) => {
      current = playing;
    },
    isCurrent: (playing: PlayingTrack) => current === playing,
    heard: () => {
      failures = 0;
    },
    fail,
    ended: skip,
  };

  /** Play the queue's next track, refilling the queue first when it is empty. */
  const advance = async () => {
    const signal = session.signal;
    // Tuning until the next track's first write played: `n` waits for it.
    data.status = "tuning";
    data.error = undefined;
    changed();
    try {
      if (!data.queue.length) await fill(signal);
      if (signal.aborted) return;
      const track = data.queue.shift();
      if (!track) throw new Error("no more songs on this station");
      if (data.position) data.position = { ...data.position, index: (data.position.index % data.position.total) + 1 };
      try {
        played.add(track.id);
        last = track;
        await play(track, signal, host);
      } catch (error) {
        if (!signal.aborted) fail(error, track);
        return;
      }
      if (signal.aborted) return;
      // Fetch what comes next while this track plays, so that NEXT can show it. A
      // failure here is left to the refill when the track ends.
      if (!data.queue.length) await fill(signal).catch(() => {});
    } catch (error) {
      if (!signal.aborted) fail(error);
    }
  };

  /** Start a source: drop what plays, then play the tracks `start` finds. */
  const begin = (source: Source, start: (signal: AbortSignal) => Promise<{ queue: Track[]; pass?: Track[] }>) => {
    halt();
    data.source = source;
    played = new Set();
    pass = [];
    last = undefined;
    const signal = session.signal;
    const run = async () => {
      data.status = "tuning";
      data.error = undefined;
      changed();
      try {
        const found = await start(signal);
        if (signal.aborted) return;
        data.queue = found.queue;
        if (found.pass) {
          pass = found.pass;
          data.position = { index: 0, total: pass.length };
        }
        retry = () => void advance();
        await advance();
      } catch (error) {
        if (!signal.aborted) fail(error);
      }
    };
    retry = () => void run();
    void run();
  };

  /** Find a playlist's tracks: the queue, shuffled, and the pass each later pass shuffles again. */
  const playlistTracks = async (id: string, signal: AbortSignal) => {
    const { client } = await core.ytdl();
    const list = await client.getPlaylist(id, { signal });
    const tracks = list.videos.map(toTrack);
    if (!tracks.length) throw new Error("the playlist has no playable songs");
    return { queue: shuffled(tracks), pass: tracks };
  };

  /** Queue the unplayed PCM again, on a newly opened device or at the volume now set. */
  const requeue = (reopen: boolean) => {
    const track = data.track;
    try {
      current?.requeue(reopen);
    } catch (error) {
      fail(error, track);
    }
  };

  return {
    playStation: (index) => {
      const station = data.stations[index];
      if (!station) return;
      begin({ kind: "station", station }, async (signal) => {
        if ("playlist" in station) return playlistTracks(station.playlist, signal);
        const { client, loaded } = await core.ytdl();
        const [song] = await client.search(station.query, { type: loaded.SearchType.Song, limit: 1, signal });
        if (!song) throw new Error(`no song found for "${station.query}"`);
        return { queue: [toTrack(song)] };
      });
    },
    playSong: (track) => {
      begin({ kind: "song", seed: track }, async () => ({ queue: [track] }));
    },
    playPlaylist: (playlist) => {
      begin({ kind: "playlist", playlist }, (signal) => playlistTracks(playlist.id, signal));
    },
    halt,
    next: () => {
      if (data.status === "playing") skip();
    },
    setVolume: (volume) => {
      const next = Math.round(Math.max(0, Math.min(1, volume)) * 10) / 10;
      if (next === data.volume) return;
      data.volume = next;
      requeue(false);
      changed();
    },
    moveOutput: () => {
      if (current) requeue(true);
      // No track plays: the next one opens the device now picked.
      else output.close();
    },
  };
}
