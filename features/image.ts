/**
 * Images in the transcript.
 *
 * pie-boy hides tool results from the transcript (they belong to TOOL LOG), which takes
 * the images a tool returns with them. Instead the assistant writes an image link in its
 * own reply, and this feature draws it: every markdown body pi is about to render has its
 * standalone image links replaced by terminal image lines.
 *
 * Local files only. The transformer returns its result synchronously, so a remote image
 * could not be fetched in time; such links stay as links.
 *
 * An image with more pixels than its cells show is sent shrunk to those pixels. It is
 * shrunk in a worker (features/image-shrinker.mjs); until then its rows hold the text
 * pi-tui shows for an image it cannot draw, and when it is done every component is
 * drawn again, which runs the transformer again: Pi's markdown keeps its lines until
 * then.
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
import type { FeatureEnv } from "./env.ts";
import { imageType, replaceImageLinks } from "./image-links.ts";

/** Rows an image may take, so one image cannot fill the transcript. */
const MAX_HEIGHT_CELLS = 24;
/**
 * Images kept as rendered lines. A streaming reply re-renders the same body repeatedly.
 * The images of the body being rendered are all kept, however many it has; the others
 * are dropped down to this many once it is done.
 */
const MAX_CACHED = 16;

/** An image's lines for one width, cell size and image protocol. */
interface Entry {
  /** The width, the cell size and the image protocol the lines are for. */
  view: string;
  lines: readonly string[];
  /** The count of the last body that drew it. */
  pass: number;
  /** Stops the shrinking still running for it. */
  stop?: () => void;
}

/** A shrunk image: its data in base64, type and size. */
interface Shrunk {
  data: string;
  mimeType: string;
  dimensions: ImageDimensions;
}

export function setupImages(pi: ExtensionAPI, env: FeatureEnv): void {
  /**
   * The lines of each file, for the last width, cell size and protocol it was drawn at only.
   * Lines kept for an earlier width would place an image pi-tui counts as sent, and
   * terminals on libghostty-vt (herdr, Ghostty) free unplaced images when pi-tui clears
   * the screen for a new size: back at that width the image would stay blank. A new
   * Image is sent with its data.
   */
  const cache = new Map<string, Entry>();
  /** Counts the bodies rendered; an entry holds the count of the last body that drew it. */
  let pass = 0;

  const muted = (text: string) => env.context()?.ui.theme.fg("muted", text) ?? text;

  const draw = (data: string, mimeType: string, path: string, width: number, dimensions?: ImageDimensions): readonly string[] => {
    const image = new Image(
      data,
      mimeType,
      { fallbackColor: muted },
      { maxWidthCells: width, maxHeightCells: MAX_HEIGHT_CELLS, filename: path },
      dimensions,
    );
    return image.render(width);
  };

  const renderImage = (path: string, width: number): readonly string[] | undefined => {
    if (width <= 0) return undefined;
    let modified: number;
    let size: number;
    try {
      const stats = statSync(path);
      if (!stats.isFile()) return undefined;
      modified = stats.mtimeMs;
      size = stats.size;
    } catch {
      return undefined;
    }
    const key = `${path}\u0000${modified}\u0000${size}`;
    const cell = getCellDimensions();
    const protocol = getCapabilities().images;
    const view = `${width} ${cell.widthPx}x${cell.heightPx} ${protocol}`;
    const cached = cache.get(key);
    if (cached?.view === view) {
      // Last in the order: the entries dropped first are those drawn longest ago.
      cache.delete(key);
      cached.pass = pass;
      cache.set(key, cached);
      return cached.lines;
    }
    if (cached) {
      cached.stop?.();
      cache.delete(key);
    }
    const mimeType = imageType(path);
    if (!mimeType) return undefined;
    let entry: Entry;
    try {
      const data = readFileSync(path).toString("base64");
      const dimensions = getImageDimensions(data, mimeType);
      const box = dimensions && shrinkBox(dimensions, width);
      if (dimensions && box) {
        // Kitty takes PNG only; a photo is sent to another terminal as a JPEG.
        const type = protocol !== "kitty" && mimeType === "image/jpeg" ? mimeType : "image/png";
        const shrinking = shrink(path, box, type);
        entry = { view, lines: placeholder(dimensions, box, mimeType, path, width, muted), pass, stop: shrinking.stop };
        const shown = entry;
        void shrinking.result.then((shrunk) => {
          if (cache.get(key) !== shown) return;
          shown.stop = undefined;
          try {
            // An image that cannot be shrunk is sent as it is.
            const lines = shrunk ? draw(shrunk.data, shrunk.mimeType, path, width, shrunk.dimensions) : draw(data, mimeType, path, width);
            if (lines.length) shown.lines = lines;
            else cache.delete(key);
          } catch {
            cache.delete(key);
          }
          env.invalidate();
        });
      } else {
        entry = { view, lines: draw(data, mimeType, path, width), pass };
      }
    } catch {
      return undefined;
    }
    if (entry.lines.length === 0) return undefined;
    cache.delete(key);
    cache.set(key, entry);
    return entry.lines;
  };

  /** After a body: drop the oldest entries it did not draw, down to MAX_CACHED. */
  const trim = () => {
    for (const [key, entry] of cache) {
      if (cache.size <= MAX_CACHED) return;
      if (entry.pass !== pass) {
        entry.stop?.();
        cache.delete(key);
      }
    }
  };

  pi.registerMarkdownTransformer((markdown, context) => {
    const cwd = env.context()?.cwd;
    if (cwd === undefined) return markdown;
    pass++;
    try {
      return replaceImageLinks(markdown, { width: context.availableWidth, cwd, renderImage });
    } finally {
      trim();
    }
  });
}

