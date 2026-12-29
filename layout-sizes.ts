/**
 * Moved boundaries, kept for the next time pie-boy starts. Releasing a dragged boundary
 * (screen/layout.ts) gives parts new sizes, and this writes them where the layout on
 * screen came from.
 *
 * A built-in layout (a page with `builtIn`, layout.ts) is written as it is on screen to
 * sizes.json next to the config file, with the built-in layout it was made on. layout.ts
 * shows it while pie-boy has that built-in layout, so a layout that an update to pie-boy
 * changes is shown as the update has it, and the config file keeps only what the user
 * wrote.
 *
 * A layout of the config's `tabs` gets them in its inner tab's `layout` in the config file
 * (config.ts reads it). The layout is used as written, its mistakes shown where they are,
 * so the layout on screen is the file's; a layout without all of those parts (changed
 * since pie-boy read it) is replaced by the one on screen. The file is read again for
 * each moved boundary, whose sizes are written together, and the last saved wins:
 * another Pi's sizes stay unless they are of the same parts. A size replaces the old one
 * in the text, as do what jsonc-parser adds and replaces in JSON and JSONC; in YAML,
 * giving a size to a part that had none, or replacing a layout, writes the whole file
 * again (comments and the order of keys stay). What is written is read back before the
 * file is: a file with a key written twice (the reader takes the later key, the editors
 * the earlier one), or one that would not read back as written (YAML's merge keys, for
 * one), is not written. The file is written in place, so that a
 * link stays a link.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { extname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { applyEdits, type FormattingOptions, modify } from "jsonc-parser";
import { configFiles, parseText } from "./config.ts";
import type { KeptLayout } from "./layout.ts";
import { type Arrangement, type LayoutNode, type LayoutPath, mapArrangement, type Share } from "./screen/layout-rules.ts";
import type { PageDef, PartSize, SizeStore } from "./screen/layout.ts";

/** A config file's text with one change made. */
interface ConfigText {
  /** The text with `item` at `path`, made or replaced. */
  set(path: LayoutPath, item: unknown): string;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What is at `path` in `value`, if anything. */
const at = (value: unknown, path: LayoutPath): unknown =>
  path.reduce<unknown>((node, key) => (typeof node === "object" && node !== null && Object.hasOwn(node, key) ? (node as Record<string | number, unknown>)[key] : undefined), value);

/** A layout as the file has it: a part that cannot be shown is what config.ts read there (LayoutError.raw), with its size. */
function written(layout: Arrangement): unknown {
  return mapArrangement(layout, (part) => {
    if (typeof part !== "object" || !("error" in part)) return part;
    const { raw, size } = part;
    if (size === undefined) return raw as LayoutNode;
    if (typeof raw === "string") return { panel: raw, size };
    return (typeof raw === "object" && raw !== null && !Array.isArray(raw) ? { ...raw, size } : raw) as LayoutNode;
  });
}

/** Give the part at `path` (in a row or column) `size`; a panel id becomes an object with it. */
function setSize(layout: Arrangement, path: LayoutPath, size: Share): void {
  const parent = at(layout, path.slice(0, -1)) as Record<string | number, unknown>;
  const key = path.at(-1)!;
  const part = parent[key];
  parent[key] = typeof part === "string" ? { panel: part, size } : { ...(part as object), size };
}

/** How the file indents and ends its lines, for what is written in it. */
function formatting(text: string): FormattingOptions {
  const indent = /^[ \t]+(?=\S)/m.exec(text)?.[0] ?? "  ";
  const tabs = indent.includes("\t");
  return { insertSpaces: !tabs, tabSize: tabs ? 1 : indent.length, eol: text.includes("\r\n") ? "\r\n" : "\n" };
}

/** JSON and JSONC: a size replaces the old one as it is, and what else jsonc-parser writes is indented as the file is. */
function jsonText(text: string): ConfigText {
  const formattingOptions = formatting(text);
  return { set: (path, item) => applyEdits(text, modify(text, path, item, typeof item === "object" ? { formattingOptions } : {})) };
}

/** YAML that config.ts has read. */
async function yamlText(text: string): Promise<ConfigText> {
  const { isMap, isScalar, isSeq, parseDocument } = await import("yaml");
  const document = parseDocument(text, { uniqueKeys: false });
  const whole = () => document.toString({ lineWidth: 0 });
  /** A key as config.ts reads it: a tab named 2 is the key "2", as in JSON. */
  const name = (key: unknown) => {
    const value = isScalar(key) ? key.value : key;
    return value === null ? "" : typeof value === "object" ? undefined : String(value);
  };
  /** `path` with the keys the file has: its tab 2 is a number, which "2" would not find. The later of keys read alike is the one read. */
  const keys = (path: LayoutPath): unknown[] => {
    let node: unknown = document.contents;
    return path.map((key) => {
      if (isMap(node)) {
        const pair = node.items.findLast((item) => name(item.key) === String(key));
        node = pair?.value;
        return pair ? pair.key : key;
      }
      node = isSeq(node) && typeof key === "number" ? node.items[key] : undefined;
      return key;
    });
  };
  return {
    set: (path, item) => {
      const where = keys(path);
      const node = document.getIn(where, true);
      // A size is replaced in the text, quoted as it was.
      if (typeof item === "string" && isScalar(node) && node.range) {
        const quote = node.type === "PLAIN" ? "" : node.type === "QUOTE_DOUBLE" ? '"' : node.type === "QUOTE_SINGLE" ? "'" : undefined;
        if (quote !== undefined) return text.slice(0, node.range[0]) + quote + item + quote + text.slice(node.range[1]);
      }
      document.setIn(where, item);
      return whole();
    },
  };
}

/** What sizes.json in `folder` keeps, by tab and label: nothing before pie-boy first writes it. */
function readKept(folder: string): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(join(folder, "sizes.json"), "utf8"));
  } catch {
    return {};
  }
}

