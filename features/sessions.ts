/**
 * MAP › SESSIONS: the sessions of this project.
 *
 * The list is read from the session files themselves, not through
 * SessionManager.list(), which parses every line of every file to count the messages
 * (seconds for a few hundred megabytes). Which files are in the list, and in what
 * order, comes from each file's header (its first valid line) and stat; a title is read
 * only for a session on screen (wantTitles), as reading it goes through the whole
 * file: a megabyte at a time, parsing only the lines up to the first user message and
 * after it only lines that hold the type of a /name entry, found by searching the
 * bytes, since only the latest name can change the title then. What is read of a file whose size and
 * time did not change is not read again. The format is Pi's docs/session-format.md.
 *
 * The folder is the one /resume lists as the current folder: the session manager's,
 * and only the sessions of this directory when it is not the directory's own folder.
 *
 * A read of the list starts only when the SESSIONS panel is drawn and the list is
 * stale: when shown, and again after the session changes, it is named, or
 * the agent finishes a run; once started, it runs to its end, and the list changes at
 * its end. Files are read several at a time.
 *
 * Opening a session switches pi to it. switchSession() is only on the context a
 * command receives, not on the one a panel or shortcut gets, so the panel sends the
 * command `/pie-boy-session <path>` through sendUserMessage(); pi runs an extension command
 * before anything reaches the model.
 */

import type { Stats } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { TextContent, UserMessage } from "@earendil-works/pi-ai";
import {
  type ExtensionAPI,
  type ExtensionContext,
  getAgentDir,
  type SessionHeader,
  type SessionInfoEntry,
  type SessionMessageEntry,
} from "@earendil-works/pi-coding-agent";
import { type PieBoyState, sanitize } from "../state/core.ts";
import type { FeatureEnv } from "./env.ts";

/** One session as the panel shows it. */
export interface SessionItem {
  path: string;
  /** The session's name (from /name, --name or an extension), else the start of the first message; undefined until it is read. */
  title?: string;
  /** When the file was last written. */
  modified: Date;
  /** The file's size in bytes. */
  size: number;
  /** The session was forked from another one. */
  forked: boolean;
  /** The session pi is in now. */
  active: boolean;
  /** Why the title could not be read. */
  unreadable?: string;
}

/** Name of the command that switches to a session. */
const COMMAND = "pie-boy-session";
/** Bytes read from a file at a time for its header. */
const HEADER_CHUNK = 4096;
/** Files read at the same time. */
const PARALLEL_READS = 10;
/** Bytes read from a file at a time. */
const READ_CHUNK = 1024 * 1024;
/** The type of the header, the first line of a session file. */
const HEADER_ENTRY: SessionHeader["type"] = "session";
/** The type of a message entry. */
const MESSAGE_ENTRY: SessionMessageEntry["type"] = "message";
/** The type of a /name entry. */
const NAME_ENTRY: SessionInfoEntry["type"] = "session_info";
/**
 * NAME_ENTRY as a JSON string, as the file holds it. The same characters inside a
 * message text are written with escaped quotes, so they do not match; a text that is
 * exactly this word does, and readLines parses such a line and passes it over.
 */
const NAME_BYTES = Buffer.from(JSON.stringify(NAME_ENTRY));
const NEWLINE = 0x0a;

interface SessionList {
  sessions: SessionItem[];
  /**
   * Changes whenever `sessions`, `loading` or `error` changes, except when a read
   * starts: the panel starts it while it draws, and draws that state itself.
   */
  version: number;
  loading: boolean;
  /** The list no longer matches the sessions on disk. */
  stale: boolean;
  error?: string;
}

/** What the header of a session file tells. */
interface Header {
  cwd: string;
  forked: boolean;
}

/** What the lines of a session file read so far tell. */
interface LineState {
  /**
   * From the first valid line: undefined while there is none, null when it is not a
   * session header (the file is not a session).
   */
  header?: Header | null;
  /**
   * The first line that is not blank of the first user message that has text (a
   * space when it has only blank lines); empty until there is one.
   */
  firstLine: string;
  /** The latest session name; undefined when none or cleared. */
  name?: string;
}

/** What was read of a file at a size and time: its header (null or undefined when it is not a session), and its title once read. */
interface ScannedFile {
  size: number;
  mtimeMs: number;
  header: Header | null | undefined;
  title?: string;
  /** Why the title could not be read; it is not read again until the file changes. */
  unreadable?: string;
}

