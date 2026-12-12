/**
 * RADIO: YouTube Music played inside Pi's process, without yt-dlp or a player
 * program. ytdl-core fetches a track's audio (WebM with Opus), prism-media's
 * WebmDemuxer takes the Opus packets out of it, opus-decoder (libopus in
 * WebAssembly) turns each packet into PCM, and SDL (@kmamal/sdl) plays the PCM on an output device through
 * the audio driver SDL picks, which mixes and resamples it like any other program.
 *
 * The radio is made of these parts, each in its file:
 * - radio-stations.ts: the stations in pie-boy/radio.json, read, watched and edited.
 * - radio-player.ts: the source playing, its queue and the next track, the retries after errors.
 * - radio-track.ts: one track downloaded, decoded and queued on the device, and where it is heard.
 * - radio-output.ts: the output device, opened, picked and listed.
 * - radio-search.ts: the songs and playlists SEARCH finds.
 * - radio-packages.ts: the packages it plays with, and the tracks taken from YouTube.
 * - radio-data.ts: what RADIO shows (RadioData), and what the parts share.
 *
 * The process has one radio, which the pie-boy instance on screen shows. A session
 * switch (/new, /resume, /fork) hands it to the next session's instance, still
 * playing; /reload and quit end it, so that a reload starts its new code with a new
 * radio. A switch that fails after the shutdown brings no next instance: the radio
 * then plays on, shown by nobody. The next session to come on screen shows it,
 * still playing, unless that session comes from /reload, which ends it; the end of
 * the process ends it too. Playback also stops when it is stopped, and when the
 * station playing is removed from radio.json.
 *
 * The four packages (@distube/ytdl-core, opus-decoder, prism-media and @kmamal/sdl) are
 * loaded on first use, so that pie-boy's other tabs still load when they are missing
 * or fail to load (a failed npm install, a Node.js version they do not support);
 * RADIO then shows why. On Windows the native one, @kmamal/sdl, is loaded from a copy
 * (native-copy.ts).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { PieBoyState } from "../state/core.ts";
import type { FeatureEnv } from "./env.ts";
import { RADIO } from "../state/radio-lifetime.ts";
import {
  heardFrames,
  idleData,
  LEVEL_FRAMES,
  levelHistory,
  type OutputDevice,
  type Playlist,
  type RadioCore,
  type RadioData,
  SAMPLE_RATE,
  type Station,
  type Track,
} from "./radio-data.ts";
import { createOutput } from "./radio-output.ts";
import { youtube } from "./radio-packages.ts";
import { createPlayer } from "./radio-player.ts";
import { createSearch } from "./radio-search.ts";
import { stationKey, watchStations } from "./radio-stations.ts";

export {
  type OutputDevice,
  type OutputsData,
  type Playlist,
  type RadioData,
  type SearchData,
  type Source,
  type Station,
  SYSTEM_DEFAULT,
  type Track,
} from "./radio-data.ts";
export { retryWait } from "./radio-player.ts";
export { PLAYLIST_PAGE, SONG_PAGE } from "./radio-search.ts";
export { defaultStationsText, parseStations, readStationsText, stationKey, stationsFile, writeStationsText } from "./radio-stations.ts";

/**
 * The ids of NOW PLAYING (panels/radio.ts draws it and asks for its own redraws),
 * and of OUTPUT, which lists the devices again whenever it comes on screen.
 */
export const NOW_PLAYING_PANEL = "nowplaying";
export const RADIO_OUTPUT_PANEL = "radiooutput";

export interface RadioControl {
  data: RadioData;
  playStation(index: number): void;
  playSong(track: Track): void;
  playPlaylist(playlist: Playlist): void;
  /** Add a playlist to radio.json as a station. */
  addPlaylist(playlist: Playlist): void;
  /** Remove a station from radio.json. */
  removeStation(station: Station): void;
  stop(): void;
  next(): void;
  setVolume(volume: number): void;
  search(query: string): void;
  searchMore(kind: "song" | "playlist"): void;
  /** Whether the music plays on `device`, or will. */
  playsOn(device: OutputDevice): boolean;
  /** Play on `device` from now on, moving the track playing to it. */
  pickOutput(device: OutputDevice): void;
  /** List the output devices again; the OUTPUT page does so whenever it comes on screen. */
  listOutputs(): void;
  /**
   * Draw on `env`'s screen from now on, without the search and the save error of the
   * screen before; undefined draws nowhere, while one session gives way to the next.
   */
  show(env: FeatureEnv | undefined): void;
  /** Stop the sound, the search and the watching of radio.json, for good. */
  dispose(): void;
}

