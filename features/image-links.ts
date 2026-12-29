/**
 * Markdown image links in a message body, turned into terminal image lines.
 *
 * Pi's markdown rendering never draws an image link: pi-tui's components/markdown.js
 * has no image token case, so the link falls through to plain text and only its alt
 * text shows. Lines that already hold an image do pass through untouched — markdown.js
 * skips wrapping and background fills for them. So a markdown transformer can swap a
 * link for the image lines themselves and pi draws them.
 *
 * This module holds no pie-boy state and calls no pi API: reading the file and encoding
 * the image are passed in, which keeps the rewriting testable on its own.
 */

import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * MIME type by extension, for the formats pi-tui's Image draws (PNG, JPEG, GIF, WebP).
 * A link to any other file is left as a link.
 */
const IMAGE_TYPES: ReadonlyMap<string, string> = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
]);

/** The MIME type of an image file, from its extension; undefined for other files. */
export function imageType(path: string): string | undefined {
  return IMAGE_TYPES.get(path.slice(path.lastIndexOf(".") + 1).toLowerCase());
}

/**
 * Matches a line that is nothing but an image link.
 *
 * An image occupies whole rows: pi-tui's compositeTuiLine() drops an overlay onto an
 * image row and mangles an image line placed anywhere but column 0, so an image cannot
 * sit inside a line of prose. Links inside prose stay as they are.
 */
const STANDALONE_IMAGE_RE =
  /^[ \t]*!\[([^\]]*)\]\([ \t]*(<[^>\n]*>|[^()\s]+)(?:[ \t]+"[^"\n]*"|[ \t]+'[^'\n]*')?[ \t]*\)[ \t]*$/;

/**
 * Zero-width space. Pi re-parses the transformed body as markdown, and markdown drops
 * blank lines, so the empty rows pi-tui returns below an image would vanish and the
 * image would overlap whatever follows. A paragraph of zero-width spaces separated by
 * hard breaks keeps those rows: it renders one line per entry, with nothing visible.
 */
const ZERO_WIDTH = "\u200b";

/**
 * A fence of a code block: its run of three or more ` or ~, and what follows on the line.
 * Any indentation is taken, unlike CommonMark's three spaces at most: the lines of a
 * list item are indented, and its fences with them.
 */
const FENCE_RE = /^[ \t]*(`{3,}|~{3,})(.*)$/;

export interface ImageLinkOptions {
  /** Columns available for the image. */
  width: number;
  /** Directory relative paths resolve against. */
  cwd: string;
  /**
   * Renders a local image as terminal lines, or undefined when it cannot. The caller
   * caches: a streaming reply runs the transformer again on every update.
   */
  renderImage: (path: string, width: number) => readonly string[] | undefined;
}

/**
 * Resolves a link target to a local image file, or undefined when the target is not one
 * (a remote or data URL, or a file that is not an image).
 */
export function localImageTarget(target: string, cwd: string): string | undefined {
  let text = target.trim();
  if (text.startsWith("<") && text.endsWith(">")) text = text.slice(1, -1).trim();
  if (text === "") return undefined;
  // A windows drive letter looks like a URL scheme, so it is checked first.
  const windowsDrive = /^[a-zA-Z]:[\\/]/.test(text);
  // data: and anything fetched over the network cannot be read within the transformer.
  if (!windowsDrive && /^[a-z][a-z0-9+.-]*:/i.test(text) && !/^file:/i.test(text)) return undefined;
  let path: string;
  if (!windowsDrive && /^file:/i.test(text)) {
    try {
      path = fileUrlToPath(text);
    } catch {
      return undefined;
    }
  } else {
    path = decodePercent(text);
  }
  if (path === "") return undefined;
  if (imageType(path) === undefined) return undefined;
  const file = isAbsolute(path) ? path : resolve(cwd, path);
  // Check after decoding and resolving: a relative link can inherit a UNC working directory.
  if (process.platform === "win32" && /^[\\/]{2}/.test(file) && !/^\\\\\?\\[a-z]:\\/i.test(file)) return undefined;
  return file;
}

/** A file:// URL as a local path. A file on another host is not read: the URL parser makes `localhost` no host. */
function fileUrlToPath(text: string): string {
  const url = new URL(text);
  if (url.hostname !== "") throw new Error("remote file url");
  return fileURLToPath(url);
}

/** Percent-decoded text, or the text itself when it does not decode. */
function decodePercent(text: string): string {
  if (!text.includes("%")) return text;
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * The body with every standalone image link replaced by its image lines.
 *
 * A link that cannot be drawn — remote, unreadable, or inside prose or a code block —
 * is left alone, so pi renders it as before and its alt text still shows.
 */
export function replaceImageLinks(markdown: string, options: ImageLinkOptions): string {
  if (!markdown.includes("![")) return markdown;
  const lines = markdown.split("\n");
  let fence: string | undefined;
  let changed = false;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const hasCr = line.endsWith("\r");
    const body = hasCr ? line.slice(0, -1) : line;
    const fenceMatch = FENCE_RE.exec(body);
    if (fence !== undefined) {
      // As marked (Pi's markdown) closes a code block: a run of the opening's character, at
      // least as long, with no info string after it (marked also takes more ` or ~).
      const [, run, rest] = fenceMatch ?? [];
      if (run && run[0] === fence[0] && run.length >= fence.length && /^[`~]*\s*$/.test(rest!)) fence = undefined;
      continue;
    }
    // A backtick fence's info string has no backtick; a line with one is not a fence.
    if (fenceMatch && !(fenceMatch[1]![0] === "`" && fenceMatch[2]!.includes("`"))) {
      fence = fenceMatch[1]!;
      continue;
    }
    const match = STANDALONE_IMAGE_RE.exec(body);
    if (!match) continue;
    const path = localImageTarget(match[2]!, options.cwd);
    if (path === undefined) continue;
    const rendered = options.renderImage(path, options.width);
    if (rendered === undefined || rendered.length === 0) continue;
    lines[index] = imageBlock(rendered) + (hasCr ? "\r" : "");
    changed = true;
  }
  return changed ? lines.join("\n") : markdown;
}

/**
 * An image as markdown that keeps the rows it needs.
 *
 * pi-tui returns one line per row: the escape sequence on one of them (the first for
 * Kitty; the last for iTerm2, which moves the cursor up to the image's top first), the
 * others empty. Markdown drops empty lines, so every row but the sequence's holds a
 * zero-width space: the first row is a paragraph, and the rows after the next one are a
 * second paragraph of hard breaks. Markdown puts one blank line between the two, which
 * covers the second row. The second paragraph holds one row at least: without it there
 * is no blank line either.
 */
function imageBlock(rendered: readonly string[]): string {
  if (rendered.length <= 1) return rendered[0] ?? "";
  const sequence = rendered.findIndex((line) => line !== "");
  // The second row is the blank line between the paragraphs and can hold nothing: a
  // sequence there goes on the row after it.
  const at = sequence === 1 ? 2 : sequence;
  const rows = Array.from({ length: Math.max(3, rendered.length) }, (_, index) => (index === at ? rendered[sequence]! : ZERO_WIDTH));
  return `${rows[0]}\n\n${rows.slice(2).join("  \n")}`;
}