/**
 * The pixels of the cells an image `dimensions` in size shows in at `width`, when it has
 * more than they show; none when it has not, or when the terminal shows no images.
 */
function shrinkBox(dimensions: ImageDimensions, width: number): ImageDimensions | undefined {
  if (!getCapabilities().images) return undefined;
  const cell = getCellDimensions();
  // pi-tui's Image leaves two columns of the width.
  const box = { widthPx: Math.max(1, width - 2) * cell.widthPx, heightPx: MAX_HEIGHT_CELLS * cell.heightPx };
  return dimensions.widthPx > box.widthPx || dimensions.heightPx > box.heightPx ? box : undefined;
}

/**
 * The rows of an image while it is shrunk: as many as it will take, the first with the
 * text pi-tui shows for an image it cannot draw.
 */
function placeholder(dimensions: ImageDimensions, box: ImageDimensions, mimeType: string, path: string, width: number, color: (text: string) => string): string[] {
  const fit = Math.min(box.widthPx / dimensions.widthPx, box.heightPx / dimensions.heightPx);
  const shrunk = { widthPx: Math.max(1, Math.round(dimensions.widthPx * fit)), heightPx: Math.max(1, Math.round(dimensions.heightPx * fit)) };
  // Without an image ID, renderImage only counts the cells: nothing is sent or kept.
  const rows = renderTerminalImage("", shrunk, { maxWidthCells: Math.max(1, width - 2), maxHeightCells: MAX_HEIGHT_CELLS })?.rows ?? 1;
  return [truncateToWidth(color(imageFallback(mimeType, dimensions, path)), width), ...Array.from({ length: rows - 1 }, () => "")];
}

/** The image in `file` shrunk in a worker to fit `box`, as `mimeType`; none when it cannot be. */
function shrink(file: string, box: ImageDimensions, mimeType: string): { result: Promise<Shrunk | undefined>; stop: () => void } {
  const worker = new Worker(new URL("./image-shrinker.mjs", import.meta.url), { workerData: { file, ...box, type: mimeType } });
  // A shrinking left running does not keep Pi from exiting.
  worker.unref();
  const result = new Promise<Shrunk | undefined>((resolve) => {
    worker.once("message", (message: { data: Uint8Array; widthPx: number; heightPx: number } | { error: string }) => {
      void worker.terminate();
      if ("error" in message) return resolve(undefined);
      resolve({ data: Buffer.from(message.data).toString("base64"), mimeType, dimensions: { widthPx: message.widthPx, heightPx: message.heightPx } });
    });
    worker.once("error", () => resolve(undefined));
    worker.once("exit", () => resolve(undefined));
  });
  return { result, stop: () => void worker.terminate() };
}