interface SessionFeature {
  pi: ExtensionAPI;
  env: FeatureEnv;
  data: SessionList;
  /** The files the last finished read found, by path. */
  files: Map<string, ScannedFile>;
  /** The paths whose titles are wanted, in order. */
  titleQueue: string[];
  /** The paths in titleQueue or being read, so that a title is read once at a time. */
  titlesWanted: Set<string>;
  titlesReading: number;
}

/** Each pie-boy instance's sessions, by its PieBoyState (see FeatureEnv). */
const features = new WeakMap<PieBoyState, SessionFeature>();

/** Before setupSessions: nothing read. Never changed. */
const NONE: Readonly<SessionList> = Object.freeze({ sessions: [], version: 0, loading: false, stale: false });

/** The sessions read so far. */
export function sessions(state: PieBoyState): Readonly<SessionList> {
  return features.get(state)?.data ?? NONE;
}

/**
 * Read the list again when it is stale. Called while the panel is drawn, so the sessions
 * are only read while someone looks at them.
 */
export function refreshSessions(state: PieBoyState): void {
  const feature = features.get(state);
  if (!feature) return;
  const { data, env } = feature;
  if (!data.stale || data.loading) return;
  const ctx = env.context();
  if (!ctx) return;
  // No version change here: the panel calling this is drawing already and shows the
  // loading state itself. The changes as files are read draw the result.
  data.loading = true;
  data.stale = false;
  data.error = undefined;
  readSessions(feature, ctx.sessionManager)
    .catch((error: unknown) => {
      // The message may hold the folder's path, which can hold any character.
      data.error = sanitize(error instanceof Error ? error.message : String(error));
    })
    .finally(() => {
      data.loading = false;
      env.changed(data);
    });
}

