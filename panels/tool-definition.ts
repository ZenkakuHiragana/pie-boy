/**
 * A tool definition as INV > TOOLS and STAT > EFFECTS draw it, the same way in both:
 * DESCRIPTION, PARAMETERS and OPTIONS. Given one side, the whole definition; given
 * both, only what changed, with the names and types that tell what the change is about.
 *
 * PARAMETERS is a table of three columns, one argument per block: the name with
 * required / optional under it, the type with the value's constraints under it, and
 * the description. A schema this table cannot show completely is shown as JSON, and
 * compared as JSON when either side is one.
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { cleanText, diffLines } from "./text-diff.ts";

export interface Definition {
  description: string;
  parameters: unknown;
  constrainedSampling?: unknown;
}

type Sign = " " | "−" | "+";
type Role = "name" | "required" | "optional" | "type" | "text" | "field";
/** A text in a cell; a field's text starts with its key, `key` characters long. */
type Item = { text: string; role: Role; key?: number };
/** A block of the three columns, or with `wide`, rows across them. */
type Block = { sign: Sign; left?: Item[]; middle?: Item[]; right?: Item[]; wide?: Item[] };
/** A block, or a blank line between two. */
type Row = Block | "gap";
type Fields = Record<string, unknown>;
type Schema = { properties: Record<string, Fields>; required?: string[]; additionalProperties?: boolean };

const GAP = "  ";
/** The description column keeps this width, or a third of a narrower table; the name and type columns wrap to leave it. */
const MIN_DESCRIPTION = 16;
const ARG_KEYS = ["type", "description", "minimum", "maximum", "minLength", "maxLength", "enum"];
const TYPES = ["string", "number", "integer", "boolean"];

/** The definition's lines in `width` cells: whole for one side, the changes for two. */
export function toolDefinitionLines(t: Theme, width: number, before: Definition | undefined, after: Definition | undefined): string[] {
  const sections: string[][] = [];
  const add = (label: string, lines: string[]) => {
    if (lines.length) sections.push([heading(t, width, label), ...lines]);
  };
  if (!before || !after) {
    const def = before ?? after;
    if (!def) return [];
    const description = clean(def.description ?? "");
    if (description) add("DESCRIPTION", wrap(description, width - 3).map((line) => `   ${t.fg("text", line)}`));
    add("PARAMETERS", wholeParameters(t, width, def.parameters));
    if (def.constrainedSampling !== undefined) add("OPTIONS", table(t, width, [{ sign: " ", wide: [field("constrainedSampling", def.constrainedSampling)] }]));
  } else {
    const [a, b] = [clean(before.description ?? ""), clean(after.description ?? "")];
    if (a !== b) add("DESCRIPTION", diffLines(t, width, a, b));
    add("PARAMETERS", changedParameters(t, width, before.parameters, after.parameters));
    add("OPTIONS", table(t, width, sides(before.constrainedSampling, after.constrainedSampling, (v) => ({ wide: [field("constrainedSampling", v)] }))));
  }
  return sections.flatMap((lines, i) => (i ? ["", ...lines] : lines)).map((line) => truncateToWidth(line, width, ""));
}

function wholeParameters(t: Theme, width: number, parameters: unknown): string[] {
  if (!tabular(parameters) || !Object.keys(parameters.properties).length)
    return wrap(json(parameters, 2), width - 3).map((line) => `   ${t.fg("muted", line)}`);
  const rows: Block[][] = Object.keys(parameters.properties).map((name) => argRows(name, [[" ", fieldsOf(parameters, name)]], true));
  const root = parameters.additionalProperties;
  if (root !== undefined) rows.push([{ sign: " ", wide: [field("additionalProperties", root)] }]);
  return table(t, width, spaced(rows));
}

