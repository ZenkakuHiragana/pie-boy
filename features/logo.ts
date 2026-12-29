import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";
import { allocateImageId, getCapabilities, getCellDimensions, renderImage } from "@earendil-works/pi-tui";
import { type PieBoyState, sanitize, type Versioned } from "../state/core.ts";
import type { FeatureEnv } from "./env.ts";
import { VITALS_PANEL } from "./vitals.ts";

/**
 * The folder where logo.* is put: pie-boy/assets in Pi's agent directory, beside
 * pie-boy/radio.json (features/radio.ts). No folder is no logo: Pi's logo is shown.
 */
export function assetsFolder(agentDir: string = getAgentDir()): string {
  return join(agentDir, "pie-boy", "assets");
}

// Indexed by the eight dots in row-major order. Unicode 16's BLOCK OCTANT
// characters omit patterns already represented by older block characters.
const OCTANTS = Array.from(" 𜺨𜺫🮂𜴀▘𜴁𜴂𜴃𜴄▝𜴅𜴆𜴇𜴈▀𜴉𜴊𜴋𜴌🯦𜴍𜴎𜴏𜴐𜴑𜴒𜴓𜴔𜴕𜴖𜴗𜴘𜴙𜴚𜴛𜴜𜴝𜴞𜴟🯧𜴠𜴡𜴢𜴣𜴤𜴥𜴦𜴧𜴨𜴩𜴪𜴫𜴬𜴭𜴮𜴯𜴰𜴱𜴲𜴳𜴴𜴵🮅𜺣𜴶𜴷𜴸𜴹𜴺𜴻𜴼𜴽𜴾𜴿𜵀𜵁𜵂𜵃𜵄▖𜵅𜵆𜵇𜵈▌𜵉𜵊𜵋𜵌▞𜵍𜵎𜵏𜵐▛𜵑𜵒𜵓𜵔𜵕𜵖𜵗𜵘𜵙𜵚𜵛𜵜𜵝𜵞𜵟𜵠𜵡𜵢𜵣𜵤𜵥𜵦𜵧𜵨𜵩𜵪𜵫𜵬𜵭𜵮𜵯𜵰𜺠𜵱𜵲𜵳𜵴𜵵𜵶𜵷𜵸𜵹𜵺𜵻𜵼𜵽𜵾𜵿𜶀𜶁𜶂𜶃𜶄𜶅𜶆𜶇𜶈𜶉𜶊𜶋𜶌𜶍𜶎𜶏▗𜶐𜶑𜶒𜶓▚𜶔𜶕𜶖𜶗▐𜶘𜶙𜶚𜶛▜𜶜𜶝𜶞𜶟𜶠𜶡𜶢𜶣𜶤𜶥𜶦𜶧𜶨𜶩𜶪𜶫▂𜶬𜶭𜶮𜶯𜶰𜶱𜶲𜶳𜶴𜶵𜶶𜶷𜶸𜶹𜶺𜶻𜶼𜶽𜶾𜶿𜷀𜷁𜷂𜷃𜷄𜷅𜷆𜷇𜷈𜷉𜷊𜷋𜷌𜷍𜷎𜷏𜷐𜷑𜷒𜷓𜷔𜷕𜷖𜷗𜷘𜷙𜷚▄𜷛𜷜𜷝𜷞▙𜷟𜷠𜷡𜷢▟𜷣▆𜷤𜷥█");

type Image = import("imagescript").Image;
type Frame = { key: string; image: Image; duration: number };

/**
 * One cell of the logo: its glyph, and the brightness (0..1) of the dots it sets and of
 * the dots it leaves; none where those dots are transparent.
 */
export type LogoCell = { glyph: string; fg?: number; bg?: number };

export interface LogoData extends Versioned {
  /** Why logo.* could not be shown; Pi's logo is shown then. */
  error?: string;
  image?: Frame[];
  /** The cells of the logo, by the width they were made for. */
  art: Map<string, LogoCell[][]>;
  /** Composited frames from each scene's image. */
  scenes: Map<LogoScene, Frame[]>;
  errors: Map<LogoScene, string>;
  /**
   * The Kitty image of the logo, for the last width and colour only: lines kept for
   * an earlier width would place an image pi-tui counts as sent, which terminals on
   * libghostty-vt (herdr, Ghostty) free when pi-tui clears the screen for a new size
   * (as features/image.ts keeps its images). A new image is sent with its data.
   */
  kitty?: { key: string; pictures: Map<string, LogoPicture | undefined> };
}

