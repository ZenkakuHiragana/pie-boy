/** TERM LOG's execution history, also used by CHAT when enabled. */
import { ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import { setStartedAt } from "../pi-internals.ts";
import { ItemList } from "../screen/item-list.ts";
import { toolData } from "../features/tools.ts";
import { type LogItem, toggleLog } from "../state/tools.ts";
import { itemListPanel, Selection, withCursor } from "./common.ts";
import { type PanelEnv, registerPanel } from "./registry.ts";

registerPanel("toollog", (env) => {
  const selection = new (class extends Selection {
    /** The default is the newest call, the last. */
    protected override unselected(): number {
      return this.keys().length - 1;
    }
  })(
    // A call keeps its id when the log is built again (a move in the tree).
    () => toolData(env.state).log.map((item) => item.id),
    (index) => {
      const item = toolData(env.state).log[index];
      if (item) toggleLog(item);
    },
  );
  const calls = new CallComponents(env);
  const list = new ItemList<LogItem>({
    items: () => toolData(env.state).log,
    // One column for the cursor.
    draw: (item, _index, width) => calls.lines(item, Math.max(1, width - 1)),
    empty: () => [env.theme().fg("dim", " -- no tool calls yet --")],
    follow: "end",
    theme: env.theme,
    begin: () => {
      selection.reset();
      calls.begin(toolData(env.state).log);
    },
    placed: (index, top, height) => selection.place(index, top, height),
    decorate: (rows) => withCursor(env, selection, "toollog", rows),
    // A click on a call expands or collapses it, as Enter does.
    click: (index) => {
      selection.pick(index);
      selection.activate();
    },
    invalidate: () => calls.invalidate(),
  });
  const title = () => {
    // Counted over the calls in this log (top-level calls only), unlike TOOL LOG.
    const data = toolData(env.state);
    return `EXEC LOG  ✓ ${data.logOk} ✗ ${data.logFailed}`;
  };
  return itemListPanel(env, "toollog", title, list, selection);
});

/**
 * The execution log's calls, each drawn by Pi's own ToolExecutionComponent with the
 * renderers the transcript would have used, so the log looks like Pi's transcript. A
 * call's arguments and result are Pi's (state/tools.ts); no images are drawn. While
 * the tabs are shown, shell/tool-images.ts turns them off in the transcript too,
 * unless it cannot find the transcript's tool blocks.
 *
 * A component is made when its call is drawn and let go when a frame does not draw
 * it, unless the call runs. A running call's renderer ticks its clock on a timer that
 * stops only once it draws a final result, so a component that drew the call running
 * draws it finished once more as the call ends or leaves the log (ToolData.clocks),
 * whether or not the panel is drawn then.
 */
interface CallEntry {
  component: ToolExecutionComponent;
  /** The item's version the component shows. */
  version: number;
  expanded: boolean;
  /** The frame that drew it last. */
  frame: number;
  width: number;
  /** It drew the call running: its renderer's clock ticks. */
  running: boolean;
  stop: () => void;
}

class CallComponents {
  private readonly components = new Map<LogItem, CallEntry>();
  private frame = 0;

  constructor(private readonly env: PanelEnv) {}

  /** A frame begins: let go of the components the last frame did not draw, of finished calls or calls not in `log`. */
  begin(log: readonly LogItem[]): void {
    const last = this.frame++;
    let inLog: Set<LogItem> | undefined;
    for (const [item, entry] of this.components) {
      if (entry.frame >= last) continue;
      const finished = !!item.result && !item.partial;
      if (!finished && (inLog ??= new Set(log)).has(item)) continue;
      entry.stop();
      this.components.delete(item);
    }
  }

  lines(item: LogItem, width: number): readonly string[] {
    const entry = this.entryFor(item);
    if (!entry) return [];
    entry.width = width;
    const lines = entry.component.render(width);
    if (!item.result || item.partial) {
      entry.running = true;
      const clocks = toolData(this.env.state).clocks;
      let stops = clocks.get(item);
      if (!stops) clocks.set(item, (stops = new Set()));
      stops.add(entry.stop);
    }
    return lines;
  }

  invalidate(): void {
    for (const entry of this.components.values()) entry.component.invalidate();
  }

  private entryFor(item: LogItem): CallEntry | undefined {
    let entry = this.components.get(item);
    if (!entry) {
      const tui = this.env.tui();
      if (!tui) return undefined;
      const renderers = this.env.renderersFor(item.name);
      const component = new ToolExecutionComponent(item.name, item.id, item.args, { showImages: false }, renderers, tui, this.env.cwd());
      // As Pi does: a running call is marked started with its arguments complete
      // (renderers may then preview, e.g. edit reads the file for its diff); a
      // finished call only gets its result, as when Pi rebuilds the transcript.
      if (!item.result || item.partial) {
        // The component may be made long after the call started; Pi's renderers
        // start their clock (startToolTimer) at the first render unless the state
        // already holds a start time.
        if (item.startedAt !== undefined) setStartedAt(component, item.startedAt);
        component.markExecutionStarted();
        component.setArgsComplete();
      }
      const made: CallEntry = {
        component,
        version: -1,
        expanded: false,
        frame: this.frame,
        width: 1,
        running: false,
        // Draws the call finished once, which stops the renderer's clock; the lines are not shown.
        stop: () => {
          if (!made.running) return;
          made.running = false;
          made.component.updateResult(item.result && !item.partial ? item.result : { content: [], isError: false }, false);
          made.component.render(made.width);
          made.version = item.version;
        },
      };
      entry = made;
      this.components.set(item, entry);
    }
    entry.frame = this.frame;
    if (entry.version !== item.version) {
      if (item.result) entry.component.updateResult(item.result, item.partial);
      if (entry.expanded !== item.expanded) entry.component.setExpanded(item.expanded);
      entry.expanded = item.expanded;
      entry.version = item.version;
    }
    return entry;
  }
}
