/** STAT > EFFECTS. Select a change, not a line of diff output. */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { contextData, onInputDiscard } from "../features/context.ts";
import { framed } from "../screen/frame.ts";
import { Lines } from "../screen/lines.ts";
import type { MessageGap, RequestSnapshot } from "../state/request-context.ts";
import { alignedRow, ListLines, Selection, withCursor } from "./common.ts";
import { type PanelEnv, registerPanel } from "./registry.ts";
import { cleanText, hunkLines, signedLines } from "./text-diff.ts";
import { toolDefinitionLines } from "./tool-definition.ts";

interface Effect {
  group: "SYSTEM" | "TOOLS" | "MESSAGES";
  name: string;
  sign: "+" | "−" | "~";
  hidden?: boolean;
  delta: number;
  amount: string;
  render(t: Theme, width: number): string[];
}

const number = (n: number) => n.toLocaleString("en-US");
const delta = (n: number) => n === 0 ? "±0" : (n < 0 ? "−" : "+") + number(Math.abs(n));
const pair = (a: number, b: number) => number(a) + " → " + number(b) + " tok";
const sign = (left: boolean, right: boolean) => !left ? "+" : right ? "~" : "−";

function messageLines(gaps: readonly MessageGap[], label: string, t: Theme, width: number): string[] {
  const lines: string[] = [];
  let common = 0;
  for (const { before, after, common: skipped, hunks } of gaps) {
    common += skipped;
    const selected = (p: { label: string }) => p.label === label;
    if (!before.some(selected) && !after.some(selected)) continue;
    if (lines.length && common) lines.push(t.fg("dim", `   ··· ${number(common)} unchanged message${common === 1 ? "" : "s"} ···`));
    common = 0;
    const together = before.length > 0 && after.length > 0;
    for (const [parts, mark, color] of [[before, "−", "error"], [after, "+", "success"]] as const) {
      for (const part of parts) {
        if (!together && !selected(part)) continue;
        const heading = t.fg(color, " " + mark + " ") + t.fg("muted", t.bold(part.label));
        lines.push(alignedRow(heading, t.fg("muted", number(part.tokens) + " tok"), width));
        if ("text" in part && typeof part.text === "string" && part.text) {
          for (const line of signedLines(t, width, mark, part.text.split("\n"))) lines.push(line);
        }
      }
    }
    if (hunks) {
      for (const line of hunkLines(t, width, hunks)) lines.push(line);
    }
  }
  return lines;
}

function effects(input: RequestSnapshot): Effect[] {
  const rows: Effect[] = [];
  for (const part of input.system) {
    // Detached blocks may tokenize differently at their boundaries. Never
    // show a pair of sizes that disagrees with the effect in the list.
    let amount = delta(part.delta) + " tok";
    if (part.before.length && part.after.length) {
      const a = input.counter.count(part.before.join("\n"));
      const b = input.counter.count(part.after.join("\n"));
      if (b - a === part.delta) amount = pair(a, b);
    }
    rows.push({
      group: "SYSTEM", name: cleanText(part.name), sign: sign(!!part.before.length, !!part.after.length),
      delta: part.delta, amount,
      render: (t, width) => signedLines(t, width, "−", part.before).concat(signedLines(t, width, "+", part.after)),
    });
  }
  for (const tool of input.tools) {
    rows.push({
      group: "TOOLS", name: cleanText(tool.name), sign: sign(!!tool.before, !!tool.after), hidden: tool.hidden,
      delta: tool.newTokens - tool.oldTokens, amount: (tool.hidden ? "HIDDEN  " : "") + pair(tool.oldTokens, tool.newTokens),
      render: (t, width) => toolDefinitionLines(t, width, tool.before, tool.after),
    });
  }
  for (const [name, difference] of input.deltas) {
    if (name === "TOOLS" || name === "SYSTEM") continue;
    const has = (side: "before" | "after") => input.conversation.some((gap) => gap[side].some((p) => p.label === name));
    const before = input.beforeParts.find((part) => part.label === name)?.tokens ?? 0;
    const after = input.contextParts.find((part) => part.label === name)?.tokens ?? 0;
    rows.push({
      group: "MESSAGES", name, sign: sign(has("before"), has("after")), delta: difference, amount: pair(before, after),
      render: (t, width) => messageLines(input.conversation, name, t, width),
    });
  }
  return rows;
}

