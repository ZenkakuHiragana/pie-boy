/**
 * What RADIO shows (RadioData) and the parts of the radio share: the shapes of
 * stations, tracks, playlists and output devices, the format of the PCM played,
 * and RadioCore, the data with what tells it changed and the YouTube client.
 */
import type { Ytdl } from "@distube/ytdl-core";
import { sanitize } from "../state/core.ts";
import type { Packages } from "./radio-packages.ts";

/** YouTube's Opus audio: 48 kHz stereo. */
export const SAMPLE_RATE = 48_000;
export const CHANNELS = 2;
/** Bytes of one frame (one 16-bit sample per channel). */
export const FRAME_BYTES = CHANNELS * 2;
/** Frames of one level of the waveform: 20 ms, whatever the length of the Opus packets. */
export const LEVEL_FRAMES = SAMPLE_RATE / 50;

/**
 * Levels kept for the waveform of what SDL already took, besides those not taken
 * yet: two per terminal column, as the waveform draws two levels a cell and is no
 * wider than the terminal; and at least 200 (4 s).
 */
export function levelHistory(): number {
  return Math.max(200, (process.stdout.columns ?? 0) * 2);
}

export type Station = { name: string; query: string } | { name: string; playlist: string };

export interface Track {
  id: string;
  title: string;
  artist: string;
  seconds: number | undefined;
}

/** An output device, as the OUTPUT page lists it. */
export interface OutputDevice {
  /** SDL's name of the device; null for the system's default, whichever device that is. */
  name: string | null;
  /** What the list shows. */
  label: string;
}

/** The first entry of the OUTPUT page. */
export const SYSTEM_DEFAULT: OutputDevice = Object.freeze({ name: null, label: "SYSTEM DEFAULT" });

export interface OutputsData {
  devices: OutputDevice[];
  loading: boolean;
  error?: string;
}

/** A YouTube playlist found on SEARCH. */
export interface Playlist {
  id: string;
  title: string;
  author: string;
  /** Its videos, as the search tells. */
  count: number | undefined;
}

/**
 * What is playing: a station from radio.json, the radio of a song found on SEARCH,
 * or a playlist found there.
 */
export type Source = { kind: "station"; station: Station } | { kind: "song"; seed: Track } | { kind: "playlist"; playlist: Playlist };

/** Songs a search reads at first, and more each time it is asked for more. */
export const SONG_PAGE = 20;
/** Playlists a search reads at first, and more each time it is asked for more. */
export const PLAYLIST_PAGE = 10;

export interface SearchData {
  query: string;
  /** The songs found. */
  results: Track[];
  playlists: Playlist[];
  /** The songs and playlists asked for; a kind that found as many may have more. */
  songLimit: number;
  playlistLimit: number;
  loading: boolean;
  /** The kind whose next page is being read. */
  loadingMore?: "song" | "playlist";
  /** A retry clears only the failure of the kind it fetched. */
  errors: { song?: string; playlist?: string };
}

export interface RadioData {
  /** Bumped on every change but the playing position and levels. */
  version: number;
  stations: Station[];
  /** Why radio.json could not be used; `stations` is then the last list that could. */
  stationsError?: string;
  /** Why the last station added or removed on RADIO could not be written to radio.json. */
  saveError?: string;
  status: "idle" | "tuning" | "playing" | "error";
  error?: string;
  /** When, after the error, the radio tries again (Date.now() time; see retryWait); none unless status is "error". */
  retryAt?: number;
  source?: Source;
  /** The track playing, or the one that failed. */
  track?: Track;
  /** The tracks after this one. */
  queue: Track[];
  /** A playlist station's place in the current pass, from 1. */
  position?: { index: number; total: number };
  /** 0 to 1 on a logarithmic scale: 0.3 gives about 11% of the amplitude. */
  volume: number;
  /** Frames of the current track's PCM SDL took so far, the time shown; the silences while the queue ran dry are not counted. */
  playedFrames: number;
  /**
   * RMS levels (0 to 1, at full volume) of what the device plays for the current
   * track, one per LEVEL_FRAMES, oldest first: the track's PCM and, where the queue
   * ran dry, silence. Those SDL took lately and those not taken yet.
   */
  levels: number[];
  /** Where `levels[0]` starts, in frames of what the device plays for the track (its PCM and its silences). */
  levelsFrom: number;
  /**
   * Where the current track is heard, in the frames of `levelsFrom`: `frames` at
   * `at` (Date.now()), going on at SAMPLE_RATE; below 0 before the track's first
   * frame is heard. The radio sets it as it reads the queue, taking SDL to play what
   * it takes about a device buffer later. Undefined until SDL takes the track's
   * first PCM.
   */
  heard?: { frames: number; at: number };
  search: SearchData;
  /** The output devices, listed again whenever the OUTPUT page comes on screen. */
  outputs: OutputsData;
}

/** The data of a radio that plays nothing, has no stations yet and searched for nothing. */
export function idleData(): RadioData {
  return {
    version: 0,
    stations: [],
    status: "idle",
    queue: [],
    volume: 1,
    playedFrames: 0,
    levels: [],
    levelsFrom: 0,
    search: { query: "", errors: {}, results: [], playlists: [], songLimit: SONG_PAGE, playlistLimit: PLAYLIST_PAGE, loading: false },
    outputs: { devices: [], loading: false },
  };
}

/** Where the track is, as NOW PLAYING shows it (time and waveform): back to before its start. */
export function clearPosition(data: RadioData): void {
  data.playedFrames = 0;
  data.levels = [];
  data.levelsFrom = 0;
  data.heard = undefined;
}

/** What the parts of one radio share. */
export interface RadioCore {
  data: RadioData;
  /** `data` changed: a new version, drawn again when the radio is on screen. */
  changed(): void;
  /** The radio's YouTube client, made on first use, and the packages it was loaded with. */
  ytdl(): Promise<{ client: Ytdl; loaded: Packages }>;
}

/** Frames heard by `now` (Date.now()), as `heard` has it. */
export function heardFrames(heard: NonNullable<RadioData["heard"]>, now: number): number {
  return heard.frames + ((now - heard.at) * SAMPLE_RATE) / 1000;
}

export function messageOf(error: unknown): string {
  return sanitize(error instanceof Error ? error.message : String(error));
}
