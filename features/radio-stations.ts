/**
 * The stations, from pie-boy/radio.json in Pi's agent directory (stationsFile),
 * read again whenever the file changes. No file is the stations of
 * radio.default.json, not an error; adding or removing a station then makes the
 * file from them. RADIO adds a playlist found on SEARCH to radio.json and removes a
 * station from it by writing the file.
 */
import { accessSync, chmodSync, closeSync, constants, linkSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, unwatchFile, watchFile, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { messageOf, type Playlist, type RadioCore, type Station } from "./radio-data.ts";

/** The station list in Pi's agent directory. */
export function stationsFile(agentDir: string = getAgentDir()): string {
  return join(agentDir, "pie-boy", "radio.json");
}

/** The stations used while the station list does not exist: radio.default.json in this package. */
export function defaultStationsText(): string {
  return readFileSync(fileURLToPath(new URL("../radio.default.json", import.meta.url)), "utf8");
}

/** The text of the station list; undefined when the file does not exist (the default stations). Other errors are thrown. */
export function readStationsText(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * Write the station list, making its folder first. The text goes to a new file
 * beside the list (beside the file a link points to) and replaces the list only
 * once written, so a failed write leaves the list as it was. With `create`, the file
 * is expected not to exist and writing fails if it does, so that a list made meanwhile
 * (by chezmoi, say) is not overwritten by one edited from the default stations.
 */
export function writeStationsText(file: string, text: string, create: boolean): void {
  mkdirSync(dirname(file), { recursive: true });
  // For creation even a dangling symlink counts as an existing directory entry.
  const target = create ? file : realpathSync(file);
  // A list that cannot be written to is not replaced either; the new file keeps its mode.
  let mode: number | undefined;
  if (!create) {
    accessSync(target, constants.W_OK);
    mode = statSync(target).mode & 0o7777;
  }
  const temp = join(dirname(target), `.radio.${randomUUID()}.tmp`);
  let created = false;
  try {
    const fd = openSync(temp, "wx", mode);
    created = true;
    try {
      writeFileSync(fd, text);
      if (mode !== undefined && process.platform !== "win32") chmodSync(temp, mode);
    } finally {
      closeSync(fd);
    }
    if (create) linkSync(temp, target);
    else {
      renameSync(temp, target);
      created = false;
    }
  } finally {
    if (created) {
      try {
        unlinkSync(temp);
      } catch {
        // Left for the user to delete; the list itself is whole.
      }
    }
  }
}

/** The playback source, which distinct stations can share. */
export function stationKey(station: Station): string {
  return "playlist" in station ? `playlist:${station.playlist}` : `query:${station.query}`;
}

/** The entry selected in STATIONS (ADR 0005). */
export function stationId(station: Station): string {
  return JSON.stringify([stationKey(station), station.name]);
}

/**
 * The stations in radio.json, or why they cannot be used. Entries with the same source
 * and name are one station: only the first is kept (see firstOfEach).
 */
export function parseStations(text: string): Station[] {
  const entries = parseEntries(text);
  const first = firstOfEach(entries);
  return entries.filter((_, index) => first[index]);
}

/** Whether each station is the first with its source and name; the others are dropped. */
function firstOfEach(stations: readonly Station[]): boolean[] {
  const seen = new Set<string>();
  return stations.map((station) => {
    const id = stationId(station);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/**
 * `station` (from `before`) in `after`: the entry with its source and name, or the
 * station renamed when it was the only one on its source and still is (ADR 0005).
 * Otherwise another station on the same source may be all that is left of a removed
 * one, so there is none.
 */
function sameStation(station: Station, before: readonly Station[], after: readonly Station[]): Station | undefined {
  const key = stationKey(station);
  const kept = after.find((item) => stationKey(item) === key && item.name === station.name);
  if (kept) return kept;
  const onSource = (stations: readonly Station[]) => stations.filter((item) => stationKey(item) === key);
  const [was, ...othersBefore] = onSource(before);
  const [renamed, ...othersAfter] = onSource(after);
  return was?.name === station.name && othersBefore.length === 0 && renamed && othersAfter.length === 0 ? renamed : undefined;
}

/** The station of each entry of radio.json, in its order, or why one cannot be used. */
function parseEntries(text: string): Station[] {
  const parsed: unknown = JSON.parse(text);
  if (!Array.isArray(parsed)) throw new Error("expected an array of stations");
  return parsed.map((item: unknown, index): Station => {
    const where = `station ${index + 1}`;
    if (typeof item !== "object" || item === null) throw new Error(`${where}: expected an object`);
    const { name, query, playlist } = item as Record<string, unknown>;
    if (typeof name !== "string" || !name.trim()) throw new Error(`${where}: "name" must be a non-empty string`);
    const hasQuery = typeof query === "string" && query.trim() !== "";
    const hasPlaylist = typeof playlist === "string" && playlist.trim() !== "";
    if (hasQuery === hasPlaylist) throw new Error(`${where} (${name}): give either "query" or "playlist"`);
    return hasQuery ? { name, query: query as string } : { name, playlist: playlist as string };
  });
}

export interface StationList {
  /** Add a playlist to radio.json as a station. */
  addPlaylist(playlist: Playlist): void;
  /** Remove a station from radio.json. */
  removeStation(station: Station): void;
  /** Stop watching radio.json. */
  dispose(): void;
}

/**
 * Read radio.json into `data.stations` now and whenever it changes, until disposed.
 * When the station playing is removed from it, `halt` stops it.
 */
export function watchStations(core: RadioCore, halt: () => void): StationList {
  const { data, changed } = core;
  /** The station list this radio reads, edits and watches. */
  const file = stationsFile();

  const readStations = () => {
    let text: string;
    try {
      text = readStationsText(file) ?? defaultStationsText();
    } catch (error) {
      data.stationsError = `radio.json: ${messageOf(error)}`;
      changed();
      return;
    }
    const before = data.stations;
    try {
      data.stations = parseStations(text);
      data.stationsError = undefined;
    } catch (error) {
      // Keep the last list that could be used, so that saving a half-edited file
      // does not stop the music.
      data.stationsError = `radio.json: ${messageOf(error)}`;
      changed();
      return;
    }
    const source = data.source;
    if (source?.kind === "station") {
      const station = sameStation(source.station, before, data.stations);
      if (!station) {
        halt();
        return;
      }
      source.station = station;
    }
    changed();
  };

  /**
   * Change radio.json. `edit` gets the stations as the file has them now, not as
   * last read, both as parsed and as written (other fields kept), and changes the
   * written ones; it returns whether it changed them. A file that cannot be used is
   * left alone. The file is read again at once, without waiting for its watcher.
   * Returns whether the file is as `edit` wants it.
   */
  const editStations = (edit: (stations: Station[], items: unknown[]) => boolean): boolean => {
    try {
      const read = readStationsText(file);
      const text = read ?? defaultStationsText();
      // The entries as parseStations keeps them: a file written goes without the others.
      const entries = parseEntries(text);
      const first = firstOfEach(entries);
      const stations = entries.filter((_, index) => first[index]);
      const items = (JSON.parse(text) as unknown[]).filter((_, index) => first[index]);
      if (edit(stations, items)) writeStationsText(file, `${JSON.stringify(items, null, 2)}\n`, read === undefined);
      data.saveError = undefined;
    } catch (error) {
      data.saveError = `radio.json: ${messageOf(error)}`;
      changed();
      return false;
    }
    readStations();
    return true;
  };

  const onFileChange = () => readStations();
  readStations();
  watchFile(file, { interval: 1000, persistent: false }, onFileChange);

  return {
    addPlaylist: (playlist) => {
      const station: Station = { name: playlist.title.trim() || playlist.id, playlist: playlist.id };
      const saved = editStations((stations, items) => {
        if (stations.some((item) => stationKey(item) === stationKey(station))) return false;
        items.push(station);
        return true;
      });
      // The playlist playing is now a station: STATIONS shows it playing, and removing it stops it.
      const source = data.source;
      const added = data.stations.find((item) => stationKey(item) === stationKey(station));
      if (saved && added && source?.kind === "playlist" && source.playlist.id === playlist.id) {
        data.source = { kind: "station", station: added };
        changed();
      }
    },
    removeStation: (station) => {
      editStations((stations, items) => {
        // ADR 0005: a different name may belong to another station on the same source.
        const at = stations.findIndex((item) => stationId(item) === stationId(station));
        if (at < 0) return false;
        items.splice(at, 1);
        return true;
      });
    },
    dispose: () => unwatchFile(file, onFileChange),
  };
}