/** The logo as a Kitty image: its lines (the image, then the rows it covers) and width in cells. */
export interface LogoPicture {
  lines: string[];
  columns: number;
}

/** The largest logo, in cells. */
const COLUMNS = 40;
const ROWS = 20;
const SCENES = ["standby", "thinking", "tool", "error", "done"] as const;
export type LogoScene = (typeof SCENES)[number];
/**
 * How often the assets folder is looked at while STATUS shows the logo. Looking at
 * the folder, rather than watching it, sees it made, removed or made again too.
 */
const LOGO_REFRESH_MS = 1000;
/** A logo.* file in the assets folder: logo.png, logo.jpg, logo.webp, …, or logo-<scene>.* for one scene. */
const LOGO_FILE = new RegExp(`^logo(?:-(${SCENES.join("|")}))?\\..+$`, "i");

/** Each pie-boy instance's logo, by its PieBoyState (see FeatureEnv). */
const features = new WeakMap<PieBoyState, { data: LogoData; env: FeatureEnv }>();

/** Before setupLogo: no logo.*. Never changed. */
const NONE: Readonly<LogoData> = Object.freeze({ version: 0, art: new Map(), scenes: new Map(), errors: new Map() });

export function logoData(state: PieBoyState): Readonly<LogoData> {
  return features.get(state)?.data ?? NONE;
}

export function setupLogo(pi: ExtensionAPI, env: FeatureEnv): void {
  const data: LogoData = { version: 0, art: new Map(), scenes: new Map(), errors: new Map() };
  features.set(env.state, { data, env });
  const directory = assetsFolder();
  let timer: ReturnType<typeof setInterval> | undefined;
  /** The stamp of the logo files (logoStamp) that the latest read started from; none before this session's first read. */
  let readStamp: string | undefined;
  let generation = 0;
  /** The worker of the read in progress; a newer read, or the session's end, stops it. */
  let reader: Worker | undefined;

  /**
   * The logo files read in a worker (features/logo-reader.mjs, plain JavaScript that
   * Node runs as it is), so that decoding and comparing frames (nearly two seconds for
   * five animations of a hundred frames) does not hold Pi's thread. Each file's result
   * is in the order of `files`.
   */
  const readFiles = (files: string[]): Promise<{ results: ReadResult[]; images: { width: number; height: number; bitmap: Uint8ClampedArray }[] }> => {
    const worker = new Worker(new URL("./logo-reader.mjs", import.meta.url), { workerData: { files } });
    reader = worker;
    return new Promise((resolve, reject) => {
      worker.once("message", (read) => {
        resolve(read);
        void worker.terminate();
      });
      worker.once("error", reject);
      worker.once("exit", (code) => {
        if (reader === worker) reader = undefined;
        reject(new Error(`the logo reader stopped (${code})`));
      });
    });
  };

  /** Read all logo files again after an addition, replacement or removal. */
  async function readLogo(): Promise<void> {
    const current = ++generation;
    // The read in progress is of no use now.
    void reader?.terminate();
    const scenes = new Map<LogoScene, Frame[]>();
    const errors = new Map<LogoScene, string>();
    let image: Frame[] | undefined;
    let error: string | undefined;
    try {
      const names = readNames(directory).filter((name) => LOGO_FILE.test(name)).sort();
      // logo.* for every scene, and each scene's logo-<scene>.*.
      const files = [undefined, ...SCENES].flatMap((scene) => {
        const pattern = new RegExp(`^logo${scene ? `-${scene}` : ""}\\..+$`, "i");
        const name = names.find((name) => pattern.test(name));
        return name ? [{ scene, name }] : [];
      });
      if (files.length) {
        const read = await readFiles(files.map(({ name }) => join(directory, name)));
        const { Image } = await import("imagescript");
        const pictures = read.images.map(({ width, height, bitmap }) => {
          const picture = new Image(width, height);
          picture.bitmap = bitmap;
          return picture;
        });
        const framesOf = (result: ReadResult): Frame[] => {
          if (result.error !== undefined) throw new Error(result.error);
          return result.frames.map((frame) => ({ key: String(frame.image), image: pictures[frame.image]!, duration: frame.duration }));
        };
        files.forEach(({ scene }, index) => {
          try {
            const frames = framesOf(read.results[index]!);
            if (scene) scenes.set(scene, frames);
            else image = frames;
          } catch (e) {
            if (scene) errors.set(scene, `logo-${scene}: cannot read image (${reason(e)})`);
            else error = `logo: cannot read image (${reason(e)})`;
          }
        });
      }
    } catch (e) {
      error = `logo: cannot read image (${reason(e)})`;
    }
    if (current !== generation) return;
    data.image = image;
    data.error = error;
    data.scenes = scenes;
    data.errors = errors;
    data.art.clear();
    data.kitty = undefined;
    env.changed(data);
  }

  /** Read the logo files again if they changed since the latest read started. */
  const look = () => {
    const stamp = logoStamp(directory);
    if (stamp === readStamp) return;
    readStamp = stamp;
    void readLogo();
  };
  /** STATUS, which shows the logo, is on screen. */
  const showsLogo = () => env.shows(VITALS_PANEL);

  env.onShownChange(() => {
    if (timer && showsLogo()) look();
  });

  pi.on("session_start", (_event, ctx) => {
    // The timer runs only for a session on screen; it looks at the folder only while
    // STATUS is shown at the current width, which the width alone can change. The
    // logo is read once now, to be ready when STATUS is first shown.
    if (ctx.mode !== "tui" || !ctx.hasUI || timer) return;
    timer = setInterval(() => { if (showsLogo()) look(); }, LOGO_REFRESH_MS);
    timer.unref?.();
    look();
  });
  pi.on("session_shutdown", () => {
    generation++;
    void reader?.terminate();
    if (timer) clearInterval(timer);
    timer = undefined;
    readStamp = undefined;
    data.image = undefined;
    data.scenes.clear();
    data.art.clear();
    data.kitty = undefined;
  });
}

