/**
 * MAP's SESSIONS panel: the project's sessions, the one in progress first.
 * The arrow keys or j/k select a session and Enter switches to it.
 */
import { formatSize } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { openSession, refreshSessions, type SessionItem, sessions, wantTitles } from "../features/sessions.ts";
import { framed, type SizedView } from "../screen/frame.ts";
import { ItemList } from "../screen/item-list.ts";
import { Selection, withCursor } from "./common.ts";
import { type PanelEnv, registerPanel } from "./registry.ts";

registerPanel("sessions", (env) => {
  const selection = new Selection(
    () => sessions(env.state).sessions.map((session) => session.path),
    (index) => {
      const session = sessions(env.state).sessions[index];
      if (session) openSession(env.state, session);
    },
  );
  /** The sessions drawn in this frame whose titles are not read yet. */
  let untitled: SessionItem[] = [];
  let now = Date.now();
  const list = new ItemList<SessionItem>({
    items: () => sessions(env.state).sessions,
    // Two lines per session: its title, then when its file was last written (ACTIVE
    // for the session in progress) and how big it is. One column for the cursor.
    draw: (session, _index, width) => {
      if (session.title === undefined) untitled.push(session);
      return [truncateToWidth(titleLine(env, session), width - 1), truncateToWidth(metaLine(env, session, now), width - 1)];
    },
    empty: (width) => {
      const t = env.theme();
      const data = sessions(env.state);
      if (data.error) return [truncateToWidth(t.fg("error", ` ${data.error}`), width - 1)];
      return [t.fg("dim", data.loading ? " -- scanning --" : " -- no sessions --")];
    },
    follow: "start",
    theme: env.theme,
    begin: () => {
      refreshSessions(env.state);
      selection.reset();
      untitled = [];
      now = Date.now();
    },
    placed: (index, top, height) => selection.place(index, top, height),
    decorate: (rows) => {
      wantTitles(env.state, untitled);
      return withCursor(env, selection, "sessions", rows);
    },
    click: (index) => {
      selection.pick(index);
      selection.activate();
    },
  });
  const panel = framed(env.theme, () => sessionTitle(env), list, "sized", () => env.focused("sessions"));
  list.sized = panel.scroll as SizedView;
  selection.items = list as ItemList<unknown>;
  return { ...panel, list: selection };
});

function sessionTitle(env: PanelEnv): string {
  const { sessions: list, loading } = sessions(env.state);
  if (!list.length) return "SESSIONS";
  return loading ? `SESSIONS  ${list.length}  updating` : `SESSIONS  ${list.length}`;
}

function titleLine(env: PanelEnv, session: SessionItem): string {
  const t = env.theme();
  // A title not read yet: the file is read once its row is drawn.
  if (session.title === undefined) return `${session.active ? t.fg("accent", "◆") : " "}${t.fg("dim", "…")}`;
  if (session.active) return `${t.fg("accent", "◆")}${t.fg("accent", t.bold(session.title))}`;
  return ` ${t.fg("text", session.title)}`;
}

function metaLine(env: PanelEnv, session: SessionItem, now: number): string {
  const t = env.theme();
  const parts = [
    session.active ? "ACTIVE" : ago(now, session.modified),
    formatSize(session.size),
    ...(session.forked ? ["forked"] : []),
  ];
  return `   ${t.fg(session.active ? "muted" : "dim", parts.join(" · "))}`;
}

/** How long ago, in the largest unit that fits; a date past a month. */
function ago(now: number, when: Date): string {
  const minutes = Math.max(0, Math.floor((now - when.getTime()) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return when.toISOString().slice(0, 10);
}
