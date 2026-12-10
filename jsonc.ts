/**
 * JSON, and JSONC (JSON with comments and trailing commas), read for config.ts with
 * jsonc-parser. As JSON.parse, a key written twice in one object has the later value,
 * and __proto__ is a key like any other; unlike it, `note` is told where a key is
 * written twice, and an error names the line and column.
 */
import { type Node, type ParseError, parseTree, printParseErrorCode } from "jsonc-parser";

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
    const object: Record<string, unknown> = {};
    for (const property of node.children!) {
      const [key, item] = property.children!;
      const name = key!.value as string;
      if (Object.hasOwn(object, name)) note(place(key!.offset) + JSON.stringify(name) + " is written twice; the later one is used");
      Object.defineProperty(object, name, { value: value(item!), enumerable: true, writable: true, configurable: true });
    }
    return object;
  };
  return value(tree!);
}