/**
 * The process's radio, from the first session on screen until /reload or quit.
 * Unlike the other features' data (see FeatureEnv), it outlives the pie-boy
 * instance that made it, so that a session switch does not stop the music. It is
 * kept on globalThis, not in a module variable, because the instance after a switch
 * may run these modules evaluated again: Pi evaluates an extension's modules again
 * whenever a session, a subagent's included, is made in another working directory
 * than the last one (core/extensions/loader.js, extensionCache).
 */

const shared = globalThis as { [RADIO]?: RadioControl };

/* ------------------------------------------------------------ for the panels */

/** The radio by the PieBoyState of the pie-boy instance that shows it (see FeatureEnv). */
const radios = new WeakMap<PieBoyState, RadioControl>();

const NONE: RadioData = Object.freeze(idleData());

export function radioData(state: PieBoyState): Readonly<RadioData> {
  return radios.get(state)?.data ?? NONE;
}

/*
 * A source plays from its start until it is stopped: while it tunes in, plays, and
 * after an error until it tries again. Enter on it stops it.
 */

/** Whether `station` is playing. */
export function playsStation(data: Readonly<RadioData>, station: Station): boolean {
  const source = data.source;
  return source?.kind === "station" && stationKey(source.station) === stationKey(station);
}

/** Whether the radio of `track` is playing. */
export function playsSong(data: Readonly<RadioData>, track: Track): boolean {
  const source = data.source;
  return source?.kind === "song" && source.seed.id === track.id;
}

/** Whether `playlist`, found on SEARCH, is playing. */
export function playsPlaylist(data: Readonly<RadioData>, playlist: Playlist): boolean {
  const source = data.source;
  return source?.kind === "playlist" && source.playlist.id === playlist.id;
}

/** Whether a station in radio.json plays `playlist`. */
export function isStation(data: Readonly<RadioData>, playlist: Playlist): boolean {
  return data.stations.some((station) => "playlist" in station && station.playlist === playlist.id);
}

/** Seconds of the current track played. */
export function playedSeconds(data: Readonly<RadioData>): number {
  return data.playedFrames / SAMPLE_RATE;
}

/**
 * The levels heard by `now` (Date.now()), up to a whole number of `stepLevels`
 * levels from the track's start, so that the waveform moves on by `stepLevels`
 * levels at a time. Past the levels kept (while the queue is dry) they are silent,
 * no more than levelHistory() of silence, as no more fits the waveform. And `nextAt`,
 * when the next step will have been heard (undefined until the track is heard).
 */
export function heardLevels(data: Readonly<RadioData>, now: number, stepLevels: number): { levels: readonly number[]; nextAt: number | undefined } {
  const heard = data.heard;
  if (!heard) return { levels: [], nextAt: undefined };
  const step = stepLevels * LEVEL_FRAMES;
  const shown = Math.floor(heardFrames(heard, now) / step) * step;
  const count = Math.max(0, Math.floor((shown - data.levelsFrom) / LEVEL_FRAMES));
  const kept = data.levels.slice(0, count);
  const silent = Math.min(count - kept.length, levelHistory());
  const levels = silent > 0 ? [...kept, ...Array.from({ length: silent }, () => 0)] : kept;
  return { levels, nextAt: heard.at + ((shown + step - heard.frames) * 1000) / SAMPLE_RATE };
}

/** Play a station, or stop it when it is the one playing. */
export function toggleStation(state: PieBoyState, index: number): void {
  const radio = radios.get(state);
  const station = radio?.data.stations[index];
  if (!radio || !station) return;
  if (playsStation(radio.data, station)) radio.stop();
  else radio.playStation(index);
}

/** Play the radio of a song, or stop it when it is the one playing. */
export function toggleSong(state: PieBoyState, track: Track): void {
  const radio = radios.get(state);
  if (!radio) return;
  if (playsSong(radio.data, track)) radio.stop();
  else radio.playSong(track);
}

/** Play a playlist found on SEARCH, or stop it when it is the one playing. */
export function togglePlaylist(state: PieBoyState, playlist: Playlist): void {
  const radio = radios.get(state);
  if (!radio) return;
  if (playsPlaylist(radio.data, playlist)) radio.stop();
  else radio.playPlaylist(playlist);
}

/** Add a playlist found on SEARCH to radio.json, unless a station plays it already. */
export function addPlaylist(state: PieBoyState, playlist: Playlist): void {
  radios.get(state)?.addPlaylist(playlist);
}

