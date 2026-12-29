// Shrinks an image for features/image.ts off Pi's thread: decoding a 12-megapixel photo,
// resizing and encoding it takes about half a second.
// workerData: { file, widthPx, heightPx, type }: the image file, the box it is shrunk to
// fit, and the type to encode ("image/png" or "image/jpeg"). Posts { data, widthPx,
// heightPx }, the encoded image and its size, or { error }.
import { readFileSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { Image } from "imagescript";

const { file, widthPx, heightPx, type } = workerData;
try {
  // Turned upright as its orientation tag says, as Pi's PNG transcoder does.
  const image = await Image.decode(readFileSync(file));
  const fit = Math.min(1, widthPx / image.width, heightPx / image.height);
  if (fit < 1) image.resize(Math.max(1, Math.round(image.width * fit)), Math.max(1, Math.round(image.height * fit)), { mode: "area" });
  const data = type === "image/jpeg" ? await image.encodeJPEG({ quality: 90 }) : await image.encodePNG();
  parentPort.postMessage({ data, widthPx: image.width, heightPx: image.height }, [data.buffer]);
} catch (error) {
  parentPort.postMessage({ error: error instanceof Error ? error.message : String(error) });
}