/** What features/logo-reader.mjs posts for one file. */
type ReadResult = { frames: { image: number; duration: number }[]; error?: undefined } | { error: string };

/**
 * A stamp of the logo files in `directory` now, by name, size, modification time and
 * change time (making a file readable changes only that), to tell when they changed:
 * "" without the folder or without logo files (no logo either way). It never throws:
 * what cannot be read is for readLogo to report.
 */
function logoStamp(directory: string): string {
  let names: string[];
  try {
    names = readNames(directory).filter((name) => LOGO_FILE.test(name)).sort();
  } catch (e) {
    // The folder cannot be read: readLogo says why, once until the reason changes.
    return `unreadable: ${reason(e)}`;
  }
  return names.map((name) => {
    try {
      const stats = statSync(join(directory, name));
      return `${name} ${stats.size} ${stats.mtimeMs} ${stats.ctimeMs}`;
    } catch {
      // Gone since the folder was read, or not to be read: readLogo tells which.
      return name;
    }
  }).join("\n");
}

/** The names in `directory`; none when it does not exist. Other errors are thrown. */
function readNames(directory: string): string[] {
  try {
    return readdirSync(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

function reason(error: unknown): string {
  return sanitize(error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ");
}

/**
 * The logo for a panel `width` cells wide: the scene's logo-<scene>.*, else logo.*, at
 * most COLUMNS x ROWS cells, made once per width. An image that cannot be made is
 * dropped and its error kept: a scene's image gives way to logo.*, and logo.* to Pi's
 * logo. None when neither is there. The colours are applied by the panel, from the theme.
 * `elapsed` is the time into the scene: its animation starts with the first frame.
 */
export function logoArt(state: PieBoyState, width: number, scene: LogoScene = "standby", elapsed = 0): LogoCell[][] | undefined {
  const feature = features.get(state);
  if (!feature) return undefined;
  const { data, env } = feature;
  const columns = Math.max(1, Math.min(COLUMNS, width));
  try {
    const frame = sceneFrame(data, scene, elapsed);
    if (!frame) return undefined;
    const key = `${columns} ${frame.key}`;
    const cached = data.art.get(key);
    if (cached) return cached;
    const rows = octantArt(frame.image, columns);
    data.art.set(key, rows);
    return rows;
  } catch (error) {
    dropImage(data, env, scene, error);
    return undefined;
  }
}

/**
 * The logo as a Kitty image for a panel `width` cells wide, in the colour `accent`, at
 * most COLUMNS x ROWS cells. None when the terminal does not show Kitty images (the
 * panel draws logoArt then), when there is no logo.*, or when it cannot be made.
 * `elapsed` is the time into the scene, as for logoArt.
 */
export function logoPicture(state: PieBoyState, width: number, accent: readonly [number, number, number], scene: LogoScene = "standby", elapsed = 0): LogoPicture | undefined {
  if (getCapabilities().images !== "kitty") return undefined;
  const feature = features.get(state);
  if (!feature) return undefined;
  const { data, env } = feature;
  const columns = Math.max(1, Math.min(COLUMNS, width));
  // Keep only the last panel width, cell size and colour, including when the logo
  // stays 40 cells wide. The cell size sets the picture's pixels and rows.
  const cell = getCellDimensions();
  const key = `${width} ${cell.widthPx}x${cell.heightPx} ${accent.join(",")}`;
  if (data.kitty?.key !== key) data.kitty = { key, pictures: new Map() };
  try {
    const frame = sceneFrame(data, scene, elapsed);
    if (!frame) return undefined;
    const kitty = data.kitty;
    // Every picture of the scene is made before any is shown, so that an animation
    // does not switch between Kitty images and octants while its pictures are made.
    const frames = data.scenes.get(scene) ?? data.image ?? [];
    // Each picture once: frames that look the same share one.
    const missing = [...new Map(frames.filter((each) => !kitty.pictures.has(each.key)).map((each) => [each.key, each])).values()];
    for (const each of missing) kitty.pictures.set(each.key, undefined);
    // One at a time, a turn of the event loop apart: an animation's pictures, made at
    // once, would hold Pi's thread for as long as all of them take.
    if (missing.length) void (async () => {
      try {
        for (const each of missing) {
          await new Promise((resolve) => setImmediate(resolve));
          if (data.kitty !== kitty) return;
          kitty.pictures.set(each.key, await kittyPicture(each.image, columns, accent));
        }
        if (data.kitty === kitty) env.changed(data);
      } catch (error) {
        if (data.kitty === kitty) dropImage(data, env, scene, error);
      }
    })();
    if (frames.some((each) => kitty.pictures.get(each.key) === undefined)) return undefined;
    return kitty.pictures.get(frame.key);
  } catch (error) {
    dropImage(data, env, scene, error);
    return undefined;
  }
}

export function logoError(state: PieBoyState, scene: LogoScene): string | undefined {
  const data = logoData(state);
  // logo.*'s error only where logo.* would be shown.
  return data.errors.get(scene) ?? (data.scenes.has(scene) ? undefined : data.error);
}

/** The composited frame `elapsed` ms into the scene, and the next time (in the same terms) its picture changes. */
function frameAt(data: Readonly<LogoData>, scene: LogoScene, elapsed: number): { frame?: Frame; next?: number } {
  const frames = data.scenes.get(scene) ?? data.image;
  if (!frames?.length) return {};
  const total = frames.reduce((sum, frame) => sum + frame.duration, 0);
  if (!total) return { frame: frames[0] };
  let at = ((elapsed % total) + total) % total;
  let index = 0;
  while (index < frames.length && at >= frames[index]!.duration) at -= frames[index++]!.duration;
  const frame = frames[index] ?? frames[0]!;
  let next = elapsed + frame.duration - at;
  for (let offset = 1; offset < frames.length; offset++) {
    const following = frames[(index + offset) % frames.length]!;
    if (following.duration > 0 && following.key !== frame.key) return { frame, next };
    next += following.duration;
  }
  return { frame };
}

/** The visible picture's identity and its next change, `elapsed` ms into the scene, for scheduling and caching. */
export function logoFrameTime(state: PieBoyState, scene: LogoScene, elapsed: number): { key?: string; next?: number } {
  const { frame, next } = frameAt(logoData(state), scene, elapsed);
  return { key: frame?.key, next };
}

/** The current composited frame feeds both Kitty and octant rendering. */
function sceneFrame(data: LogoData, scene: LogoScene, elapsed: number): Frame | undefined {
  return frameAt(data, scene, elapsed).frame;
}

/** Discard a failed source and fall back to logo.* or Pi's logo. */
function dropImage(data: LogoData, env: FeatureEnv, scene: LogoScene, error: unknown): void {
  const images = data.scenes.get(scene);
  if (images) {
    data.scenes.delete(scene);
    data.errors.set(scene, `logo-${scene}: cannot draw image (${reason(error)})`);
  } else {
    data.image = undefined;
    data.error = `logo: cannot draw image (${reason(error)})`;
  }
  data.art.clear();
  data.kitty = undefined;
  env.changed(data);
}

/**
 * The picture as a Kitty image fitted into `columns` x ROWS cells: each pixel keeps
 * its brightness and its transparency, in the colour `accent`. The picture is sent
 * at its own size; the terminal scales it to the cells.
 */
async function kittyPicture(image: Image, columns: number, accent: readonly [number, number, number]): Promise<LogoPicture | undefined> {
  // Pi keeps the Kitty images that are off screen only up to 32 MiB sent and 64 MiB
  // decoded, and sends an image pushed out again with its data. A picture larger than
  // the cells show is made as small as the cells to reduce its use of that cache.
  const cell = getCellDimensions();
  const fit = Math.min(1, (columns * cell.widthPx) / image.width, (ROWS * cell.heightPx) / image.height);
  const w = Math.max(1, Math.round(image.width * fit));
  const h = Math.max(1, Math.round(image.height * fit));
  // ImageScript resamples with premultiplied alpha and returns straight RGB.
  const tinted = image.clone();
  if (fit < 1) tinted.resize(w, h);
  const pixels = tinted.bitmap;
  for (let i = 0; i < pixels.length; i += 4) {
    const light = pixels[i]! * 0.299 + pixels[i + 1]! * 0.587 + pixels[i + 2]! * 0.114;
    const brightness = light / 255;
    for (let c = 0; c < 3; c++) pixels[i + c] = Math.round(accent[c]! * brightness);
  }
  const png = await tinted.encodePNG();
  const result = renderImage(Buffer.from(png).toString("base64"), { widthPx: w, heightPx: h }, {
    maxWidthCells: columns,
    maxHeightCells: ROWS,
    imageId: allocateImageId(),
    moveCursor: false,
  });
  if (!result) return undefined;
  return { lines: [result.sequence, ...Array.from({ length: result.rows - 1 }, () => "")], columns: result.columns };
}

/**
 * The picture in octants (2 x 4 dots a cell; a dot is square on screen), fitted into
 * `columns` x ROWS cells. A dot is transparent where the picture is, and otherwise
 * keeps the picture's brightness. A cell sets its opaque dots and leaves its
 * transparent ones, which show the screen; a cell without transparent dots splits
 * them into a bright and a dark set instead.
 */
function octantArt(image: Image, columns: number): LogoCell[][] {
  const scale = Math.min((columns * 2) / image.width, (ROWS * 4) / image.height);
  const w = Math.max(1, Math.round(image.width * scale));
  const h = Math.max(1, Math.round(image.height * scale));
  const pixels = image.clone().resize(w, h).bitmap;
  /** The dot's brightness, or none when it is transparent. */
  const tone = (x: number, y: number): number | undefined => {
    if (x >= w || y >= h) return undefined;
    const i = (y * w + x) * 4;
    const alpha = pixels[i + 3]!;
    if (alpha < 128) return undefined;
    return (pixels[i]! * 0.299 + pixels[i + 1]! * 0.587 + pixels[i + 2]! * 0.114) / 255;
  };
  const average = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const rows: LogoCell[][] = [];
  for (let row = 0; row * 4 < h; row++) {
    const line: LogoCell[] = [];
    for (let col = 0; col * 2 < w; col++) {
      const values = Array.from({ length: 8 }, (_, i) => tone(col * 2 + (i % 2), row * 4 + Math.floor(i / 2)));
      const opaque = values.filter((value) => value !== undefined);
      let mask = 0;
      if (opaque.length < 8) {
        values.forEach((value, i) => {
          if (value !== undefined) mask |= 1 << i;
        });
        line.push({ glyph: OCTANTS[mask]!, fg: opaque.length ? average(opaque) : undefined });
        continue;
      }
      const low = Math.min(...opaque);
      const high = Math.max(...opaque);
      // A cell of one brightness (within a step of the picture's 8 bits) sets all its dots.
      const mid = high - low < 1 / 255 ? low : (low + high) / 2;
      const bright: number[] = [];
      const dark: number[] = [];
      opaque.forEach((value, i) => {
        if (value >= mid) {
          mask |= 1 << i;
          bright.push(value);
        } else {
          dark.push(value);
        }
      });
      line.push({ glyph: OCTANTS[mask]!, fg: average(bright), bg: dark.length ? average(dark) : undefined });
    }
    rows.push(line);
  }
  return rows;
}
