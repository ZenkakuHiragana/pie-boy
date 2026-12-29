/**
 * Keys described below are defaults; active bindings come from config.
 * RADIO's panels: STATIONS (the stations in radio.json), SEARCH (a search box and
 * the playlists and songs it found), OUTPUT (the output devices) and NOW PLAYING.
 * Enter on a station, a playlist or a song plays it, or stops it when it is
 * playing; Enter on a device plays on it. Pressing `d` twice on a station removes it from
 * radio.json, and `a` on a playlist adds it there. On every RADIO panel `n` skips
 * to the next song and `+` / `-` change the volume.
 *
 * The search box takes every key but ctrl+c while it is being typed into (see
 * ListControl.typing); Enter searches, Esc or Tab leaves it, and Alt+O leaves it
 * and gives the keys to the editor (shell/input.ts).
 */
import { Input, getKeybindings, sliceByColumn, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import {
  addPlaylist,
  changeVolume,
  heardLevels,
  isStation,
  NOW_PLAYING_PANEL,
  nextTrack,
  type OutputDevice,
  pickOutput,
  type Playlist,
  playedSeconds,
  playsOn,
  playsPlaylist,
  playsSong,
  playsStation,
  RADIO_OUTPUT_PANEL,
  type RadioData,
  radioData,
  removeStation,
  type SearchData,
  searchMore,
  searchSongs,
  type Station,
  stationKey,
  togglePlaylist,
  toggleSong,
  toggleStation,
  type Track,
} from "../features/radio.ts";
import { bindingText, panelKeys, type PieBoyAction } from "../keybindings.ts";
import { framed, type SizedView } from "../screen/frame.ts";
import { sanitize } from "../state/core.ts";
import { Lines } from "../screen/lines.ts";
import { noSignalLines } from "../screen/nosignal.ts";
import { bar, ListLines, Selection, spinner, withCursor } from "./common.ts";
import { type ListControl, type PanelEnv, registerPanel } from "./registry.ts";

/** The actions every RADIO panel reads (radioKey). */
const RADIO_ACTIONS: readonly PieBoyAction[] = ["pieBoy.radio.next", "pieBoy.radio.volumeUp", "pieBoy.radio.volumeDown"];

/** The keys every RADIO panel shares; returns whether the key was one. */
function radioKey(env: PanelEnv, data: string): boolean {
  if (panelKeys(env).matches(data, "pieBoy.radio.next")) nextTrack(env.state);
  else if (panelKeys(env).matches(data, "pieBoy.radio.volumeUp")) changeVolume(env.state, 0.1);
  else if (panelKeys(env).matches(data, "pieBoy.radio.volumeDown")) changeVolume(env.state, -0.1);
  else return false;
  return true;
}

/** A list selection that also takes the RADIO keys. */
class RadioSelection extends Selection {
  constructor(
    keys: () => readonly unknown[],
    onActivate: (index: number) => void,
    private readonly onKey: (data: string) => boolean,
  ) {
    super(keys, onActivate);
  }

  key(data: string): boolean {
    return this.onKey(data);
  }
}

/** `m:ss`. */
function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** Text at the left, `right` at the right edge of `width`; the left is cut to make room. */
function spread(left: string, right: string, width: number): string {
  const room = width - visibleWidth(right) - 1;
  if (room < 1) return truncateToWidth(left, width);
  const cut = truncateToWidth(left, room);
  return cut + " ".repeat(Math.max(1, width - visibleWidth(cut) - visibleWidth(right))) + right;
}

/* ------------------------------------------------------------ STATIONS */

function stationLabel(station: Station): string {
  return sanitize(station.name.replace(/\r\n|[\r\n\t]/g, " "));
}

function stationId(station: Station): string {
  return JSON.stringify([stationKey(station), station.name]);
}

registerPanel("stations", (env) => {
  // A rename can carry the cursor, but not a confirmation made under the old name.
  let armed: string | undefined;
  const selectedId = (index: number) => {
    const station = radioData(env.state).stations[index];
    return station && stationId(station);
  };
  const keys = stationKeys();
  class StationSelection extends RadioSelection {
    protected override select(index: number): void {
      super.select(index);
      // A move away and back can happen entirely between frames.
      if (armed !== selectedId(this.index)) armed = undefined;
    }
  }
  const selection = new StationSelection(
    () => keys(radioData(env.state).stations),
    (index) => toggleStation(env.state, index),
    (data) => {
      if (!panelKeys(env).matches(data, "pieBoy.radio.deleteStation")) {
        armed = undefined;
        return radioKey(env, data);
      }
      const index = selection.index;
      if (index < 0) return true;
      if (armed === selectedId(index)) {
        armed = undefined;
        removeStation(env.state, index);
      } else armed = selectedId(index);
      return true;
    },
  );
  const panel = framed(
    env.theme,
    () => {
      const key = bindingText(panelKeys(env), "pieBoy.radio.deleteStation");
      return `STATIONS${key ? `  ·  ${key.toUpperCase()} ×2: remove` : ""}`;
    },
    new ListLines(
      selection,
      (width) => {
        selection.reset();
        // Reloading the list can also change the selection without a move.
        if (armed !== selectedId(selection.index)) armed = undefined;
        return withCursor(env, selection, "stations", stationLines(env, selection, armed, width - 1));
      },
      () => [radioData(env.state).version, selection.selectedKey, env.focused("stations"), armed],
    ),
    "top",
    () => env.focused("stations"),
  );
  selection.scrollIn(panel.scroll);
  return { ...panel, list: selection };
}, { own: [...RADIO_ACTIONS, "pieBoy.radio.deleteStation"] });

/**
 * The keys of the stations, one object per station, kept while radio.json is read
 * again. A station is its source and its name, as removing one finds it (two stations
 * may share a source), and it keeps its key when it is renamed: of the stations of one
 * source, one that went and one that came are one station renamed (a station is its
 * source, as what plays is). Any other new station gets a new key, so that the selection
 * does not pass to an unrelated station. No two stations have the same
 * source and name (parseStations keeps one).
 */
function stationKeys(): (stations: readonly Station[]) => readonly object[] {
  /** By the id of each station (its source and name): its source and its key. */
  type Known = Map<string, { source: string; key: object }>;
  let last: { stations: readonly Station[]; known: Known; keys: readonly object[] } = { stations: [], known: new Map(), keys: [] };
  return (stations) => {
    if (stations === last.stations) return last.keys;
    const ids = new Set(stations.map(stationId));
    // By source: the keys of the stations that went, and the ids of those that came.
    const went = new Map<string, object[]>();
    for (const [id, { source, key }] of last.known) if (!ids.has(id)) went.set(source, [...(went.get(source) ?? []), key]);
    const came = new Map<string, Set<string>>();
    for (const id of ids) {
      const source = JSON.parse(id)[0] as string;
      if (!last.known.has(id)) came.set(source, (came.get(source) ?? new Set()).add(id));
    }
    const known: Known = new Map();
    for (const id of ids) {
      const source = JSON.parse(id)[0] as string;
      const gone = went.get(source);
      const renamed = came.get(source)?.has(id) && came.get(source)!.size === 1 && gone?.length === 1 ? gone[0] : undefined;
      known.set(id, { source, key: last.known.get(id)?.key ?? renamed ?? {} });
    }
    last = { stations, known, keys: stations.map((station) => known.get(stationId(station))!.key) };
    return last.keys;
  };
}

/** `armed`: the source and name of the station Delete was pressed on once, which says so. */
function stationLines(env: PanelEnv, selection: Selection, armed: string | undefined, width: number): string[] {
  const t = env.theme();
  const data = radioData(env.state);
  const lines: string[] = [];
  data.stations.forEach((station, index) => {
    selection.place(index, lines.length, 1);
    const on = playsStation(data, station);
    const label = stationLabel(station);
    const name = on ? `${t.fg("accent", "♪")} ${t.fg("accent", t.bold(label))}` : `  ${t.fg("text", label)}`;
    const place = on && data.position && data.position.index > 0 ? t.fg("muted", `${data.position.index} / ${data.position.total}`) : "";
    const armedHere = armed === stationId(station);
    if (!armedHere) lines.push(spread(name, place, width));
    else {
      // The note is kept on a narrow panel: the name gives way to it, and then it shortens.
      const key = bindingText(panelKeys(env), "pieBoy.radio.deleteStation").toUpperCase();
      const note = t.fg("error", `${key} AGAIN TO REMOVE`);
      if (visibleWidth(name) + visibleWidth(note) + 1 <= width) lines.push(spread(name, note, width));
      else lines.push(truncateToWidth(` ${t.fg("error", width > visibleWidth(note) ? `${key} AGAIN TO REMOVE` : `${key} AGAIN`)}`, width));
    }
  });
  if (!data.stations.length && !data.stationsError) lines.push(t.fg("dim", " -- no stations --"));
  if (data.stationsError) {
    lines.push("");
    const note = data.stations.length ? `${data.stationsError} (showing the last good list)` : data.stationsError;
    for (const line of wrapTextWithAnsi(note, Math.max(1, width - 2))) lines.push(` ${t.fg("error", line)}`);
  }
  saveErrorLines(env, width, lines);
  return lines;
}

/** Why the last station added or removed could not be saved, after a blank line. */
function saveErrorLines(env: PanelEnv, width: number, lines: string[]): void {
  const error = radioData(env.state).saveError;
  if (!error) return;
  lines.push("");
  for (const line of wrapTextWithAnsi(error, Math.max(1, width - 2))) lines.push(` ${env.theme().fg("error", line)}`);
}

/* ------------------------------------------------------------ SEARCH */

registerPanel("radiosearch", (env) => {
  const input = new Input({ prompt: "› " });
  let typing = false;
  /** Bumped on every key typed, so that the cached lines follow the cursor. */
  let typed = 0;
  const leave = () => {
    typing = false;
    input.focused = false;
  };
  input.onSubmit = (value) => {
    leave();
    searchSongs(env.state, value);
  };
  // Cancelling leaves the text as typed, so entering the box again continues it.

  const itemAt = (index: number): SearchItem | undefined => searchItems(radioData(env.state).search)[index];
  const selection = new RadioSelection(
    () =>
      searchItems(radioData(env.state).search).map((item) =>
        item.kind === "box"
          ? undefined
          : item.kind === "more"
            ? `more:${item.of}`
            : item.kind === "playlist"
              ? `playlist:${item.playlist.id}`
              : `song:${item.track.id}`,
      ),
    (index) => {
      const item = itemAt(index);
      if (item?.kind === "box") {
        env.focusPanel("radiosearch");
        typing = true;
        input.focused = true;
      } else if (item?.kind === "more") searchMore(env.state, item.of);
      else if (item?.kind === "playlist") togglePlaylist(env.state, item.playlist);
      else if (item?.kind === "song") toggleSong(env.state, item.track);
    },
    (data) => {
      if (!typing) {
        if (!panelKeys(env).matches(data, "pieBoy.radio.addPlaylist")) return radioKey(env, data);
        const item = itemAt(selection.index);
        if (item?.kind === "playlist") addPlaylist(env.state, item.playlist);
        return item?.kind === "playlist";
      }
      typed++;
      if (panelKeys(env).matches(data, "pieBoy.field.cancel")) leave();
      else input.handleInput(data);
      return true;
    },
  );
  const list: ListControl = Object.assign(selection, { typing: () => typing, cancel: leave });
  const panel = framed(
    env.theme,
    () => {
      const key = bindingText(panelKeys(env), "pieBoy.radio.addPlaylist");
      return `SEARCH${key ? `  ·  ${key}: add playlist` : ""}`;
    },
    new ListLines(
      selection,
      (width) => {
        selection.reset();
        return withCursor(env, selection, "radiosearch", searchLines(env, selection, input, typing, width - 1));
      },
      () => [radioData(env.state).version, selection.selectedKey, env.focused("radiosearch"), typing, typed, (radioData(env.state).search.loading || radioData(env.state).search.loadingMore !== undefined) && env.every(120)],
      // The search box's line carries the cursor marker, which clipping must not cut.
      true,
    ),
    "top",
    () => env.focused("radiosearch"),
  );
  selection.scrollIn(panel.scroll);
  return { ...panel, list };
}, { own: [...RADIO_ACTIONS, "pieBoy.radio.addPlaylist"], field: ["pieBoy.field.cancel"] });

function searchLines(env: PanelEnv, selection: Selection, input: Input, typing: boolean, width: number): string[] {
  const t = env.theme();
  const data = radioData(env.state);
  const search = data.search;
  const lines: string[] = [];
  if (typing && env.focused("radiosearch")) {
    const inner = Math.max(1, width - 4);
    const [field = ""] = input.render(inner);
    selection.place(0, 0, 4);
    lines.push(` ${t.fg("border", `┌${"─".repeat(inner)}┐`)}`);
    lines.push(` ${t.fg("border", "│")}${field}${" ".repeat(Math.max(0, inner - visibleWidth(field)))}${t.fg("border", "│")}`);
    lines.push(` ${t.fg("border", `└${"─".repeat(inner)}┘`)}`);
    const submit = getKeybindings().getKeys("tui.input.submit").join("/");
    const cancel = bindingText(panelKeys(env), "pieBoy.field.cancel");
    const hints = [submit && `${submit.toUpperCase()} search`, cancel && `${cancel.toUpperCase()} cancel`].filter(Boolean).join("   ");
    if (hints) lines.push(truncateToWidth(`   ${t.fg("dim", hints)}`, width));
  } else {
    selection.place(0, 0, 1);
    const value = typing ? input.getValue() : search.query;
    const text = value ? t.fg("text", value) : t.fg("dim", "search YouTube");
    lines.push(truncateToWidth(` ${t.fg("accent", "›")} ${text}`, width));
  }
  saveErrorLines(env, width, lines);
  lines.push(t.fg("borderMuted", ` ${"─".repeat(Math.max(0, width - 2))}`));
  if (search.loading) lines.push(` ${t.fg("warning", spinner(env.every(120)))} ${t.fg("muted", "searching…")}`);
  else if (search.errors.song !== undefined || search.errors.playlist !== undefined) {
    for (const kind of ["song", "playlist"] as const) {
      const error = search.errors[kind];
      if (error === undefined) continue;
      const label = kind === "song" ? "SONGS" : "PLAYLISTS";
      for (const line of wrapTextWithAnsi(`${label}: ${error}`, Math.max(1, width - 2))) lines.push(` ${t.fg("error", line)}`);
    }
  } else if (search.query && !search.results.length && !search.playlists.length) lines.push(t.fg("dim", " -- nothing found --"));
  // The playlists, then the songs, each kind under its heading, and a row that reads more of it.
  let heading: string | undefined;
  searchItems(search).forEach((item, index) => {
    if (item.kind === "box") return;
    if (item.kind === "more") {
      selection.place(index, lines.length, 1);
      const what = item.of === "playlist" ? "playlists" : "songs";
      lines.push(
        search.loadingMore === item.of
          ? `  ${t.fg("warning", spinner(env.every(120)))} ${t.fg("muted", `reading more ${what}…`)}`
          : `  ${t.fg("accent", "▸")} ${t.fg("muted", `more ${what}`)}`,
      );
      return;
    }
    const label = item.kind === "playlist" ? "PLAYLISTS" : "SONGS";
    if (label !== heading) {
      heading = label;
      lines.push(` ${t.fg("dim", label)}`);
    }
    selection.place(index, lines.length, 2);
    if (item.kind === "playlist") {
      const { playlist } = item;
      const on = playsPlaylist(data, playlist);
      const title = on ? `${t.fg("accent", "♪")} ${t.fg("accent", t.bold(playlist.title))}` : `  ${t.fg("text", playlist.title)}`;
      lines.push(truncateToWidth(title, width));
      const count = playlist.count === undefined ? "" : `${playlist.count} songs`;
      const right = isStation(data, playlist) ? `${t.fg("success", "STATION")}${count && t.fg("dim", `  ${count}`)}` : t.fg("dim", count);
      lines.push(spread(`  ${t.fg("muted", playlist.author)}`, right, width));
    } else {
      const { track } = item;
      const on = playsSong(data, track);
      const title = on ? `${t.fg("accent", "♪")} ${t.fg("accent", t.bold(track.title))}` : `  ${t.fg("text", track.title)}`;
      lines.push(truncateToWidth(title, width));
      lines.push(spread(`  ${t.fg("muted", track.artist)}`, t.fg("dim", track.seconds === undefined ? "" : clock(track.seconds)), width));
    }
  });
  return lines;
}

/** An item of the SEARCH list; its index in searchItems is its index in the selection. */
type SearchItem = { kind: "box" } | { kind: "playlist"; playlist: Playlist } | { kind: "song"; track: Track } | { kind: "more"; of: "playlist" | "song" };

/**
 * The SEARCH list in order: the search box, then the playlists, then the songs; after a
 * kind that found as many as were asked for, a row that reads more of it.
 */
function searchItems(search: SearchData): SearchItem[] {
  const items: SearchItem[] = [{ kind: "box" }];
  for (const playlist of search.playlists) items.push({ kind: "playlist", playlist });
  if (search.playlists.length && search.playlists.length >= search.playlistLimit) items.push({ kind: "more", of: "playlist" });
  for (const track of search.results) items.push({ kind: "song", track });
  if (search.results.length && search.results.length >= search.songLimit) items.push({ kind: "more", of: "song" });
  return items;
}

/* ------------------------------------------------------------ OUTPUT */

registerPanel(RADIO_OUTPUT_PANEL, (env) => {
  const selection = new RadioSelection(
    () => radioData(env.state).outputs.devices.map((device) => device.name),
    (index) => {
      const device = radioData(env.state).outputs.devices[index];
      if (device) pickOutput(env.state, device);
    },
    (data) => radioKey(env, data),
  );
  const panel = framed(
    env.theme,
    () => "OUTPUT",
    new ListLines(
      selection,
      (width) => {
        selection.reset();
        return withCursor(env, selection, RADIO_OUTPUT_PANEL, outputLines(env, selection, width - 1));
      },
      // The tick only while the spinner turns.
      () => {
        const data = radioData(env.state);
        return [data.version, data.outputs.loading && !data.outputs.devices.length && env.every(120), selection.selectedKey, env.focused(RADIO_OUTPUT_PANEL)];
      },
    ),
    "top",
    () => env.focused(RADIO_OUTPUT_PANEL),
  );
  selection.scrollIn(panel.scroll);
  return { ...panel, list: selection };
}, { own: RADIO_ACTIONS });

/**
 * A name like "Endpoint (Adapter)" (as WASAPI gives them) shows the adapter on the
 * second line; SYSTEM DEFAULT says there what it is.
 */
function deviceName(device: OutputDevice): [string, string] {
  if (device.name === null) return [device.label, "the device the system uses"];
  const match = /^(.*\S) \((.+)\)$/.exec(device.label);
  return match ? [match[1]!, match[2]!] : [device.label, ""];
}

function outputLines(env: PanelEnv, selection: Selection, width: number): string[] {
  const t = env.theme();
  const outputs = radioData(env.state).outputs;
  const lines: string[] = [];
  outputs.devices.forEach((device, index) => {
    selection.place(index, lines.length, 2);
    const [name, adapter] = deviceName(device);
    const on = playsOn(device);
    const title = on ? `${t.fg("accent", "♪")} ${t.fg("accent", t.bold(name))}` : `  ${t.fg("text", name)}`;
    lines.push(truncateToWidth(title, width));
    lines.push(truncateToWidth(`  ${t.fg("dim", adapter)}`, width));
  });
  if (outputs.loading && !outputs.devices.length) lines.push(` ${t.fg("warning", spinner(env.every(120)))} ${t.fg("muted", "listing devices…")}`);
  else if (!outputs.devices.length && !outputs.error) lines.push(t.fg("dim", " -- no output devices --"));
  if (outputs.error) {
    if (lines.length) lines.push("");
    for (const line of wrapTextWithAnsi(outputs.error, Math.max(1, width - 2))) lines.push(` ${t.fg("error", line)}`);
  }
  return lines;
}

/* ------------------------------------------------------------ NOW PLAYING */

registerPanel(NOW_PLAYING_PANEL, (env) => {
  let view: SizedView | undefined;
  const panel = framed(
    env.theme,
    () => "NOW PLAYING",
    // nowPlayingLines fits its lines to the width itself. No key: the waveform moves
    // on without the radio's version changing.
    new Lines(
      (width) => {
        const height = Math.max(1, view?.viewportHeight ?? 1);
        return nowPlayingLines(env, width, height);
      },
      undefined,
      true,
    ),
    { sized: env.tui },
    () => env.focused(NOW_PLAYING_PANEL),
  );
  view = panel.scroll as SizedView;
  // Nothing to select or scroll: the panel is drawn to its height. It takes the RADIO keys.
  const list: ListControl = {
    move: () => {},
    scroll: () => {},
    toStart: () => {},
    toEnd: () => {},
    activate: () => {},
    key: (data) => radioKey(env, data),
  };
  // It plays what another panel chose: the keys start there.
  return { ...panel, list, start: false };
}, { own: RADIO_ACTIONS });

/** The station or song the music comes from. */
function sourceLabel(data: Readonly<RadioData>): string {
  const source = data.source;
  if (!source) return "";
  if (source.kind === "song") return `RADIO: ${source.seed.title}`;
  if (source.kind === "playlist") return source.playlist.title;
  return stationLabel(source.station);
}

/** Braille dots of one column of a cell, top to bottom. */
const LEFT_DOTS = [0x01, 0x02, 0x04, 0x40];
const RIGHT_DOTS = [0x08, 0x10, 0x20, 0x80];

/**
 * `rows` rows of braille: the levels given, newest at the right, drawn above and
 * below a middle line. Each cell holds two levels.
 */
function waveform(levels: readonly number[], cells: number, rows: number): string[] {
  const points = cells * 2;
  const recent = levels.slice(-points);
  const padded = [...Array.from({ length: points - recent.length }, () => 0), ...recent];
  /** Dot rows above (and below) the middle line. */
  const half = rows * 2;
  const out = Array.from({ length: rows }, () => [] as string[]);
  for (let cell = 0; cell < cells; cell++) {
    const bits = Array.from({ length: rows }, () => 0);
    for (const [side, dots] of [
      [0, LEFT_DOTS],
      [1, RIGHT_DOTS],
    ] as const) {
      // Music sits around 0.05 to 0.3 RMS; the square root spreads it over the dot rows.
      const reach = Math.min(half, Math.round(Math.sqrt(padded[cell * 2 + side]!) * 1.125 * half));
      // The middle line is dot rows half - 1 and half.
      const from = half - 1 - Math.max(0, reach - 1);
      const to = half + Math.max(0, reach - 1);
      for (let row = from; row <= to; row++) bits[Math.floor(row / 4)]! |= dots[row % 4]!;
    }
    bits.forEach((value, row) => out[row]!.push(String.fromCharCode(0x2800 + value)));
  }
  return out.map((row) => row.join(""));
}

/** A wait as the error line tells it: seconds, then minutes and seconds. */
function timeLeft(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

function nowPlayingLines(env: PanelEnv, width: number, height: number): string[] {
  const data = radioData(env.state);
  if (data.status === "error") {
    // Which track failed, when one did: the reason alone often does not say.
    const error = data.track ? `${data.track.title}: ${data.error ?? ""}` : (data.error ?? "");
    // NO SIGNAL moves (env.every), so the time left is drawn again as it goes down.
    env.every(120);
    const reason = data.retryAt === undefined ? error : `${error} (trying again in ${timeLeft(data.retryAt - Date.now())})`;
    return noSignalLines(env.theme, "NO SIGNAL", width, height, reason).map((line) => truncateToWidth(line, width));
  }
  const lines = playerLines(env, data, width, height);
  // The RADIO keys on the bottom row, when there is a row to spare.
  const hint = height >= lines.length + 2;
  const room = hint ? height - 1 : height;
  const above = Math.max(0, Math.floor((room - lines.length) / 2));
  const body = [...Array.from({ length: above }, () => ""), ...lines];
  if (hint) body.push(...Array.from({ length: Math.max(0, room - body.length) }, () => ""), truncateToWidth(keyHints(env), width));
  return body;
}

/**
 * The keys every RADIO panel takes, as the bottom row of NOW PLAYING shows them.
 * Enter is left out: what it does depends on the page (play or stop, pick a device).
 */
function keyHints(env: PanelEnv): string {
  const t = env.theme();
  const key = (keys: string, what: string) => `${t.fg("accent", keys)} ${t.fg("dim", what)}`;
  const keys = panelKeys(env);
  const parts = [
    [bindingText(keys, "pieBoy.radio.next"), "next"],
    [bindingText(keys, "pieBoy.radio.volumeUp"), "volume up"],
    [bindingText(keys, "pieBoy.radio.volumeDown"), "volume down"],
  ].filter(([binding]) => binding).map(([binding, what]) => key(binding!, what!));
  return parts.length ? `   ${parts.join(t.fg("dim", " · "))}` : "";
}

/** Rows NOW PLAYING has besides the waveform while a track plays, with the key row and the blank row above it. */
const PLAYER_ROWS = 10;
/** Cells the waveform moves on by at each redraw NOW PLAYING asks for while a track plays; a cell is two levels, 40 ms. */
const WAVE_STEP_CELLS = 2;

/** The player's rows, each no wider than `width`. */
function playerLines(env: PanelEnv, data: Readonly<RadioData>, width: number, height: number): string[] {
  const t = env.theme();
  const indent = "   ";
  const inner = Math.max(10, width - indent.length * 2);
  const fit = (line: string) => truncateToWidth(line, width);
  // About a third of the panel, as far as the other rows leave room; never under two rows.
  const rows = Math.max(2, Math.min(Math.round(height / 3), height - PLAYER_ROWS));
  let levels: readonly number[] = [];
  if (data.status === "playing") {
    const heardNow = heardLevels(data, env.now(), WAVE_STEP_CELLS * 2);
    levels = heardNow.levels;
    // Drawn again when the next step is heard, so that each redraw moves it on by
    // one step; 2 ms after, as a timer may fire a little early.
    if (heardNow.nextAt !== undefined) env.redrawAt(heardNow.nextAt + 2);
  }
  // A row of braille is slow to measure: a waveform row is indent + inner wide, as
  // it is made, and is cut only when the width is narrower.
  const fits = indent.length + inner <= width;
  const wave = waveform(levels, inner - 2, rows).map((row) => {
    const line = `${indent}${t.fg("borderMuted", "┊")}${t.fg("accent", row)}${t.fg("borderMuted", "┊")}`;
    return fits ? line : fit(line);
  });
  const track = data.track;
  if (data.status === "idle" || !data.source) {
    const activate = bindingText(panelKeys(env), "pieBoy.panel.activate");
    const hint = activate ? `${activate.toUpperCase()} OR CLICK A STATION TO TUNE IN` : "CLICK A STATION TO TUNE IN";
    return [...wave, "", fit(" ".repeat(Math.max(0, Math.floor((width - hint.length) / 2))) + t.fg("muted", hint))];
  }
  const lines: string[] = [];
  if (data.status === "tuning" || !track) {
    lines.push(fit(`${indent}${t.fg("warning", spinner(env.every(120)))} ${t.fg("warning", t.bold("TUNING…"))}`));
    lines.push(fit(`${indent}${t.fg("muted", track ? `${track.title} — ${track.artist}` : sourceLabel(data))}`));
    lines.push("", ...wave);
    return lines;
  }
  lines.push(fit(`${indent}${t.fg("accent", t.bold(track.title))}`));
  lines.push(fit(`${indent}${t.fg("muted", track.artist)}`));
  lines.push("", ...wave, "");
  const elapsed = playedSeconds(data);
  const total = track.seconds;
  const time = total === undefined ? clock(elapsed) : `${clock(elapsed)} / ${clock(total)}`;
  const barWidth = Math.max(4, inner - visibleWidth(time) - 3);
  lines.push(fit(`${indent}${bar(t, total ? elapsed / total : 0, barWidth)}   ${t.fg("muted", time)}`));
  const volume = `${t.fg("muted", "VOL")} ${bar(t, data.volume, 10)} ${t.fg("muted", String(Math.round(data.volume * 100)))}`;
  const source = sourceLabel(data);
  const room = inner - visibleWidth(volume) - 1;
  let label = source;
  if (visibleWidth(source) > room) {
    const suffixWidth = Math.max(0, room - 3);
    label = ".".repeat(Math.max(0, Math.min(3, room))) + sliceByColumn(source, visibleWidth(source) - suffixWidth, suffixWidth);
  }
  const volumeLine = room > 0 && label ? spread(volume, t.fg("accent", label), inner) : volume;
  lines.push(fit(`${indent}${volumeLine}`));
  const next = data.queue[0];
  if (next) lines.push("", fit(`${indent}${t.fg("dim", "NEXT")}  ${t.fg("muted", `${next.title} — ${next.artist}`)}`));
  return lines;
}