/** The layouts sizes.json in pie-boy/ in `agentDir` keeps, for layout.ts. */
export function keptLayouts(agentDir = getAgentDir()): KeptLayout {
  const kept = readKept(join(agentDir, "pie-boy"));
  return (tab, label, builtIn) => {
    const entry = at(kept, [tab, label]) as { builtIn: Arrangement; layout: Arrangement } | undefined;
    return entry && isDeepStrictEqual(entry.builtIn, builtIn) ? entry.layout : undefined;
  };
}

/** Keep `layout`, the built-in layout `builtIn` of `label` of `tab` with the sizes moved, in sizes.json in `folder`. */
function keep(folder: string, tab: string, label: string, builtIn: Arrangement, layout: Arrangement): void {
  const kept = readKept(folder);
  kept[tab] = { ...(kept[tab] as object | undefined), [label]: { builtIn, layout } };
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "sizes.json"), JSON.stringify(kept));
}

/** Write the `sizes` of `page` of `tab`, whose layout on screen is `layout`, to its inner tab in the config file in `folder`; throws with why they are not written. */
async function save(folder: string, tab: string, page: PageDef, layout: Arrangement, sizes: readonly PartSize[]): Promise<void> {
  const file = configFiles(folder)[0];
  if (file === undefined) throw new Error(folder + ": no config file");
  const fail = (why: string) => new Error(file + ": " + why);
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (error) {
    throw fail("cannot be read (" + message(error) + ")");
  }
  // Editors on Windows may begin a UTF-8 file with a byte order mark; it is written back.
  const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
  const text = raw.slice(bom.length);
  let twice: string | undefined;
  let value: unknown;
  try {
    value = await parseText(file, text, (note) => {
      twice ??= note;
    });
  } catch (error) {
    throw fail(message(error));
  }
  if (twice !== undefined) throw fail("sizes are saved once each key is written once (" + twice + ")");
  if (!isObject(value)) throw fail("must hold an object");
  const tabs = value.tabs;
  if (tabs !== undefined && !isObject(tabs)) throw fail("tabs: must be an object");
  if (tabs?.[tab] !== undefined && !isObject(tabs[tab])) throw fail("tabs." + tab + ": must be an object");
  if (!isObject(at(tabs, [tab, page.label]))) throw fail("tabs: no inner tab " + tab + " > " + page.label);
  const entry = ["tabs", tab, page.label, "layout"];
  const json = [".json", ".jsonc"].includes(extname(file));
  const parts = sizes.map(({ path, size }): [LayoutPath, unknown] | undefined => {
    const part = [...entry, ...path];
    const node = at(value, part);
    if (isObject(node)) return [[...part, "size"], size];
    if (typeof node === "string") return [part, { panel: node, size }];
    return undefined;
  });
  /** Where each change goes, and what is there then. */
  const changes = parts.every((change): change is [LayoutPath, unknown] => change !== undefined) ? parts : [[entry, written(layout)] as [LayoutPath, unknown]];
  let next = text;
  try {
    for (const change of changes) next = (json ? jsonText(next) : await yamlText(next)).set(...change);
    // The whole file is compared: in YAML, what a merge key gives reads back as written, but what else it gave goes.
    const expected = structuredClone(value);
    for (const [path, item] of changes) (at(expected, path.slice(0, -1)) as Record<string | number, unknown>)[path.at(-1)!] = item;
    if (!isDeepStrictEqual(await parseText(file, next, () => {}), expected)) throw new Error("it would not read back as written");
  } catch (error) {
    throw fail("not written: " + message(error));
  }
  try {
    writeFileSync(file, bom + next);
  } catch (error) {
    throw fail("cannot be written (" + message(error) + ")");
  }
}

/**
 * Keep each moved boundary in pie-boy/ in `agentDir`, where its layout came from. Sizes
 * are written one after another, in the order the boundaries were moved.
 */
export function createSizeStore(agentDir = getAgentDir()): SizeStore {
  const folder = join(agentDir, "pie-boy");
  /** The layout each inner tab shows, with the sizes moved. */
  const shown = new Map<PageDef, Arrangement>();
  let queue: Promise<void> = Promise.resolve();
  return {
    resized(tab, page, sizes) {
      let layout = shown.get(page);
      if (!layout) shown.set(page, (layout = structuredClone(page.layout)));
      for (const { path, size } of sizes) setSize(layout, path, size);
      const own = layout;
      const { builtIn } = page;
      const run = queue.then(() => (builtIn ? keep(folder, tab, page.label, builtIn, own) : save(folder, tab, page, own, sizes)));
      queue = run.catch(() => {});
      return run;
    },
  };
}