/** Remove the station at `index` of the list from radio.json. */
export function removeStation(state: PieBoyState, index: number): void {
  const radio = radios.get(state);
  const station = radio?.data.stations[index];
  if (radio && station) radio.removeStation(station);
}

export function nextTrack(state: PieBoyState): void {
  radios.get(state)?.next();
}

export function changeVolume(state: PieBoyState, delta: number): void {
  const radio = radios.get(state);
  if (radio) radio.setVolume(radio.data.volume + delta);
}

export function searchSongs(state: PieBoyState, query: string): void {
  radios.get(state)?.search(query);
}

/** Read twice as many of the songs or the playlists SEARCH found. */
export function searchMore(state: PieBoyState, kind: "song" | "playlist"): void {
  radios.get(state)?.searchMore(kind);
}

/** Whether the music plays on `device`, or will. */
export function playsOn(device: OutputDevice): boolean {
  return shared[RADIO]?.playsOn(device) ?? device.name === null;
}

/** Play on `device` from now on, moving the track playing to it. */
export function pickOutput(state: PieBoyState, device: OutputDevice): void {
  radios.get(state)?.pickOutput(device);
}

/** A new radio, idle, reading radio.json and watching it until it is disposed. Exported for the tests. */
/** `ytdl`: the YouTube client, loaded on first use; tests give another. */
export function createRadio(ytdl: RadioCore["ytdl"] = youtube()): RadioControl {
  /** The env of the pie-boy instance that shows the radio; undefined between two sessions and after dispose. */
  let env: FeatureEnv | undefined;
  const data = idleData();
  const core: RadioCore = {
    data,
    changed: () => {
      if (env) env.changed(data);
      else data.version++;
    },
    ytdl,
  };
  const output = createOutput(core);
  const player = createPlayer(core, output);
  const search = createSearch(core);
  const stations = watchStations(core, player.halt);

  return {
    data,
    playStation: player.playStation,
    playSong: player.playSong,
    playPlaylist: player.playPlaylist,
    addPlaylist: stations.addPlaylist,
    removeStation: stations.removeStation,
    stop: () => player.halt(),
    next: player.next,
    setVolume: player.setVolume,
    search: search.search,
    searchMore: search.more,
    playsOn: output.playsOn,
    pickOutput: (device) => {
      if (!output.pick(device)) return;
      player.moveOutput();
      core.changed();
    },
    listOutputs: output.list,
    show: (shownOn) => {
      env = shownOn;
      // The search box belongs to the screen (panels/radio.ts); what it searched for
      // goes with it, and so does why the last station added or removed could not be
      // saved: a new screen starts without them.
      search.clear();
      data.saveError = undefined;
      core.changed();
    },
    dispose: () => {
      // The screen first, so that stopping does not draw on a screen that is gone.
      env = undefined;
      stations.dispose();
      search.abort();
      player.halt();
    },
  };
}

/**
 * RADIO for one pie-boy instance. The instance on screen shows the process's radio
 * (see RADIO) from its session_start, making it when there is none. At its shutdown
 * a session switch hands the radio on, still playing, to the next session's
 * instance; /reload and quit dispose of it. A subagent's session never shows it, so
 * it never stops it either.
 */
export function setupRadio(pi: ExtensionAPI, env: FeatureEnv, ytdl?: RadioCore["ytdl"]): void {
  /** The radio this instance shows, from its session_start until its shutdown. */
  let radio: RadioControl | undefined;
  let outputShown = false;
  env.onShownChange(() => {
    const shown = env.shows(RADIO_OUTPUT_PANEL);
    if (shown && !outputShown) radio?.listOutputs();
    outputShown = shown;
  });

  pi.on("session_start", (event, ctx) => {
    // Only a session on screen has the RADIO tab.
    if (ctx.mode !== "tui" || !ctx.hasUI || radio) return;
    // A reload starts its new code with a new radio, even when a session switch that
    // failed after its shutdown left one behind, shown by nobody.
    if (event.reason === "reload") {
      shared[RADIO]?.dispose();
      delete shared[RADIO];
    }
    radio = shared[RADIO] ??= createRadio(ytdl);
    radios.set(env.state, radio);
    radio.show(env);
  });

  pi.on("session_shutdown", (event) => {
    if (!radio) return;
    radios.delete(env.state);
    if (event.reason === "new" || event.reason === "resume" || event.reason === "fork") radio.show(undefined);
    else {
      radio.dispose();
      delete shared[RADIO];
    }
    radio = undefined;
  });
}