/** Read the session folder into `data.sessions`: the header of each file not read before at its size and time; titles as known so far. */
async function readSessions(feature: SessionFeature, manager: ExtensionContext["sessionManager"]): Promise<void> {
  const { data } = feature;
  const cwd = manager.getCwd();
  // As /resume lists the current folder (SessionManager.list): with no folder
  // (--no-session) the default one, and in a folder other than the directory's own,
  // only the sessions of this directory.
  const dir = resolve(manager.getSessionDir() || defaultSessionDir(cwd));
  const onlyCwd = samePath(dir, defaultSessionDir(cwd)) ? undefined : cwd;
  const current = manager.getSessionFile();

  let names: string[];
  try {
    names = (await readdir(dir)).filter((name) => name.endsWith(".jsonl"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    names = [];
  }
  const found = await Promise.all(
    names.map((name) => {
      const path = join(dir, name);
      return stat(path).then(
        (stats) => ({ path, stats }),
        () => undefined,
      );
    }),
  );
  const isCurrent = (path: string): boolean => current !== undefined && samePath(path, current);
  const wanted = (header: Header): boolean => onlyCwd === undefined || (header.cwd !== "" && samePath(header.cwd, onlyCwd));
  const files = found.filter((file) => file !== undefined);
  // The session in progress first, then the most recently touched.
  const rank = (path: string): number => (isCurrent(path) ? Number.POSITIVE_INFINITY : 0);
  files.sort((a, b) => rank(b.path) - rank(a.path) || b.stats.mtimeMs - a.stats.mtimeMs);

  /** The files read, by path. A file that could not be read is left out. */
  const results = new Map<string, ScannedFile>();
  let next = 0;
  const reader = async (): Promise<void> => {
    while (next < files.length) {
      const { path, stats } = files[next++]!;
      const old = feature.files.get(path);
      const file =
        old && old.size === stats.size && old.mtimeMs === stats.mtimeMs
          ? old
          : await readHeader(path, stats).catch(() => undefined);
      if (file) results.set(path, file);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL_READS }, reader));

  feature.files = results;
  const items: SessionItem[] = [];
  for (const { path } of files) {
    const file = results.get(path);
    if (!file?.header || !wanted(file.header)) continue;
    items.push({
      path,
      title: file.title,
      unreadable: file.unreadable,
      modified: new Date(file.mtimeMs),
      size: file.size,
      forked: file.header.forked,
      // getSessionFile() may be relative, or differ in case on Windows.
      active: isCurrent(path),
    });
  }
  data.sessions = items;
}

/** A session file's header: its first valid line, read a few kilobytes at a time. */
async function readHeader(path: string, stats: Stats): Promise<ScannedFile> {
  const state: LineState = { firstLine: "" };
  await readFileLines(path, stats.size, HEADER_CHUNK, state, true);
  return { size: stats.size, mtimeMs: stats.mtimeMs, header: state.header };
}

/**
 * Read the titles of these sessions, those not read yet, a few files at a time; the
 * panel asks for the sessions on screen. Each title read, or found unreadable, changes the list.
 */
export function wantTitles(state: PieBoyState, items: readonly SessionItem[]): void {
  const feature = features.get(state);
  if (!feature) return;
  for (const item of items) {
    if (item.title === undefined && !item.unreadable && !feature.titlesWanted.has(item.path)) {
      feature.titlesWanted.add(item.path);
      feature.titleQueue.push(item.path);
    }
  }
  while (feature.titlesReading < PARALLEL_READS && feature.titleQueue.length) {
    feature.titlesReading++;
    void readTitles(feature).finally(() => feature.titlesReading--);
  }
}

async function readTitles(feature: SessionFeature): Promise<void> {
  for (let path = feature.titleQueue.shift(); path !== undefined; path = feature.titleQueue.shift()) {
    try {
      await readTitleOf(feature, path);
    } finally {
      feature.titlesWanted.delete(path);
    }
  }
}

/** Read one session's title into what was read of its file, and into the list. */
async function readTitleOf(feature: SessionFeature, path: string): Promise<void> {
  const { data, env } = feature;
  const file = feature.files.get(path);
  if (!file || file.title !== undefined || file.unreadable !== undefined) return;
  // The size read is that of the list, so that the list reads it again once it changed.
  const title = await readTitle(path, file.size).catch((error: unknown) => {
    file.unreadable = sanitize(error instanceof Error ? error.message : String(error));
    return undefined;
  });
  // A rescan can replace a file at the same path during the read. Let
  // the next frame request the new title instead of publishing the old one.
  if (feature.files.get(path) !== file) {
    env.changed(data);
    return;
  }
  if (title !== undefined) file.title = title;
  const index = data.sessions.findIndex((session) => session.path === path);
  if (index >= 0) data.sessions = data.sessions.with(index, { ...data.sessions[index]!, title, unreadable: file.unreadable });
  env.changed(data);
}

/** A session's title: its name, else the start of its first message. */
async function readTitle(path: string, size: number): Promise<string> {
  const state: LineState = { firstLine: "" };
  await readFileLines(path, size, READ_CHUNK, state, false);
  // "(no messages)" is what SessionManager.list gave as the first message of such a session.
  return titleOf(state.name, state.firstLine || "(no messages)");
}

/**
 * Read a session file's lines up to `size` into `state` (readLines), `chunkSize`
 * bytes at a time: the complete lines of each piece are read before the next piece, so
 * only a piece and a line not yet complete are held. With `headerOnly` reading stops
 * at the header, otherwise once the file is found not to be a session. A last line
 * without its newline is still being written (Pi ends each line with one) and is not read.
 */
async function readFileLines(path: string, size: number, chunkSize: number, state: LineState, headerOnly: boolean): Promise<void> {
  const done = (): boolean => (headerOnly ? state.header !== undefined : state.header === null);
  let position = 0;
  /** The bytes read after the last newline: a line not yet complete. */
  let pending: Buffer[] = [];
  const handle = await open(path, "r");
  try {
    const chunk = Buffer.allocUnsafe(Math.min(chunkSize, Math.max(1, size)));
    while (position < size && !done()) {
      const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, size - position), position);
      if (bytesRead === 0) break;
      position += bytesRead;
      const piece = chunk.subarray(0, bytesRead);
      const newline = piece.lastIndexOf(NEWLINE);
      // Copied, since `chunk` is read into again.
      if (newline < 0) {
        pending.push(Buffer.from(piece));
        continue;
      }
      const complete = piece.subarray(0, newline + 1);
      readLines(state, pending.length ? Buffer.concat([...pending, complete]) : complete, headerOnly);
      pending = [Buffer.from(piece.subarray(newline + 1))];
    }
  } finally {
    await handle.close();
  }
}

/**
 * Add what lines tell to `state`: invalid lines are skipped, and the first valid one
 * must be the header. Lines are parsed one by one
 * only until the first user message; after it only the latest /name can change, so
 * the rest is searched from the end for lines holding NAME_BYTES (see there for what
 * this misses). With `headerOnly`, only until the header.
 */
