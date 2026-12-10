/** Optional STAT art: image scenes in auto mode, Pi's logo turning in 3D otherwise. */
import { colorToRgb, foregroundAnsi, backgroundAnsi } from "@earendil-works/pi-tui";
import type { LogoScene } from "../features/logo.ts";
import { toolData } from "../features/tools.ts";
import { FRONT, type LogoFootprint, type LogoPose, PUZZLE_CYCLE_MS, type Rgb, logoFootprint, puzzleOffsets, renderLogo, shade, smooth } from "./pixel-art.ts";
import type { PanelEnv } from "./registry.ts";

export interface StatusArt {
  key(env: PanelEnv, width: number): unknown[];
  lines(env: PanelEnv, width: number): { lines: string[]; left: number; columns: number };
  error(env: PanelEnv): string | undefined;
}

export type LogoSource = Pick<typeof import("../features/logo.ts"), "logoData" | "logoArt" | "logoPicture" | "logoError" | "logoFrameTime">;

/** The scenes in which the agent runs and Pi's logo turns. */
const RUNNING: ReadonlySet<LogoScene> = new Set(["thinking", "tool", "error"]);

export function createStatusArt(logo?: LogoSource, kitty = true): StatusArt {
  /** How long the error scene is shown after a tool fails. */
  const ERROR_SCENE_MS = 1000;

  /** Scene priority follows the live agent and tool state. */
  function logoScene(env: PanelEnv): LogoScene {
    if (env.state.agentRunning) {
      const tools = toolData(env.state);
      if (tools.lastErrorAt !== undefined && env.now() - tools.lastErrorAt < ERROR_SCENE_MS) {
        env.redrawAt(tools.lastErrorAt + ERROR_SCENE_MS);
        return "error";
      }
      return tools.active.size ? "tool" : "thinking";
    }
    return env.state.termAttention ? "done" : "standby";
  }

  /** How long a scene stays at least, so that quick tool calls do not flicker it. */
  const MIN_SCENE_MS = 600;

  /** A scene shown, and when it started (see sceneTime). */
  type SceneStart = { key: string; scene: LogoScene; since: number; previous?: { scene: LogoScene; since: number } };
  /** The scene each pie-boy instance shows, and the one before it. */
  const sceneStarts = new WeakMap<object, SceneStart>();

  /**
   * The scene, the time into it, when it started and the scene before it: a scene's
   * animation plays from its start. The error scene starts with the error (again with
   * each new one); another scene starts when it is first shown in place of the one
   * before. A scene is shown for MIN_SCENE_MS at least before another replaces it,
   * except the error scene.
   */
  function sceneTime(env: PanelEnv): { scene: LogoScene; at: number; since: number; previous?: SceneStart["previous"] } {
    const scene = logoScene(env);
    const now = env.now();
    const errorAt = toolData(env.state).lastErrorAt;
    const key = scene === "error" ? `error ${errorAt}` : scene;
    let start = sceneStarts.get(env.state);
    if (start?.key !== key) {
      if (start && scene !== "error" && now - start.since < MIN_SCENE_MS) {
        env.redrawAt(start.since + MIN_SCENE_MS);
        return { scene: start.scene, at: now - start.since, since: start.since, previous: start.previous };
      }
      const previous = start && { scene: start.scene, since: start.since };
      start = { key, scene, since: scene === "error" && errorAt !== undefined ? errorAt : now, previous };
      sceneStarts.set(env.state, start);
    }
    return { scene, at: now - start.since, since: start.since, previous: start.previous };
  }

  /** The visible animation values also schedule their next change, even on a cache hit. */
  function logoKey(env: PanelEnv, width: number): unknown[] {
    const { scene, at, since } = sceneTime(env);
    const frame = logo?.logoFrameTime(env.state, scene, at) ?? {};
    if (frame.next !== undefined) env.redrawAt(since + frame.next);
    if (frame.key !== undefined) return [logo?.logoData(env.state).version, scene, frame.key];
    return [logo?.logoData(env.state).version, scene, frame.key, piLogoMotion(env, width).frame];
  }

  /** A frame of Pi's logo while it moves, in ms. */
  const FRAME_MS = 1000 / 30;
  /** While the agent runs, the logo turns once in this time, a round of the puzzle. */
  const TURN_MS = PUZZLE_CYCLE_MS;
  /** The time the logo takes to reach its speed when the agent starts. */
  const SPIN_RAMP_MS = 1400;
  /** How much the logo slows down while it faces the front. */
  const SPIN_LINGER = 0.6;
  /** When the agent stops, the logo turns on to the front in this time. */
  const LANDING_MS = 1100;
  /** When the tool scene ends, the moved blocks go home in this time. */
  const GATHER_MS = 500;
  /** While the agent does not run, the logo turns once every IDLE_EVERY_MS, in IDLE_TURN_MS. */
  const IDLE_EVERY_MS = 10_000;
  const IDLE_TURN_MS = 2400;
  /** How far, in blocks, the logo shakes when a tool fails, and how often it shakes in ms. */
  const SHAKE = 0.35;
  const SHAKE_MS = 110;

  /**
   * How far the logo has turned elapsed ms after the agent started: it starts at the
   * front and eases into one turn every TURN_MS.
   */
  function spinPhase(elapsed: number): number {
    const speed = (2 * Math.PI) / TURN_MS;
    if (elapsed <= 0) return 0;
    const u = elapsed / SPIN_RAMP_MS;
    return u < 1 ? speed * SPIN_RAMP_MS * (u ** 6 - 3 * u ** 5 + 2.5 * u ** 4) : speed * (SPIN_RAMP_MS / 2 + elapsed - SPIN_RAMP_MS);
  }

  /** The turn at a phase: lingering at the front, and tilting as it turns. */
  function spinPose(phase: number): LogoPose {
    return { ...FRONT, yaw: phase - SPIN_LINGER * Math.sin(phase), pitch: 0.3 * Math.sin(phase), roll: 0.06 * Math.sin(2 * phase) };
  }

  /**
   * How Pi's logo stands now in a panel width cells wide, which both the cache key and
   * the drawing read: its room, its pose, and the frame while it moves (none while it
   * stands still). Asks for a redraw when it next changes.
   *
   * While the agent runs it turns, by the time since the agent started, so that the
   * scenes in a run do not interrupt the turn. The tool scene moves its blocks about as
   * a puzzle, the error scene shakes it, and when the agent stops it turns on to the
   * front. In standby it turns once in a while; done stands at the front and breathes.
   */
  function piLogoMotion(env: PanelEnv, width: number): { footprint: LogoFootprint; pose: LogoPose; frame?: number } {
    const footprint = logoFootprint(width);
    const { scene, since, previous } = sceneTime(env);
    const now = env.now();
    const startedAt = env.state.agentStartedAt ?? previous?.since ?? since;
    const landing = !RUNNING.has(scene) && previous !== undefined && RUNNING.has(previous.scene) && now - since < LANDING_MS;
    const gathering = scene !== "tool" && previous?.scene === "tool" && now - since < GATHER_MS;
    const idleAt = now % IDLE_EVERY_MS;
    const moving = RUNNING.has(scene) || scene === "done" || landing || gathering || idleAt < IDLE_TURN_MS;
    if (!moving) {
      env.redrawAt(now - idleAt + IDLE_EVERY_MS);
      return { footprint, pose: FRONT };
    }
    // The time of this frame, so that the pose is the same for the same key.
    const frame = env.every(FRAME_MS);
    const time = frame * FRAME_MS;
    const at = time - since;
    let pose: LogoPose;
    if (RUNNING.has(scene)) {
      pose = spinPose(spinPhase(time - startedAt));
    } else if (landing) {
      // From where the turn was when the agent stopped, on to the next front.
      const from = spinPose(spinPhase(since - startedAt));
      const turn = 2 * Math.PI;
      const arrival = Math.min(1, Math.max(0, at / (LANDING_MS * 0.8)));
      const settle = 1 - smooth(arrival);
      const ease = 1 - (1 - arrival) ** 3;
      pose = { ...from, yaw: from.yaw + (Math.ceil(from.yaw / turn) * turn - from.yaw) * ease, pitch: from.pitch * settle, roll: from.roll * settle };
    } else if (scene === "standby" && idleAt < IDLE_TURN_MS) {
      const phase = 2 * Math.PI * smooth((time % IDLE_EVERY_MS) / IDLE_TURN_MS);
      pose = { ...FRONT, yaw: phase, pitch: 0.3 * Math.sin(phase) };
    } else {
      pose = { ...FRONT };
    }
    if (scene === "tool") pose.offsets = puzzleOffsets(at);
    else if (gathering && previous) {
      const left = 1 - smooth(at / GATHER_MS);
      pose.offsets = puzzleOffsets(since - previous.since).map(([x, y, z]) => [x * left, y * left, z * left]);
    }
    if (scene === "error") pose.shift = SHAKE * Math.sin((2 * Math.PI * at) / SHAKE_MS) * Math.max(0, 1 - at / ERROR_SCENE_MS);
    // Done (finished on another page, not yet seen) breathes: the brightness eases down
    // to 80% and back every 2.4 s, without the logo going away.
    if (scene === "done") pose.brightness = 0.9 + 0.1 * Math.cos((2 * Math.PI * time) / 2400);
    return { footprint, pose, frame };
  }

  /**
   * The logo in the theme's accent colour, as large as the panel allows, centred in
   * width: its lines, the cell its left edge is at, and its width in cells.
   */
  function logoLines(env: PanelEnv, width: number): { lines: string[]; left: number; columns: number } {
    const theme = env.theme();
    const mode = theme.getColorMode();
    const rgb = colorToRgb(theme.colors.accent);
    const base: Rgb = [rgb.r, rgb.g, rgb.b];
    // logo.*, when there is one: as a Kitty image when enabled and supported, else
    // as cells carrying brightness, coloured here so that a change of theme recolours
    // them without reading the picture again.
    const { scene, at } = sceneTime(env);
    const picture = kitty ? logo?.logoPicture(env.state, width, base, scene, at) : undefined;
    if (picture) {
      const left = Math.max(0, Math.floor((width - picture.columns) / 2));
      return { lines: [" ".repeat(left) + picture.lines[0], ...picture.lines.slice(1)], left, columns: picture.columns };
    }
    const image = logo?.logoArt(env.state, width, scene, at);
    if (image) {
      const columns = image[0]!.length;
      const left = Math.max(0, Math.floor((width - columns) / 2));
      const pad = " ".repeat(left);
      return { left, columns, lines: image.map((row) => pad + row.map(({ glyph, fg, bg }) => {
        if (fg === undefined && bg === undefined) return glyph;
        const f = shade(base, fg ?? 0);
        const b = shade(base, bg ?? 0);
        return (fg !== undefined ? foregroundAnsi({ kind: "rgb", r: f[0], g: f[1], b: f[2] }, mode) : "") +
          (bg !== undefined ? backgroundAnsi({ kind: "rgb", r: b[0], g: b[1], b: b[2] }, mode) : "") + glyph + "\x1b[0m";
      }).join("")) };
    }
    const { footprint, pose } = piLogoMotion(env, width);
    const art = renderLogo(footprint, pose, base, (glyph, [r, g, b]) => `${foregroundAnsi({ kind: "rgb", r, g, b }, mode)}${glyph}\x1b[0m`);
    const left = Math.max(0, Math.floor((width - footprint.columns) / 2));
    return { lines: art.map((line) => " ".repeat(left) + line), left, columns: footprint.columns };
  }

  return {
    key: logoKey,
    lines: logoLines,
    error: (env) => logo?.logoError(env.state, sceneTime(env).scene),
  };
}
