/**
 * The packages RADIO plays with (@distube/ytdl-core, opus-decoder, prism-media and
 * @kmamal/sdl), loaded on first use, and the tracks and playlists taken from
 * YouTube's listings.
 */
import { createRequire } from "node:module";
import { dirname } from "node:path";
import type { Ytdl } from "@distube/ytdl-core";
import type { Sdl } from "@kmamal/sdl";
import { sanitize } from "../state/core.ts";
import type { Playlist, RadioCore, Track } from "./radio-data.ts";
import { nativeCopy } from "./native-copy.ts";

const require = createRequire(import.meta.url);

export interface Packages {
  Ytdl: typeof import("@distube/ytdl-core").Ytdl;
  SearchType: typeof import("@distube/ytdl-core").SearchType;
  OpusDecoder: typeof import("opus-decoder").OpusDecoder;
  WebmDemuxer: typeof import("prism-media").opus.WebmDemuxer;
  audio: Sdl.Audio.Module;
}

let packages: Promise<Packages> | undefined;

/** The packages RADIO plays with, loaded once; a failed load is tried again next time. */
export function loadPackages(): Promise<Packages> {
  packages ??= (async () => {
    const [ytdl, opus, prism, sdl] = await Promise.all([import("@distube/ytdl-core"), import("opus-decoder"), import("prism-media"), loadSdl()]);
    // prism-media is CommonJS; its classes are on the default export.
    const media = (prism as { default?: typeof import("prism-media") }).default ?? prism;
    return { Ytdl: ytdl.Ytdl, SearchType: ytdl.SearchType, OpusDecoder: opus.OpusDecoder, WebmDemuxer: media.opus.WebmDemuxer, audio: sdl.audio };
  })().catch((error: unknown) => {
    packages = undefined;
    throw error;
  });
  return packages;
}

/**
 * Load SDL. Its video subsystem starts with it and, unless told otherwise, keeps
 * the display from sleeping (SDL_HINT_VIDEO_ALLOW_SCREENSAVER) for as long as Pi
 * runs; the hint is set only while SDL starts, so that the programs Pi runs do not
 * inherit it.
 */
async function loadSdl(): Promise<typeof import("@kmamal/sdl")> {
  // SDL loads the platform package via NODE_SDL_DIST when set. Only the
  // binaries need copying; keep both environment changes around synchronous require.
  const beforeDist = process.env.NODE_SDL_DIST;
  let dist = beforeDist;
  if (process.platform === "win32") {
    const fromSdl = createRequire(require.resolve("@kmamal/sdl"));
    const source = beforeDist || dirname(fromSdl.resolve(`@kmamal/sdl-win32-${process.arch}`));
    dist = await nativeCopy("kmamal-sdl", source, ["sdl.node", "SDL3.dll"]);
  }
  const hint = "SDL_VIDEO_ALLOW_SCREENSAVER";
  const before = process.env[hint];
  try {
    process.env[hint] = "1";
    if (dist) process.env.NODE_SDL_DIST = dist;
    return require("@kmamal/sdl") as typeof import("@kmamal/sdl");
  } finally {
    if (beforeDist === undefined) delete process.env.NODE_SDL_DIST;
    else process.env.NODE_SDL_DIST = beforeDist;
    if (before === undefined) delete process.env[hint];
    else process.env[hint] = before;
  }
}

/** A YouTube client of its own, made on first use (RadioCore.ytdl). */
export function youtube(): RadioCore["ytdl"] {
  let client: Ytdl | undefined;
  return async () => {
    const loaded = await loadPackages();
    client ??= new loaded.Ytdl();
    return { client, loaded };
  };
}

/** A track from YouTube's listing; its texts are drawn on the terminal, so control characters are dropped. */
export function toTrack(video: { id: string; title: string; author: { name: string | undefined }; lengthSeconds: number | undefined }): Track {
  return { id: video.id, title: sanitize(video.title), artist: sanitize(video.author.name ?? ""), seconds: video.lengthSeconds };
}

/** A playlist from YouTube's listing; its texts are drawn on the terminal, so control characters are dropped. */
export function toPlaylist(list: { id: string; title: string; author: { name: string | undefined }; videoCount: number | undefined }): Playlist {
  return { id: list.id, title: sanitize(list.title), author: sanitize(list.author.name ?? ""), count: list.videoCount };
}
