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
 */

import { readFileSync, statSync } from "node:fs";
import { Image } from "@earendil-works/pi-tui";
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

export function setupImages(pi: ExtensionAPI, env: FeatureEnv): void {
  /**
   * The lines of each file, for the last width it was drawn at only. Lines kept for
   * an earlier width would place an image pi-tui counts as sent, and terminals on
   * libghostty-vt (herdr, Ghostty) free unplaced images when pi-tui clears the screen
   * for a new size: back at that width the image would stay blank. A new Image is
   * sent with its data.
   */
  const cache = new Map<string, { width: number; lines: readonly string[]; pass: number }>();
  /** Counts the bodies rendered; an entry holds the count of the last body that drew it. */
  let pass = 0;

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
    const cached = cache.get(key);
    if (cached?.width === width) {
      // Last in the order: the entries dropped first are those drawn longest ago.
      cache.delete(key);
      cached.pass = pass;
      cache.set(key, cached);
      return cached.lines;
    }
    const mimeType = imageType(path);
    if (!mimeType) return undefined;
    const theme = env.context()?.ui.theme;
    let lines: readonly string[];
    try {
      const base64 = readFileSync(path).toString("base64");
      const image = new Image(
        base64,
        mimeType,
        { fallbackColor: (text) => theme?.fg("muted", text) ?? text },
        { maxWidthCells: width, maxHeightCells: MAX_HEIGHT_CELLS, filename: path },
      );
      lines = image.render(width);
    } catch {
      return undefined;
    }
    if (lines.length === 0) return undefined;
    cache.delete(key);
    cache.set(key, { width, lines, pass });
    return lines;
  };

  /** After a body: drop the oldest entries it did not draw, down to MAX_CACHED. */
  const trim = () => {
    for (const [key, entry] of cache) {
      if (cache.size <= MAX_CACHED) return;
      if (entry.pass !== pass) cache.delete(key);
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