function changedParameters(t: Theme, width: number, a: unknown, b: unknown): string[] {
  if (json(a) === json(b)) return [];
  if (tabular(a) && tabular(b)) {
    const rows = keys(a.properties, b.properties).map((name) => {
      const p = Object.hasOwn(a.properties, name) ? fieldsOf(a, name) : undefined;
      const q = Object.hasOwn(b.properties, name) ? fieldsOf(b, name) : undefined;
      if (!p || !q) return argRows(name, [[p ? "−" : "+", (p ?? q)!]], true);
      const changed = keys(p, q).filter((key) => json(p[key]) !== json(q[key]));
      if (!changed.length) return [];
      const pick = (side: Fields, keep: (key: string) => boolean) => Object.fromEntries(Object.entries(side).filter(([key]) => keep(key)));
      // Unchanged constraints are left out; the name, type, need and description stay when the same.
      const same = pick(p, (key) => !changed.includes(key) && ["status", "type", "description"].includes(key));
      return argRows(name, [[" ", same], ["−", pick(p, (key) => changed.includes(key))], ["+", pick(q, (key) => changed.includes(key))]], false);
    });
    rows.push(sides(a.additionalProperties, b.additionalProperties, (v) => ({ wide: [field("additionalProperties", v)] })));
    const shown = table(t, width, spaced(rows));
    if (shown.length) return shown;
  }
  return diffLines(t, width, json(a, 2), json(b, 2), true);
}

/** An argument's blocks; the name goes in the first, and its constraints line up across them. */
function argRows(name: string, blocks: [Sign, Fields][], whole: boolean): Block[] {
  const constraints = blocks.flatMap(([, fields]) => Object.entries(fields).filter(([key]) => !["status", "type", "description"].includes(key)));
  const keyWidth = Math.max(0, ...constraints.map(([key]) => key.length));
  const numberWidth = Math.max(0, ...constraints.map(([, v]) => (typeof v === "number" ? value(v).length : 0)));
  const rows: Block[] = blocks.map(([sign, fields], i) => {
    const left: Item[] = i === 0 ? [{ text: clean(name), role: "name" }] : [];
    if (typeof fields.status === "string") left.push({ text: fields.status, role: fields.status as Role });
    const middle: Item[] = typeof fields.type === "string" ? [{ text: clean(fields.type), role: "type" }] : [];
    for (const [key, v] of Object.entries(fields)) {
      if (["status", "type", "description"].includes(key)) continue;
      const shown = typeof v === "number" ? value(v).padStart(numberWidth) : value(v);
      middle.push({ text: `${key.padEnd(keyWidth)} ${shown}`, role: "field", key: key.length });
    }
    const right: Item[] = typeof fields.description === "string" ? [{ text: clean(fields.description), role: "text" }] : [];
    return { sign, left, middle, right };
  });
  // A changed argument draws only the signed blocks that hold something.
  return whole ? rows : rows.filter((row, i) => i === 0 || [row.left, row.middle, row.right].some((cell) => cell?.length));
}

/** The removed and the added value of one setting, each when it is set. */
function sides(a: unknown, b: unknown, row: (v: unknown) => { wide: Item[] }): Block[] {
  if (json(a) === json(b)) return [];
  return ([["−", a], ["+", b]] as const).filter(([, v]) => v !== undefined).map(([sign, v]) => ({ sign, ...row(v) }));
}

function spaced(groups: Block[][]): Row[] {
  return groups.filter((rows) => rows.length).flatMap((rows, i) => (i ? ["gap" as const, ...rows] : rows));
}

function table(t: Theme, width: number, rows: Row[]): string[] {
  const room = Math.max(1, width - 3);
  const widest = (cell: "left" | "middle") =>
    Math.max(1, ...rows.flatMap((row) => (row === "gap" ? [] : (row[cell] ?? []).map((item) => maxLineWidth(item.text)))));
  let [nameWidth, typeWidth] = [widest("left"), widest("middle")];
  const budget = Math.max(2, room - 2 * GAP.length - Math.min(MIN_DESCRIPTION, Math.floor(room / 3)));
  if (nameWidth + typeWidth > budget) {
    // Half each, or what the other leaves; the name column still holds "required" whole.
    const name = Math.min(nameWidth, Math.max(Math.ceil(budget / 2), budget - typeWidth, Math.min(8, budget - 1)));
    [nameWidth, typeWidth] = [Math.max(1, name), Math.max(1, Math.min(typeWidth, budget - name))];
  }
  const descriptionWidth = Math.max(1, room - nameWidth - typeWidth - 2 * GAP.length);
  const lines: string[] = [];
  // An unchanged description belongs to the whole argument. Let it wrap
  // alongside both changed rows, without pushing those rows below its end.
  let description: string[] = [];
  let offset = 0;
  const column = nameWidth + typeWidth + 2 * GAP.length;
  const flush = () => {
    while (offset < description.length) lines.push(" ".repeat(3 + column) + description[offset++]);
    description = [];
    offset = 0;
  };
  for (const row of rows) {
    if (row === "gap") {
      flush();
      lines.push("");
      continue;
    }
    const cell = (items: Item[] | undefined, w: number) =>
      (items ?? []).flatMap((item) => wrap(item.text, w).map((line, i) => paint(t, row.sign, item, line, i === 0)));
    if (row.wide) {
      flush();
      for (const line of cell(row.wide, room)) lines.push(signed(t, row.sign, line));
      continue;
    }
    const left = cell(row.left, nameWidth), middle = cell(row.middle, typeWidth);
    const right = cell(row.right, descriptionWidth);
    if (row.sign === " ") description = right;
    const height = Math.max(1, left.length, middle.length, row.sign === " " ? 0 : right.length);
    for (let i = 0; i < height; i++) {
      const pad = (line = "", w: number) => line + " ".repeat(Math.max(0, w - visibleWidth(line)));
      const fields = pad(left[i], nameWidth) + GAP + pad(middle[i], typeWidth) + GAP;
      const line = description[offset++];
      if (line) lines.push(signed(t, row.sign, fields) + line);
      else lines.push(signed(t, row.sign, (fields + (right[i] ?? "")).trimEnd()));
    }
  }
  flush();
  return lines;
}