/** The two panels may be used separately. Keep the pick with the input, never the reverse. */
interface View { rows: Effect[]; index: number }
const views = new WeakMap<RequestSnapshot, View>();
function view(env: PanelEnv): View | undefined {
  const input = contextData(env.state).last;
  if (!input) return;
  let current = views.get(input);
  if (!current) {
    current = { rows: effects(input), index: 0 };
    views.set(input, current);
  }
  return current;
}

registerPanel("effectlist", (env) => {
  const id = "effectlist";
  const selection = new Selection(
    () => view(env)?.rows.map((_, i) => i) ?? [],
    (index) => { const current = view(env); if (current) current.index = index; },
    () => view(env)?.index,
  );
  const body = new ListLines(selection, (width) => {
    selection.reset();
    const t = env.theme();
    const data = contextData(env.state);
    const current = view(env);
    if (!current?.rows.length) {
      const message = data.captureWarning ?? (data.observing ? "counting" : current ? "no changes" : "no input observed");
      return [t.fg(data.captureWarning ? "warning" : "dim", " -- " + message + " --")];
    }
    const lines: string[] = [];
    const room = Math.max(0, width - 1);
    current.rows.forEach((row, i) => {
      if (row.group !== current.rows[i - 1]?.group) {
        const section = current.rows.filter((entry) => entry.group === row.group);
        const total = section.reduce((n, entry) => n + entry.delta, 0);
        lines.push(alignedRow(t.fg("muted", t.bold(row.group)), section.length > 1 ? t.fg("dim", delta(total)) : "", room));
      }
      selection.place(i, lines.length, 1);
      const name = i === current.index ? t.fg("accent", t.bold(row.name)) : t.fg("text", row.name);
      const mark = t.fg(row.sign === "+" ? "success" : row.sign === "−" ? "error" : "muted", row.sign);
      const amount = t.fg(i === current.index ? "accent" : "muted", delta(row.delta));
      lines.push(alignedRow(" " + mark + " " + name, (row.hidden ? t.fg("dim", "hidden ") : "") + amount, room));
    });
    return withCursor(env, selection, id, lines);
  }, () => [contextData(env.state).version, selection.selectedKey, env.focused(id)]);
  const panel = framed(env.theme, () => "EFFECTS  Δ tok", body, "top", () => env.focused(id));
  panel.scroll?.setScrollbar("always");
  selection.scrollIn(panel.scroll);
  onInputDiscard(env.state, () => { body.invalidate(); panel.scroll?.scrollToStart(); });
  return { ...panel, list: selection };
});

registerPanel("effectdetail", (env) => {
  const picked = () => {
    const current = view(env);
    return current?.rows[current.index];
  };
  const title = () => {
    const row = picked();
    return row ? (row.group === "TOOLS" ? "TOOL" : row.group) + "  " + row.name : "EFFECT";
  };
  let index: number | undefined;
  const body = new Lines((width) => {
    const current = view(env);
    if (index !== current?.index) panel.scroll?.scrollToStart();
    index = current?.index;
    return picked()?.render(env.theme(), width) ?? [];
  }, () => [contextData(env.state).version, view(env)?.index]);
  const panel = framed(env.theme, title, body, "top", () => env.focused("effectdetail"), undefined, {
    render: (width) => {
      const t = env.theme();
      return alignedRow(t.fg("accent", t.bold(title())), t.fg("muted", picked()?.amount ?? ""), width);
    },
  });
  onInputDiscard(env.state, () => { body.invalidate(); panel.scroll?.scrollToStart(); });
  return panel;
});