function readLines(state: LineState, bytes: Buffer, headerOnly = false): void {
  let position = 0;
  while (position < bytes.length && (state.header === undefined || (!headerOnly && state.header && !state.firstLine))) {
    const lineEnd = endOfLine(bytes, position);
    const entry = parseLine(bytes.subarray(position, lineEnd));
    position = lineEnd + 1;
    if (!entry) continue;
    // The fields are read as Pi's types name them, but checked: the file may hold anything.
    if (state.header === undefined) {
      const header = entry as Partial<SessionHeader>;
      state.header =
        header.type === HEADER_ENTRY
          ? { cwd: typeof header.cwd === "string" ? header.cwd : "", forked: Boolean(header.parentSession) }
          : null;
    } else if (entry.type === NAME_ENTRY) {
      state.name = nameOf(entry);
    } else if (entry.type === MESSAGE_ENTRY) {
      state.firstLine = firstLineOf(userText((entry as Partial<SessionMessageEntry>).message));
    }
  }
  if (!state.header || headerOnly) return;
  const rest = bytes.subarray(position);
  let from = rest.length;
  while (from > 0) {
    const at = rest.lastIndexOf(NAME_BYTES, from - 1);
    if (at < 0) return;
    const lineStart = rest.lastIndexOf(NEWLINE, at) + 1;
    const entry = parseLine(rest.subarray(lineStart, endOfLine(rest, at)));
    if (entry?.type === NAME_ENTRY) {
      state.name = nameOf(entry);
      return;
    }
    from = lineStart;
  }
}

/** Where the line that holds `position` ends: at its newline, or at the end of `bytes`. */
function endOfLine(bytes: Buffer, position: number): number {
  const end = bytes.indexOf(NEWLINE, position);
  return end < 0 ? bytes.length : end;
}

/** One JSONL line as an object; undefined when it is blank or not a JSON object. */
function parseLine(line: Buffer): Record<string, unknown> | undefined {
  const text = line.toString("utf8");
  if (!text.trim()) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** The name a session_info entry sets; a blank one clears it. */
function nameOf(entry: Record<string, unknown>): string | undefined {
  const { name } = entry as Partial<SessionInfoEntry>;
  return typeof name === "string" ? name.trim() || undefined : undefined;
}

/** LineState.firstLine of a message's text: empty for no text. */
function firstLineOf(text: string): string {
  if (!text) return "";
  return text.split("\n").find((line) => line.trim()) ?? " ";
}

/** The text of a user message, its text blocks joined by spaces; empty for any other message. */
function userText(message: unknown): string {
  // Read as Pi's types name the fields, but checked: the file may hold anything.
  const { role, content } = (message ?? {}) as Partial<UserMessage>;
  if (role !== "user") return "";
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block): block is TextContent => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join(" ");
}

/** The folder Pi keeps a directory's sessions in by default (docs/session-format.md, File Location). */
function defaultSessionDir(cwd: string): string {
  const safePath = `--${resolve(cwd).replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
  return join(getAgentDir(), "sessions", safePath);
}

/**
 * Whether two paths name the same place; on Windows, case does not count.
 */
function samePath(a: string, b: string): boolean {
  const key = (path: string): string => (process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path));
  return key(a) === key(b);
}

/** Switch to a session. Does nothing for the session already in progress. */
export function openSession(state: PieBoyState, session: SessionItem): void {
  const pi = features.get(state)?.pi;
  if (!pi || session.active) return;
  // Without the command, the text would go to the model as a message.
  if (!pi.getCommands().some((command) => command.name === COMMAND)) return;
  void pi.sendUserMessage(`/${COMMAND} ${session.path}`, { expandPromptTemplates: true });
}

export function setupSessions(pi: ExtensionAPI, env: FeatureEnv): void {
  const data: SessionList = { sessions: [], version: 0, loading: false, stale: true };
  features.set(env.state, { pi, env, data, files: new Map(), titleQueue: [], titlesWanted: new Set(), titlesReading: 0 });

  const markStale = (): void => {
    data.stale = true;
    env.changed(data);
  };
  let shown = false;
  env.onShownChange(() => {
    const next = env.shows("sessions");
    if (next && !shown) markStale();
    shown = next;
  });
  pi.on("session_start", markStale);
  // Pi writes the name to the session file, if there is one yet, before it tells.
  pi.on("session_info_changed", markStale);
  pi.on("agent_end", markStale);

  pi.registerCommand(COMMAND, {
    description: "Switch to a session listed in MAP › SESSIONS",
    handler: async (args, ctx) => {
      const path = args.trim();
      if (!path) return;
      if (!ctx.isIdle()) {
        ctx.ui.notify("Wait for the agent to finish before switching sessions.", "warning");
        return;
      }
      // Only sessions the list showed can be opened this way.
      if (!data.sessions.some((session) => session.path === path)) {
        ctx.ui.notify("That session is not in the session list.", "warning");
        return;
      }
      await ctx.switchSession(path);
    },
  });
}

/** A one-line title: the session's name, or the first line of the first message. */
function titleOf(name: string | undefined, firstLine: string): string {
  const text = (name || firstLine).trim();
  // Control characters would break the line; tabs and the like become spaces.
  return text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ") || "(empty session)";
}
