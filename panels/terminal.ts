/**
 * Terminal panels: term:<name> for each entry of the config's `terminals`, showing
 * the program that entry runs (features/terminals.ts) at the panel's size.
 *
 * The title rule says the terminal's name, then the window title the program set,
 * or what became of it (STARTING, EXITED, FAILED). The panel draws the screen of
 * its emulator, row for row, with the cursor while it has the keys, and tells the
 * session as it draws whether it has them (TerminalSession.focus; off screen it has
 * not, features/terminals.ts). When the program exits, the panel keeps its last
 * screen, and its last row says so instead; Enter in the panel starts the program
 * again. A program that could not start gets the same row with why, and Enter tries
 * again.
 *
 * In panel mode the selected terminal panel takes every key but pie-boy's keys that
 * switch tabs and the focus-toggle key (shell/input.ts), Esc and ctrl+c among them.
 *
 * The panel takes no press, drag or release: Pi selects text with them (copying it).
 * A click gives the panel the keys, as in any panel (shell/controller.ts). A program
 * that asked for the mouse gets what its mouse tracking reports of a click (a press
 * and a release of the left button), the wheel, and the pointer moving with no button
 * held. Otherwise the wheel scrolls back through the lines above the screen, and the
 * title rule says how far; the pointer moving is Pi's. Pi makes a click of a press of the left button
 * that no part took, released where it was pressed. Taking a press would make Pi send
 * the panel every mouse event until a release, which some presses never get (Pi reads
 * a horizontal scroll to the left as a press of the right button), and which does not
 * always reach the panel (a Pi dialog opening while the button is held).
 */
import type { Component, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { type TerminalConfig, terminalPanelId } from "../config.ts";
import { terminalSession } from "../features/terminals.ts";
import { framed, type SizedView } from "../screen/frame.ts";
import { sanitize } from "../state/core.ts";
import type { TerminalSession } from "../state/terminal.ts";
import { renderRow } from "../state/terminal-render.ts";
import { PANELS, type PanelEnv, registerPanel, type Scroller } from "./registry.ts";

class TerminalView implements Component, Scroller {
  sized?: SizedView;
  /** The lines last drawn, kept while the program holds its screen (TerminalSession.holding). */
  private last?: { width: number; height: number; top: number; lines: string[] };
  /** A frame was asked for after one drawn before the layout gave the panel its height. */
  private askedForHeight = false;

  constructor(
    private readonly env: PanelEnv,
    private readonly id: string,
    private readonly session: TerminalSession | undefined,
  ) {}

  // Pi's viewport keys while editing address the primary terminal's scrollback.
  // The SizedView only measures the screen; the emulator owns the lines above it.
  get viewportHeight(): number {
    return this.sized?.viewportHeight ?? 0;
  }

  scrollBy(lines: number): number {
    const session = this.session;
    if (!session) return lines;
    const before = session.scrolledBack();
    if (!session.scrollBack(lines)) return lines;
    return lines - (before - session.scrolledBack());
  }

  scrollToStart(): void {
    if (this.session) this.session.scrollBack(-this.session.term.buffer.active.viewportY);
  }

  scrollToEnd(): void {
    if (this.session) this.session.scrollBack(this.session.scrolledBack());
  }

  invalidate(): void {
    this.last = undefined;
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const session = this.session;
    if (!session) return undefined;
    const at = { col: event.x, row: event.y, shift: event.shift, alt: event.alt, ctrl: event.ctrl };
    switch (event.type) {
      case "click":
        session.mouse({ action: "click", ...at });
        return { handled: true };
      case "move":
        return session.mouse({ action: "move", ...at }) ? { handled: true, render: false } : undefined;
      // One report for each wheel event, as a terminal sends it: the program scrolls by
      // its own steps, not by Pi's (wheelDelta, which Pi speeds up).
      // What the program does not get scrolls the lines above the screen, by Pi's steps.
      case "wheel":
        if (session.mouse({ action: (event.wheelDelta ?? 0) < 0 ? "wheelUp" : "wheelDown", ...at })) return { handled: true, render: false };
        return session.scrollBack(Math.trunc(event.wheelDelta ?? 0)) ? { handled: true } : undefined;
      default:
        return undefined;
    }
  }

  render(width: number): string[] {
    const height = this.sized && this.sized.viewportHeight > 0 ? this.sized.viewportHeight : 0;
    if (this.sized) this.sized.drawnFor = height;
    const session = this.session;
    const focused = this.env.focused(this.id);
    session?.focus(focused);
    if (height === 0) {
      // The first frame of a page draws the panel before the layout has given it a
      // height, and nothing may draw again until a key is pressed; the program
      // starts once it has a size, so ask for the next frame (once).
      if (!this.askedForHeight) {
        this.askedForHeight = true;
        setImmediate(() => this.env.tui()?.requestRender());
      }
      return [];
    }
    this.askedForHeight = false;
    if (!session || width < 2) return [];
    session.resize(width, height);
    const term = session.term;
    const last = this.last;
    const buffer = term.buffer.active;
    const top = buffer.viewportY;
    if (session.holding() && last && last.width === width && last.height === height && last.top === top) return last.lines;
    const t = this.env.theme();
    // The screen starts at baseY; the view at viewportY, above it while scrolled back.
    const cursorRow = buffer.baseY + buffer.cursorY - top;
    const cursorShown = focused && session.status.kind === "running" && term.modes.showCursor;
    const scratch = buffer.getNullCell();
    const lines: string[] = [];
    for (let y = 0; y < height; y++) {
      const row = buffer.getLine(top + y);
      lines.push(renderRow(row, width, session.config.theme, t, cursorShown && y === cursorRow ? buffer.cursorX : undefined, scratch));
    }
    const status = session.status;
    if (status.kind === "exited" || status.kind === "failed") {
      const line = status.kind === "exited"
        ? t.fg("warning", t.bold(status.signal ? ` EXITED (signal ${status.signal})` : ` EXITED (code ${status.code})`)) + t.fg("dim", " · ENTER TO RESTART")
        : t.fg("error", t.bold(" FAILED: ")) + t.fg("error", sanitize(status.message)) + t.fg("dim", " · ENTER TO RETRY");
      lines[height - 1] = truncateToWidth(line, width);
    }
    this.last = { width, height, top, lines };
    return lines;
  }
}

/** What the title rule says after the terminal's name. */
function titleState(session: TerminalSession | undefined): string {
  if (!session) return "";
  switch (session.status.kind) {
    case "idle":
    case "starting":
      return "STARTING";
    case "exited":
      return "EXITED";
    case "failed":
      return "FAILED";
    case "running":
      return sanitize(session.title);
  }
}

/**
 * Register term:<name> for each terminal. A panel registered already (by an earlier
 * instance in this process) stays: it finds its session by name when it is made.
 */
export function registerTerminalPanels(terminals: Readonly<Record<string, TerminalConfig>>): void {
  for (const name of Object.keys(terminals)) {
    const id = terminalPanelId(name);
    if (PANELS.has(id)) continue;
    registerPanel(id, (env) => {
      const session = terminalSession(env.state, name);
      const view = new TerminalView(env, id, session);
      const panel = framed(env.theme, () => {
        const back = session?.scrolledBack() ?? 0;
        return [name.toUpperCase(), titleState(session), back > 0 ? `↑ ${back}` : ""].filter(Boolean).join("  ");
      }, view, "sized", () => env.focused(id));
      view.sized = panel.scroll as SizedView;
      return { ...panel, scroll: view, terminal: { input: (data) => session?.input(data) } };
    });
  }
}
