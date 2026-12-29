// Reads the logo files for features/logo.ts off Pi's thread: decoding animations and
// comparing their frames would hold the thread (nearly two seconds for five animations
// of a hundred frames).
// workerData.files: the files' paths. Posts { results, images }: for each file, its
// frames ({ image: an index into images, duration }) or why it could not be read; and
// the distinct pictures ({ width, height, bitmap }), whose bitmaps are transferred.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { Animation } from "imagescript";

/** The distinct pictures so far, by a hash of their pixels with the colour of transparent ones cleared. */
const unique = new Map();
const images = [];
const results = [];
for (const file of workerData.files) {
  try {
    const animation = await Animation.decode(readFileSync(file));
    results.push({
      frames: animation.frames.map((frame) => {
        // Pixels that look the same are the same picture: a transparent pixel's colour does not count.
        const pixels = Uint8Array.from(frame.image.bitmap);
        for (let i = 0; i < pixels.length; i += 4) if (!pixels[i + 3]) pixels.fill(0, i, i + 3);
        // Hashes narrow the candidates; a byte comparison makes equality exact.
        const hash = `${frame.width}x${frame.height}:${createHash("sha256").update(pixels).digest("hex")}`;
        const candidates = unique.get(hash) ?? [];
        let match = candidates.find((item) => item.pixels.every((byte, i) => byte === pixels[i]));
        if (!match) {
          match = { index: images.length, pixels };
          candidates.push(match);
          unique.set(hash, candidates);
          images.push({ width: frame.width, height: frame.height, bitmap: frame.image.bitmap.slice() });
        }
        return { image: match.index, duration: frame.duration };
      }),
    });
  } catch (error) {
    results.push({ error: error instanceof Error ? error.message : String(error) });
  }
}
parentPort.postMessage({ results, images }, images.map((image) => image.bitmap.buffer));
