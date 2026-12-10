/**
 * JSON, and JSONC (JSON with comments and trailing commas), read for config.ts. As
 * JSON.parse, a key written twice in one object has the later value; unlike it, `note`
 * is told where, and an error names the line and column. Objects have no prototype, so
 * that a key like __proto__ is a key.
 */

class JsonTextError extends Error {}

/** A JSON number, matched where the reading is. */
const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

const ESCAPES: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };

export function parseJsonText(text: string, jsonc: boolean, note: (message: string) => void = () => {}): unknown {
  let at = 0;
  const place = (where: number): string => {
    const before = text.slice(0, where).split("\n");
    return "line " + before.length + ", column " + (before.at(-1)!.length + 1) + ": ";
  };
  const fail = (message: string, where = at): never => {
    throw new JsonTextError(place(where) + message);
  };
  /** Skip spaces, and comments in JSONC. */
  const space = (): void => {
    for (;;) {
      const ch = text[at];
      if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") at++;
      else if (jsonc && text.startsWith("//", at)) {
        const end = text.indexOf("\n", at);
        at = end < 0 ? text.length : end + 1;
      } else if (jsonc && text.startsWith("/*", at)) {
        const end = text.indexOf("*/", at + 2);
        if (end < 0) fail("a comment is not closed");
        at = end + 2;
      } else return;
    }
  };
  const expect = (ch: string): void => {
    if (text[at] !== ch) fail(text[at] === undefined ? ch + " expected, but the text ends" : ch + " expected");
    at++;
  };
  const string = (): string => {
    const start = at;
    expect('"');
    let result = "";
    for (;;) {
      const ch = text[at];
      if (ch === undefined) return fail("a string is not closed", start);
      if (ch === '"') {
        at++;
        return result;
      }
      if (ch < " ") fail("a control character in a string");
      if (ch !== "\\") {
        result += ch;
        at++;
        continue;
      }
      const escape = text[at + 1];
      if (escape !== undefined && Object.hasOwn(ESCAPES, escape)) {
        result += ESCAPES[escape];
        at += 2;
      } else if (escape === "u" && /^[0-9a-fA-F]{4}$/.test(text.slice(at + 2, at + 6))) {
        result += String.fromCharCode(parseInt(text.slice(at + 2, at + 6), 16));
        at += 6;
      } else fail("an invalid escape in a string");
    }
  };
  const value = (): unknown => {
    space();
    const ch = text[at];
    if (ch === "{") {
      at++;
      const object: Record<string, unknown> = Object.create(null);
      space();
      if (text[at] === "}") {
        at++;
        return object;
      }
      for (;;) {
        space();
        // A trailing comma, in JSONC.
        if (jsonc && text[at] === "}") {
          at++;
          return object;
        }
        const keyAt = at;
        if (text[at] !== '"') fail("a key in double quotes expected");
        const key = string();
        if (Object.hasOwn(object, key)) note(place(keyAt) + '"' + key + '" is written twice; the later one is used');
        space();
        expect(":");
        object[key] = value();
        space();
        if (text[at] !== ",") {
          expect("}");
          return object;
        }
        at++;
      }
    }
    if (ch === "[") {
      at++;
      const array: unknown[] = [];
      space();
      if (text[at] === "]") {
        at++;
        return array;
      }
      for (;;) {
        space();
        if (jsonc && text[at] === "]") {
          at++;
          return array;
        }
        array.push(value());
        space();
        if (text[at] !== ",") {
          expect("]");
          return array;
        }
        at++;
      }
    }
    if (ch === '"') return string();
    NUMBER.lastIndex = at;
    const number = NUMBER.exec(text);
    if (number) {
      at += number[0].length;
      return Number(number[0]);
    }
    for (const [word, result] of [["true", true], ["false", false], ["null", null]] as const) {
      if (text.startsWith(word, at)) {
        at += word.length;
        return result;
      }
    }
    return fail(ch === undefined ? "a value expected, but the text ends" : "a value expected");
  };
  const result = value();
  space();
  if (at < text.length) fail("more text after the value");
  return result;
}

