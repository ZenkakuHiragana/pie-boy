/** Plain unified hunks. Diff raw lines before wrapping to the current terminal width. */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { changeRanges, textHunks, type TextHunk } from "../state/context-diff.ts";
import { sanitize } from "../state/core.ts";

export function cleanText(text: string): string {
  return sanitize(text).replace(/\t/g, "    ").replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "");
}

export function signedLines(t: Theme, width: number, sign: "−" | "+" | " ", lines: readonly string[]): string[] {
  const color = sign === "+" ? "success" : sign === "−" ? "error" : "muted";
  return lines.flatMap((raw) => wrapTextWithAnsi(cleanText(raw) || " ", Math.max(1, width - 3))
    .map((part, i) => t.fg(color, (i ? "   " : " " + sign + " ") + part)));
}

export function hunkLines(t: Theme, width: number, hunks: readonly TextHunk[]): string[] {
  const out: string[] = [];
  for (const hunk of hunks) {
    if (typeof hunk === "number") {
      out.push(t.fg("dim", "   ··· " + hunk.toLocaleString("en-US") + (hunk === 1 ? " line" : " lines") + " ···"));
    } else {
      for (const line of signedLines(t, width, "−", hunk.removed)) out.push(line);
      for (const line of signedLines(t, width, "+", hunk.added)) out.push(line);
    }
  }
  return out;
}

export function diffLines(t: Theme, width: number, before: string, after: string, json = false): string[] {
  if (!json) return hunkLines(t, width, textHunks(before, after));
  const a = before.split("\n"), b = after.split("\n");
  const out: string[] = [];
  let end = 0;
  for (const r of changeRanges(a, b)) {
    // A JSON leaf is meaningless without the field it belongs to. Keep the
    // enclosing keys, not long unchanged sibling values, beside the change.
    let indent = Math.max(a[r.a]?.search(/\S/) ?? 0, b[r.b]?.search(/\S/) ?? 0);
    const parents: string[] = [];
    for (let i = r.a - 1; i >= end && indent > 0; i--) {
      const line = a[i]!;
      const col = line.search(/\S/);
      if (col < indent && /[{\[]$/.test(line)) {
        indent = col;
        if (col) parents.unshift(line);
      }
    }
    for (const line of signedLines(t, width, " ", parents)) out.push(line);
    for (const line of signedLines(t, width, "−", a.slice(r.a, r.endA))) out.push(line);
    for (const line of signedLines(t, width, "+", b.slice(r.b, r.endB))) out.push(line);
    end = r.endA;
  }
  return out;
}
