/**
 * Images in the transcript.
 *
 * pie-boy hides tool results from the transcript (they belong to EXEC LOG), which takes
 * the images a tool returns with them. Instead the assistant writes an image link in its
 * own reply, and this feature draws it: every markdown body pi is about to render has its
 * standalone image links replaced by terminal image lines.
 *
 * Local files only. The transformer returns its result synchronously, so a remote image
 * could not be fetched in time; such links stay as links.
 *
 * An image with more pixels than its cells show is sent shrunk to those pixels. It is
 * shrunk in a worker (features/image-shrinker.mjs), one image at a time; until then its
 * rows hold the text pi-tui shows for an image it cannot draw, and when it is done every
 * component is drawn again, which runs the transformer again: Pi's markdown keeps its
 * lines until then. An image whose pixels would take more memory to decode than
 * DECODE_PIXELS allows is sent as it is, as Pi sends one, for the terminal to scale.
 *
 * The lines of every image drawn are kept until the session changes: Pi keeps the same
 * lines in its markdown components, and a transcript drawn again asks for all of them.
 */

import { readFileSync, statSync } from "node:fs";
import { Worker } from "node:worker_threads";
import {
  getCapabilities,
  getCellDimensions,
  getImageDimensions,
  Image,
  type ImageDimensions,
  imageFallback,
  renderImage as renderTerminalImage,
  truncateToWidth,
} from "@earendil-works/pi-tui";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { sanitize } from "../state/core.ts";
import { imageMargin } from "../pi-internals.ts";
import type { FeatureEnv } from "./env.ts";
import { imageType, replaceImageLinks } from "./image-links.ts";

/** Rows an image may take, so one image cannot fill the transcript. */
const MAX_HEIGHT_CELLS = 24;
/**
 * Pixels of the largest image shrunk: decoding takes four bytes a pixel whatever the
 * file's size, so a small file can hold an image that takes gigabytes (160 MB here).
 */
const DECODE_PIXELS = 40_000_000;

/** An image's lines for one revision of its file, width, cell size and image protocol. */
interface Entry {
  /** The file's revision, the width, the cell size and the image protocol the lines are for. */
  view: string;
  lines: readonly string[];
}

/** A shrunk image: its data in base64, type and size. */
interface Shrunk {
  data: string;
  mimeType: string;
  dimensions: ImageDimensions;
}

/** An image waiting to be shrunk, and what to do with the result. */
interface Job {
  file: string;
  box: ImageDimensions;
  mimeType: string;
  done: (shrunk: Shrunk | undefined) => void;
}

// Pi may turn a filename into both terminal text and a link. Do not link
// to a different file by rewriting the path when it contains controls.
function displayFilename(path: string): string | undefined {
  return sanitize(path) === path && !/[\n\t]/.test(path) ? path : undefined;
}

export function setupImages(pi: ExtensionAPI, env: FeatureEnv): void {
  /**
   * The lines of each file, for the last revision, width, cell size and protocol it was
   * drawn at only. An earlier revision of a file is never drawn again.
   * Lines kept for an earlier width would place an image pi-tui counts as sent, and
   * terminals on libghostty-vt (herdr, Ghostty) free unplaced images when pi-tui clears
   * the screen for a new size: back at that width the image would stay blank. A new
   * Image is sent with its data.
   */
  const cache = new Map<string, Entry>();
  const shrinker = createShrinker();

  const muted = (text: string) => env.context()?.ui.theme.fg("muted", text) ?? text;

  const draw = (data: string, mimeType: string, path: string, width: number, dimensions?: ImageDimensions): readonly string[] => {
    const image = new Image(
      data,
      mimeType,
      { fallbackColor: muted },
      { maxWidthCells: width, maxHeightCells: MAX_HEIGHT_CELLS, filename: displayFilename(path) },
      dimensions,
    );
    return image.render(width);
  };

  /** Nothing kept or waiting for a file that is not drawn as it was. */
  const drop = (path: string): undefined => {
    cache.delete(path);
    shrinker.replace(path, undefined);
    return undefined;
  };

  const renderImage = (path: string, width: number): readonly string[] | undefined => {
    if (width <= 0) return undefined;
    let modified: number;
    let size: number;
    try {
      const stats = statSync(path);
      if (!stats.isFile()) return drop(path);
      modified = stats.mtimeMs;
      size = stats.size;
    } catch {
      return drop(path);
    }
    const key = path;
    const cell = getCellDimensions();
    const protocol = getCapabilities().images;
    const view = `${modified} ${size} ${width} ${cell.widthPx}x${cell.heightPx} ${protocol}`;
    const cached = cache.get(key);
    if (cached?.view === view) return cached.lines;
    const mimeType = imageType(path);
    if (!mimeType) return drop(path);
    let entry: Entry;
    let job: Job | undefined;
    try {
      const data = readFileSync(path).toString("base64");
      const dimensions = getImageDimensions(data, mimeType);
      const box = dimensions && dimensions.widthPx * dimensions.heightPx <= DECODE_PIXELS ? shrinkBox(dimensions, width) : undefined;
      if (dimensions && box) {
        // Kitty takes PNG only; a photo is sent to another terminal as a JPEG.
        const type = protocol !== "kitty" && mimeType === "image/jpeg" ? mimeType : "image/png";
        const shown: Entry = { view, lines: placeholder(dimensions, box, mimeType, path, width, muted) };
        entry = shown;
        job = {
          file: path,
          box,
          mimeType: type,
          done: (shrunk) => {
            // Changed, drawn at another width meanwhile, or the session changed: the result is not wanted.
            if (cache.get(key) !== shown) return;
            try {
              // An image that cannot be shrunk is sent as it is.
              const lines = shrunk ? draw(shrunk.data, shrunk.mimeType, path, width, shrunk.dimensions) : draw(data, mimeType, path, width);
              if (lines.length) shown.lines = lines;
              else cache.delete(key);
            } catch {
              cache.delete(key);
            }
            env.invalidate();
          },
        };
      } else {
        entry = { view, lines: draw(data, mimeType, path, width) };
      }
      if (entry.lines.length === 0) return drop(path);
      shrinker.replace(key, job);
    } catch {
      return drop(path);
    }
    cache.set(key, entry);
    return entry.lines;
  };

  // Another session has a transcript of its own: what was kept for this one goes, and so
  // do the images still waiting to be shrunk for it.
  const forget = () => {
    cache.clear();
    shrinker.clear();
  };
  pi.on("session_start", forget);
  pi.on("session_shutdown", forget);

  pi.registerMarkdownTransformer((markdown, context) => {
    const cwd = env.context()?.cwd;
    if (cwd === undefined) return markdown;
    return replaceImageLinks(markdown, { width: context.availableWidth, cwd, renderImage });
  });
}

