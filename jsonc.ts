/**
 * JSON, and JSONC (JSON with comments and trailing commas), read for config.ts with
 * jsonc-parser. As JSON.parse, a key written twice in one object has the later value,
 * and __proto__ is a key like any other; unlike it, `note` is told where a key is
 * written twice, and an error names the line and column.
 *
 * The keys of an object are also kept in the order the file has them (writtenKeys),
 * which Object.keys does not give: it puts keys such as "1" and "2" first.
 */
import { type Node, type ParseError, parseTree, printParseErrorCode } from "jsonc-parser";

/** The keys of each object made by writtenObject, in the order they were given. */
const written = new WeakMap<object, readonly string[]>();

/**
 * An object of `entries`, whose keys writtenKeys gives in their order. A key given twice
 * has the later value, in the place of the first.
 */
export function writtenObject(entries: Iterable<readonly [string, unknown]>): Record<string, unknown> {
  const object: Record<string, unknown> = {};
  const keys: string[] = [];
  for (const [key, value] of entries) {
    if (!Object.hasOwn(object, key)) keys.push(key);
    Object.defineProperty(object, key, { value, enumerable: true, writable: true, configurable: true });
  }
  written.set(object, keys);
  return object;
}

/** The keys of `object` in the order its file has them; Object.keys for an object not read from a file. */
export function writtenKeys(object: object): readonly string[] {
  return written.get(object) ?? Object.keys(object);
}

export function parseJsonText(text: string, jsonc: boolean, note: (message: string) => void = () => {}): unknown {
  const place = (offset: number): string => {
    const before = text.slice(0, offset).split("\n");
    return "line " + before.length + ", column " + (before.at(-1)!.length + 1) + ": ";
  };
  const errors: ParseError[] = [];
  const tree = parseTree(text, errors, { disallowComments: !jsonc, allowTrailingComma: jsonc, allowEmptyContent: false });
  const error = errors[0];
  // ValueExpected reads "value expected".
  if (error) throw new Error(place(error.offset) + printParseErrorCode(error.error).replace(/(?<=[a-z])(?=[A-Z])/g, " ").toLowerCase());
  const value = (node: Node): unknown => {
    if (node.type === "array") return node.children!.map(value);
    if (node.type !== "object") return node.value;
    const seen = new Set<string>();
    return writtenObject(node.children!.map((property) => {
      const [key, item] = property.children!;
      const name = key!.value as string;
      if (seen.has(name)) note(place(key!.offset) + JSON.stringify(name) + " is written twice; the later one is used");
      seen.add(name);
      return [name, value(item!)] as const;
    }));
  };
  return value(tree!);
}
