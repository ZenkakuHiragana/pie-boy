/**
 * The editor's top border as pie-boy's status line: WORKING with a spinner and the
 * elapsed time while the agent runs, STANDBY otherwise, and in panel mode the
 * selected panel and the key hints after it. For a second after typed text was
 * ignored, `ALT+O TO TYPE` takes the place of the panel's name and blinks, as a tab
 * blinks to ask for attention (screen/tabbar.ts).
 *
 * The editor is Pi's CustomEditor, set with setEditorComponent; it draws the label
 * in renderTopBorder, the border hook Editor leaves to subclasses (as in Pi's
 * border-status-editor example). Pi's own working indicator is hidden
 * (setWorkingVisible) so that WORKING is not shown twice; this editor does not
 * embed status, so Pi shows its other indicators (retry, compaction, branch
 * summary) in the line above the editor. Another extension that sets an editor
 * replaces this one, and pie-boy then leaves the keys to Pi.
 */
import { getKeybindings, renderFakeCursor, truncateToWidth, visibleWidth, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import { type AppKeybinding, CustomEditor, keyHint } from "@earendil-works/pi-coding-agent";
import { elapsedText, SPINNER } from "../panels/common.ts";
import type { Shell } from "./controller.ts";
import { bindingHint } from "../keybindings.ts";
import { capturingTerminal, panelHints, scrollTarget, typingList } from "./input.ts";

type EditorArgs = ConstructorParameters<typeof CustomEditor>;

/**
 * Pi's actions that would change the draft or send it out of sight while a panel has
 * the keys: sending it as a follow-up, taking queued messages back into it, and pasting
 * an image into it. Pi's other actions on the draft run: clearing it (ctrl+c), which
 * the user asks for, and the external editor, which the user sees.
 */
const DRAFT_ACTIONS: ReadonlySet<AppKeybinding> = new Set<AppKeybinding>(["app.message.followUp", "app.message.dequeue", "app.clipboard.pasteImage"]);

/** The status label, cut to `width` cells. */
function borderLabel(shell: Shell, width: number): string {
  const t = shell.theme();
  const state = shell.state;
  const now = shell.now();
  if (state.agentRunning && state.agentStartedAt !== undefined) shell.redrawAt(state.agentStartedAt + (Math.floor((now - state.agentStartedAt) / 1000) + 1) * 1000);
  const status = state.agentRunning
    ? `${t.fg("warning", SPINNER[shell.every(120) % SPINNER.length]!)} ${t.fg("warning", t.bold("WORKING"))} ${t.fg("muted", elapsedText(state.agentStartedAt, now))}  ${keyHint("app.interrupt", "to interrupt")}`
    : t.fg("accent", t.bold("■ STANDBY"));
  if (!(shell.panelMode() && shell.tabsShown())) return truncateToWidth(status, width);
  // What fits, in this order: the status, the panel-mode mark, the panel name,
  // then the key hints (cut from the end). ALT+O TO TYPE, in the name's place, is
  // cut to what is left rather than left out, without its spaces when they do not fit.
  const mark = ` ${t.fg("borderMuted", "─")} ${t.fg("accent", t.bold("◆"))}`;
  if (visibleWidth(status) + visibleWidth(mark) > width) return truncateToWidth(status, width);
  let label = status + mark;
  if (shell.typingIgnored()) {
    const left = width - visibleWidth(label);
    const binding = shell.keys.getKeys("pieBoy.focus.toggle").join("/").toUpperCase();
    const hint = binding ? `${binding} TO TYPE` : "CLICK EDITOR TO TYPE";
    const text = left >= hint.length + 1 ? ` ${hint}` : truncateToWidth(hint, left, "");
    label += t.fg(shell.every(480) % 2 === 0 ? "warning" : "accent", t.bold(text));
  } else {
    // The panel's name, as its title rule shows it (without what the title adds after two spaces).
    const id = shell.focusedId();
    const title = id ? (shell.handleFor(id).title?.() ?? "") : "";
    const name = t.fg("accent", t.bold(` ${title.split("  ")[0]}`));
    if (visibleWidth(label) + visibleWidth(name) > width) return label;
    label += name;
  }
  const left = width - visibleWidth(label);
  // A terminal panel takes the panel-mode keys; of pie-boy's keys, only the key back to
  // the editor is worth showing (the tab keys work as everywhere).
  const hints = capturingTerminal(shell) ? bindingHint(shell.keys, "pieBoy.focus.toggle", "editor") : panelHints(shell.theme, shell.keys);
  return left > 8 ? label + truncateToWidth(`  ${hints}`, left) : label;
}

/**
 * Marks the line renderBottomBorder draws, for render to find and remove: an APC
 * sequence, which takes no cell and which typed text cannot contain.
 */
const BOTTOM_MARK = "\x1b_pie-boy:bottom\x07";

/**
 * The line of an empty editor while a panel has the keys: the cursor, then hatching
 * with how to type in its middle, as a field that does not take keys.
 */
function emptyLine(paddingX: number, width: number, binding: string): string {
  // The editor's padding, as much of it as leaves room for the cursor; the line is
  // cut to the width below. On a screen narrower than the padding, the cursor may sit
  // apart from where the editor draws it once it has the keys.
  const padding = Math.min(paddingX, Math.max(0, width - 1));
  const inner = width - padding * 2;
  const hint = ` ${binding ? `${binding} to type` : "click editor to type"} `;
  // The hint is centred in the field, the cursor's cell included.
  const before = Math.max(0, Math.floor((inner - hint.length) / 2) - 1);
  const after = Math.max(0, inner - 1 - before - hint.length);
  const line = `${" ".repeat(padding)}${renderFakeCursor(" ")}${"╱".repeat(before)}${hint}${"╱".repeat(after)}${" ".repeat(padding)}`;
  return truncateToWidth(line, width, "");
}

/**
 * Pi's editor with pie-boy's border. `onRender` runs on every frame (the shell keeps
 * its screen mounted across mode switches from there).
 */
export function pieBoyEditor(shell: Shell, onRender: () => void, ...args: EditorArgs): CustomEditor {
  class PieBoyEditor extends CustomEditor {
    /**
     * Pi's full screen takes its viewport keys (PageUp / PageDown and the rest) ahead
     * of extensions, for its primary scroll view (the transcript, or the empty view in
     * its place, shell/controller.ts), unless the focused component captures them. They
     * are left to pie-boy (shell/input.ts) while a panel other than the transcript has
     * the keys; Pi's keys to the previous and next prompt then do nothing. Editor
     * captures them itself while its autocomplete menu is open.
     */
    override get capturesViewportInput(): boolean {
      return super.capturesViewportInput || (shell.tabsShown() && scrollTarget(shell) !== undefined);
    }

    /**
     * While a panel has the keys, the keys that reach the editor (those shell/input.ts
     * leaves to Pi) do only what Pi's shortcuts do: an extension's shortcut, Pi's
     * actions but DRAFT_ACTIONS, Esc, and the exit key on an empty draft. Others,
     * the editor's own keys among them, would change the draft or send it out of
     * sight; they are dropped as typed text is, and ALT+O TO TYPE shows it. A paste
     * handed to the editor itself (Pi's right-click paste on Windows, an extension's
     * pasteToEditor) goes where a paste from the keyboard goes (shell/input.ts): into
     * the panel's text field being typed into, or nowhere. The keys move to the editor
     * only when the user moves them.
     */
    override handleInput(data: string): void {
      if (!(shell.tabsShown() && shell.panelMode())) return super.handleInput(data);
      if (data.startsWith("\x1b[200~")) {
        const terminal = capturingTerminal(shell);
        const typing = typingList(shell);
        if (terminal) terminal.input(data);
        else if (typing) typing.key?.(data);
        else shell.ignoreTyping();
        shell.requestRender();
        return;
      }
      if (this.onExtensionShortcut?.(data)) return;
      const shortcut = this.piShortcut(data);
      if (shortcut) return shortcut();
      shell.ignoreTyping();
      shell.requestRender();
    }

    /**
     * What Pi's shortcut on this key does, but DRAFT_ACTIONS, as CustomEditor runs it.
     * It is run here rather than by passing the key to CustomEditor, which may take the
     * key for the draft first when the user bound it to that too (history, image paste).
     */
    private piShortcut(data: string): (() => void) | undefined {
      const keybindings = getKeybindings();
      if (keybindings.matches(data, "app.interrupt")) {
        // With an autocomplete menu open, Pi gives the key to the editor (to close the
        // menu) rather than interrupt; the editor does not take it here.
        if (this.isShowingAutocomplete()) return undefined;
        return this.onEscape ?? this.actionHandlers.get("app.interrupt");
      }
      if (keybindings.matches(data, "app.exit")) return this.getText() === "" ? (this.onCtrlD ?? this.actionHandlers.get("app.exit")) : undefined;
      for (const [action, handler] of this.actionHandlers) {
        if (!DRAFT_ACTIONS.has(action) && keybindings.matches(data, action)) return handler;
      }
      return undefined;
    }

    override handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
      const result = super.handleMouse(event);
      if (event.type === "click" && event.button === "left" && result?.handled && shell.tabsShown()) {
        typingList(shell)?.cancel?.();
        shell.setPanelMode(false);
        shell.requestRender();
      }
      return result;
    }

    override render(width: number): string[] {
      onRender();
      if (!(shell.tabsShown() && shell.panelMode())) return super.render(width);
      // While a panel has the keys, the editor shows that the keys are not here: no
      // terminal cursor (a panel's text field places it, and with it the IME's
      // candidates), and its text and cursor drawn faint; an empty editor is hatched
      // and says how to type into it. The borders are not drawn faint: their colour
      // shows the thinking level, and the top border's label names the panel that
      // has the keys.
      const focused = this.focused;
      this.focused = false;
      try {
        const [top = "", ...rest] = super.render(width);
        if (this.getText() === "" && rest.length > 1) rest[0] = emptyLine(this.getPaddingX(), width, shell.keys.getKeys("pieBoy.focus.toggle").join("/"));
        return [
          top,
          ...rest.map((line) => (line.startsWith(BOTTOM_MARK) ? line.slice(BOTTOM_MARK.length) : `\x1b[2m${line}\x1b[22m`)),
        ];
      } finally {
        this.focused = focused;
      }
    }

    /** The bottom border, marked while a panel has the keys so that render can tell it from the text. */
    protected override renderBottomBorder(width: number, hiddenLineCount: number): string {
      const border = super.renderBottomBorder(width, hiddenLineCount);
      return shell.tabsShown() && shell.panelMode() ? `${BOTTOM_MARK}${border}` : border;
    }

    /** `── label ───── ↑ N more ──`: the label, and how many lines the editor scrolled away. */
    protected override renderTopBorder(width: number, hiddenLineCount: number): string {
      const more = hiddenLineCount > 0 ? ` ↑ ${hiddenLineCount} more ` : "";
      const tail = more ? 2 : 0;
      // "── " before the label and a space after it.
      const room = width - 4 - visibleWidth(more) - tail;
      if (room < 1) return super.renderTopBorder(width, hiddenLineCount);
      const label = borderLabel(shell, room);
      const fill = width - 4 - visibleWidth(label) - visibleWidth(more) - tail;
      return `${this.borderColor("── ")}${label}${this.borderColor(` ${"─".repeat(Math.max(0, fill))}${more}${"─".repeat(tail)}`)}`;
    }
  }
  return new PieBoyEditor(...args);
}