/**
 * The pixels of the cells an image `dimensions` in size shows in at `width`, when it has
 * more than they show; none when it has not, or when the terminal shows no images.
 */
function shrinkBox(dimensions: ImageDimensions, width: number): ImageDimensions | undefined {
  if (!getCapabilities().images) return undefined;
  const cell = getCellDimensions();
  const box = { widthPx: Math.max(1, width - imageMargin) * cell.widthPx, heightPx: MAX_HEIGHT_CELLS * cell.heightPx };
  return dimensions.widthPx > box.widthPx || dimensions.heightPx > box.heightPx ? box : undefined;
}

/**
 * The rows of an image while it is shrunk: as many as it will take, the first with the
 * text pi-tui shows for an image it cannot draw.
 */
function placeholder(dimensions: ImageDimensions, box: ImageDimensions, mimeType: string, path: string, width: number, color: (text: string) => string): string[] {
  const fit = Math.min(box.widthPx / dimensions.widthPx, box.heightPx / dimensions.heightPx);
  const shrunk = { widthPx: Math.max(1, Math.round(dimensions.widthPx * fit)), heightPx: Math.max(1, Math.round(dimensions.heightPx * fit)) };
  // Without an image ID, renderImage only counts the cells: nothing is sent or kept
  // (checked as the session starts, pi-internals.ts).
  const rows = renderTerminalImage("", shrunk, { maxWidthCells: Math.max(1, width - imageMargin), maxHeightCells: MAX_HEIGHT_CELLS })?.rows ?? 1;
  return [truncateToWidth(color(imageFallback(mimeType, dimensions, displayFilename(path))), width), ...Array.from({ length: rows - 1 }, () => "")];
}

/**
 * Images shrunk one at a time, in the order asked for. Decoding takes memory by the
 * pixel, so one at a time bounds it to one image's. A worker is never stopped while it
 * works (stopping one inside its decoder can take Pi down): what is no longer wanted is
 * left out of the queue, and a result no longer wanted is dropped by its job.
 */
function createShrinker(): { replace: (key: string, job: Job | undefined) => void; clear: () => void } {
  const queue = new Map<string, Job>();
  let running = false;
  const next = () => {
    const first = queue.entries().next();
    if (first.done) {
      running = false;
      return;
    }
    const [key, job] = first.value;
    queue.delete(key);
    running = true;
    void shrink(job.file, job.box, job.mimeType).then((shrunk) => {
      job.done(shrunk);
      next();
    });
  };
  return {
    replace: (key, job) => {
      // Match the cache: only the latest view can use a result. It may now fit as is.
      queue.delete(key);
      if (!job) return;
      queue.set(key, job);
      if (!running) next();
    },
    clear: () => {
      queue.clear();
    },
  };
}

/** The image in `file` shrunk in a worker to fit `box`, as `mimeType`; none when it cannot be. */
function shrink(file: string, box: ImageDimensions, mimeType: string): Promise<Shrunk | undefined> {
  const worker = new Worker(new URL("./image-shrinker.mjs", import.meta.url), { workerData: { file, ...box, type: mimeType } });
  // A shrinking left running does not keep Pi from exiting.
  worker.unref();
  return new Promise<Shrunk | undefined>((resolve) => {
    worker.once("message", (message: { data: Uint8Array; widthPx: number; heightPx: number } | { error: string }) => {
      if ("error" in message) return resolve(undefined);
      resolve({ data: Buffer.from(message.data).toString("base64"), mimeType, dimensions: { widthPx: message.widthPx, heightPx: message.heightPx } });
    });
    worker.once("error", () => resolve(undefined));
    worker.once("exit", () => resolve(undefined));
  });
}