/** A row with its sign; a signed row takes its sign's color, as the text diff's lines do. */
function signed(t: Theme, sign: Sign, line: string): string {
  return sign === " " ? `   ${line}` : t.fg(sign === "+" ? "success" : "error", ` ${sign} ${line}`);
}

function paint(t: Theme, sign: Sign, item: Item, line: string, first: boolean): string {
  if (item.role === "name") return sign === " " ? t.fg("text", t.bold(line)) : t.bold(line);
  if (sign !== " ") return line;
  switch (item.role) {
    case "required":
      return t.fg("accent", line);
    case "optional":
    case "type":
      return t.fg("muted", line);
    case "text":
      return t.fg("text", line);
    case "field": {
      const key = first ? (item.key ?? 0) : 0;
      return t.fg("muted", line.slice(0, key)) + t.fg("text", line.slice(key));
    }
  }
}

function heading(t: Theme, width: number, label: string): string {
  return ` ${t.fg("accent", t.bold(label))} ${t.fg("borderMuted", "─".repeat(Math.max(0, width - label.length - 3)))}`;
}

function field(key: string, v: unknown): Item {
  return { text: `${key} ${value(v)}`, role: "field", key: key.length };
}

/** An argument's need (`status`) and its schema's fields. */
function fieldsOf(schema: Schema, name: string): Fields {
  return { status: schema.required?.includes(name) ? "required" : "optional", ...schema.properties[name] };
}

const isObject = (o: unknown): o is Fields => typeof o === "object" && o !== null && !Array.isArray(o);
const only = (o: unknown, allowed: string[]): o is Fields => isObject(o) && Object.keys(o).every((key) => allowed.includes(key));

/** Whether the table shows the whole schema: an object of plain-valued arguments with the constraints it knows. */
function tabular(p: unknown): p is Schema {
  if (!only(p, ["type", "properties", "required", "additionalProperties"]) || p.type !== "object") return false;
  const { properties, required, additionalProperties } = p;
  return (
    isObject(properties) &&
    (additionalProperties === undefined || typeof additionalProperties === "boolean") &&
    (required === undefined || (Array.isArray(required) && required.every((name) => typeof name === "string" && Object.hasOwn(properties, name)))) &&
    Object.values(properties).every(
      (arg) => only(arg, ARG_KEYS) && TYPES.includes(arg.type as string) && (arg.description === undefined || typeof arg.description === "string"),
    )
  );
}

function keys(a: object, b: object): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])];
}

function value(v: unknown): string {
  return typeof v === "string" ? clean(v) : json(v);
}

/** JSON of any value, even one JSON cannot hold, safe to draw. */
function json(v: unknown, indent?: number): string {
  try {
    return clean(JSON.stringify(v, (_key, x) => (typeof x === "bigint" ? x.toString() : x), indent) ?? String(v));
  } catch {
    return clean(Object.prototype.toString.call(v));
  }
}

/** Text from an extension, safe to draw: a value that is not a string, as a string. */
function clean(text: unknown): string {
  return cleanText(String(text));
}

function wrap(text: string, width: number): string[] {
  return wrapTextWithAnsi(text, Math.max(1, width));
}

function maxLineWidth(text: string): number {
  return Math.max(0, ...text.split("\n").map(visibleWidth));
}
