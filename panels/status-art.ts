/** Optional STAT art: image scenes in auto mode, Pi's logo turning in 3D otherwise. */
import { colorToRgb, foregroundAnsi, backgroundAnsi } from "@earendil-works/pi-tui";
import type { LogoScene } from "../features/logo.ts";
import { toolData } from "../features/tools.ts";
import { FRONT, LOGO_BLOCKS, type LogoPose, PUZZLE_CYCLE_MS, type Rgb, logoFootprint, puzzleOffsets, renderLogo, shade, smooth } from "./pixel-art.ts";
import type { PanelEnv } from "./registry.ts";

export interface StatusArt {
  key(env: PanelEnv, width: number): unknown[];
  lines(env: PanelEnv, width: number): { lines: string[]; left: number; columns: number };
  error(env: PanelEnv): string | undefined;
}

export type LogoSource = Pick<typeof import("../features/logo.ts"), "logoData" | "logoArt" | "logoPicture" | "logoError" | "logoFrameTime">;

/** The scenes in which the agent runs and Pi's logo turns. */
const RUNNING: ReadonlySet<LogoScene> = new Set(["thinking", "tool", "error"]);

/** A scene: when it started, and when the agent run it belongs to started. */
interface SceneStart {
  scene: LogoScene;
  since: number;
  startedAt?: number;
}

/**
 * A scene shown: its start, the scene before it, when it was first shown, and how the
 * logo then differed from the scene's own motion (see sceneGap).
 */
interface SceneRecord extends SceneStart {
  previous?: SceneStart;
  shownAt: number;
  blend?: SceneGap;
}

/**
 * How a scene's motion differs from the logo where the scene before left it: the gap in
 * each of poseNumbers, how fast the gap grows (a ms), and the time the logo takes to
 * close it.
 */
interface SceneGap {
  gap: number[];
  speed: number[];
  time: number;
}

/**
 * STAT's art. render draws Pi's logo; tests pass one that also records the poses.
 */
export function createStatusArt(logo?: LogoSource, kitty = true, render = renderLogo): StatusArt {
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

  /** The scene each pie-boy instance shows (see sceneTime). */
  const sceneStarts = new WeakMap<object, SceneRecord & { key: string }>();

  /**
   * The scene shown now and the time into it: a scene's animation plays from its start.
   * The error scene starts with the error (again with each new one); another scene
   * starts when it is first shown in place of the one before. A scene is shown for
   * MIN_SCENE_MS at least before another replaces it, except the error scene.
   */
  function sceneTime(env: PanelEnv): { scene: LogoScene; at: number; since: number; record: SceneRecord } {
    const scene = logoScene(env);
    const now = env.now();
    const errorAt = toolData(env.state).lastErrorAt;
    const key = scene === "error" ? `error ${errorAt}` : scene;
    let start = sceneStarts.get(env.state);
    if (start?.key !== key) {
      if (start && scene !== "error" && now - start.since < MIN_SCENE_MS) {
        env.redrawAt(start.since + MIN_SCENE_MS);
        return { scene: start.scene, at: now - start.since, since: start.since, record: start };
      }
      const before = start;
      start = {
        key, scene, since: scene === "error" && errorAt !== undefined ? errorAt : now, startedAt: env.state.agentStartedAt,
        previous: before && { scene: before.scene, since: before.since, startedAt: before.startedAt }, shownAt: now,
      };
      if (before) start.blend = sceneGap(before, start, now);
      sceneStarts.set(env.state, start);
    }
    return { scene, at: now - start.since, since: start.since, record: start };
  }

  /** The visible animation values also schedule their next change, even on a cache hit. */
  function logoKey(env: PanelEnv, width: number): unknown[] {
    const { scene, at, since } = sceneTime(env);
    const frame = logo?.logoFrameTime(env.state, scene, at) ?? {};
    if (frame.next !== undefined) env.redrawAt(since + frame.next);
    if (frame.key !== undefined) return [logo?.logoData(env.state).version, scene, frame.key];
    return [logo?.logoData(env.state).version, scene, frame.key, width, piLogoMotion(env).frame];
  }

  /** A frame of Pi's logo while it moves, in ms. */
  const FRAME_MS = 1000 / 30;
  /** While the agent runs, the logo turns once in this time, a round of the puzzle. */
  const TURN_MS = PUZZLE_CYCLE_MS;
  /** The time the logo takes to reach its speed when the agent starts. */
  const SPIN_RAMP_MS = 1400;
  /** How much the logo slows down while it faces the front. */
  const SPIN_LINGER = 0.6;
  /**
   * When the agent stops, the logo slows down from its speed and stops at the next
   * front, in a time that suits the way left, within these.
   */
  const LANDING_MIN_MS = 600;
  const LANDING_MAX_MS = 3000;
  /** When the tool scene ends, the moved blocks go home in this time. */
  const GATHER_MS = 500;
  /** In standby the logo turns once in IDLE_TURN_MS, ending every IDLE_EVERY_MS after standby starts. */
  const IDLE_EVERY_MS = 10_000;
  const IDLE_TURN_MS = 2400;
  /** How far, in blocks, the logo shakes when a tool fails, and how often it shakes in ms. */
  const SHAKE = 0.35;
  const SHAKE_MS = 110;
  /**
   * When the scene changes, the logo goes from where it was to the new scene's motion
   * in this time at least, and longer for a long way to turn, at about this speed (a ms).
   */
  const BLEND_MS = 400;
  const BLEND_TURN_SPEED = 0.004;

  /** The logo's speed of turn while the agent runs, in radians a ms. */
  const SPIN_SPEED = (2 * Math.PI) / TURN_MS;

  /**
   * How far the logo has turned elapsed ms after the agent started: it starts at the
   * front and eases into one turn every TURN_MS.
   */
  function spinPhase(elapsed: number): number {
    if (elapsed <= 0) return 0;
    const u = elapsed / SPIN_RAMP_MS;
    return u < 1 ? SPIN_SPEED * SPIN_RAMP_MS * (u ** 6 - 3 * u ** 5 + 2.5 * u ** 4) : SPIN_SPEED * (SPIN_RAMP_MS / 2 + elapsed - SPIN_RAMP_MS);
  }

  /** How fast spinPhase grows elapsed ms after the agent started. */
  function spinSpeed(elapsed: number): number {
    if (elapsed <= 0) return 0;
    const u = elapsed / SPIN_RAMP_MS;
    return u < 1 ? SPIN_SPEED * (6 * u ** 5 - 15 * u ** 4 + 10 * u ** 3) : SPIN_SPEED;
  }

  /** The turn at a phase: lingering at the front, and tilting as it turns. */
  function spinPose(phase: number): LogoPose {
    return { ...FRONT, yaw: phase - SPIN_LINGER * Math.sin(phase), pitch: 0.3 * Math.sin(phase), roll: 0.06 * Math.sin(2 * phase) };
  }

  /**
   * The turn at after the agent stopped, from the phase and speed it had then: it slows
   * down from that speed to stand at the next front, never faster than it was unless
   * the time it may take runs out. Whether it has stopped yet.
   */
  function landingPose(phase: number, speed: number, at: number): { pose: LogoPose; landed: boolean } {
    const turn = 2 * Math.PI;
    const way = Math.ceil(phase / turn - 1e-9) * turn - phase;
    const time = Math.max(LANDING_MIN_MS, Math.min(LANDING_MAX_MS, speed > 0 ? (1.5 * way) / speed : LANDING_MAX_MS));
    const s = Math.max(0, Math.min(1, at / time));
    // A cubic that starts at the speed it had (up to the speed that keeps it short of
    // the front) and stops at the front.
    const start = way > 1e-9 ? Math.min(3, (speed * time) / way) : 0;
    const along = (s ** 3 - 2 * s ** 2 + s) * start + 3 * s ** 2 - 2 * s ** 3;
    return { pose: spinPose(phase + way * along), landed: s >= 1 };
  }

  /**
   * The logo in a scene at a time, without the blend from the scene before: the pose,
   * whether it moves, and else when it next moves.
   *
   * While the agent runs it turns by the time since the run started, so that the scenes
   * in a run do not interrupt the turn. The tool scene moves its blocks about as a
   * puzzle, and the error scene shakes it. When the agent stops it turns on to the
   * front. Standby turns once in a while; done stands at the front and breathes.
   */
  function scenePose(record: SceneStart & { previous?: SceneStart }, time: number): { pose: LogoPose; moving: boolean; next?: number } {
    const { scene, since, previous } = record;
    const at = time - since;
    let pose: LogoPose = { ...FRONT };
    let moving = scene === "done";
    let next: number | undefined;
    if (RUNNING.has(scene)) {
      pose = spinPose(spinPhase(time - (record.startedAt ?? since)));
      moving = true;
    } else if (previous && RUNNING.has(previous.scene)) {
      const run = since - (previous.startedAt ?? previous.since);
      const landing = landingPose(spinPhase(run), spinSpeed(run), at);
      // Landed, exactly at the front: a turn of 2 pi would leave rounding errors at the edges of the dots.
      if (!landing.landed) pose = landing.pose;
      moving ||= !landing.landed;
    }
    if (scene === "standby" && !moving) {
      // The turns end on multiples of IDLE_EVERY_MS after standby starts.
      const local = (at + IDLE_TURN_MS) % IDLE_EVERY_MS;
      if (at + IDLE_TURN_MS >= IDLE_EVERY_MS && local < IDLE_TURN_MS) {
        const phase = 2 * Math.PI * smooth(local / IDLE_TURN_MS);
        pose = { ...FRONT, yaw: phase, pitch: 0.3 * Math.sin(phase) };
        moving = true;
      } else next = time - local + IDLE_EVERY_MS;
    }
    if (scene === "tool") pose.offsets = puzzleOffsets(at);
    else if (previous?.scene === "tool" && at < GATHER_MS) {
      const left = 1 - smooth(at / GATHER_MS);
      pose.offsets = puzzleOffsets(since - previous.since).map(([x, y, z]) => [x * left, y * left, z * left]);
      moving = true;
    }
    if (scene === "error") pose.shift = SHAKE * Math.sin((2 * Math.PI * at) / SHAKE_MS) * Math.max(0, 1 - at / ERROR_SCENE_MS);
    // Done (finished on another page, not yet seen) breathes from full brightness down
    // to 80% and back every 2.4 s, without the logo going away.
    if (scene === "done") pose.brightness = 0.9 + 0.1 * Math.cos((2 * Math.PI * at) / 2400);
    return { pose, moving, next };
  }

  /** The fields of a pose that a blend carries, as numbers; the blocks' moves in LOGO_BLOCKS order after the turn. */
  function poseNumbers(pose: LogoPose): number[] {
    return [pose.yaw, pose.pitch, pose.roll, pose.shift, pose.brightness, ...LOGO_BLOCKS.flatMap((_, index) => pose.offsets?.[index] ?? [0, 0, 0])];
  }

  /**
   * How the scene in record differs, at the time it is first shown, from the logo as the
   * scene before it showed it then; none when the logo is where the scene starts, and
   * still. The turn is closed in the direction it was going, so that a turn does not turn
   * back; it takes longer when the turn left is long, so that it does not whirl.
   */
  function sceneGap(before: SceneRecord, record: SceneRecord, at: number): SceneGap | undefined {
    const gapAt = (time: number) => {
      const from = poseNumbers(shownPose(before, time).pose);
      const to = poseNumbers(scenePose(record, time).pose);
      return from.map((value, index) => index === 0 ? Math.atan2(Math.sin(value - to[0]!), Math.cos(value - to[0]!)) : value - to[index]!);
    };
    const gap = gapAt(at);
    const later = gapAt(at + 1);
    // The shake trembles rather than moves, so its speed is not carried on.
    const speed = gap.map((value, index) => index === 0 ? Math.atan2(Math.sin(later[0]! - value), Math.cos(later[0]! - value)) : index === 3 ? 0 : later[index]! - value);
    if (![...gap, ...speed].some((value) => Math.abs(value) > 1e-6)) return undefined;
    if (speed[0]! > 1e-6 && gap[0]! > 0) gap[0]! -= 2 * Math.PI;
    else if (speed[0]! < -1e-6 && gap[0]! < 0) gap[0]! += 2 * Math.PI;
    return { gap, speed, time: Math.max(BLEND_MS, (1.5 * Math.abs(gap[0]!)) / BLEND_TURN_SPEED) };
  }

  /**
   * The logo as it is shown in a scene at a time: the scene's pose, starting where,
   * and as fast as, the scene before left the logo and closing the gap to its own
   * motion. Whether it moves, and else when it next moves.
   */
  function shownPose(record: SceneRecord, time: number): { pose: LogoPose; moving: boolean; next?: number } {
    const shown = scenePose(record, time);
    const blend = record.blend;
    if (!blend || time - record.shownAt >= blend.time) return shown;
    // A cubic from the gap, growing as it was, to none, still.
    const s = Math.max(0, Math.min(1, (time - record.shownAt) / blend.time));
    const numbers = poseNumbers(shown.pose).map((value, index) =>
      value + blend.gap[index]! * (2 * s ** 3 - 3 * s ** 2 + 1) + blend.speed[index]! * blend.time * (s ** 3 - 2 * s ** 2 + s));
    const [yaw, pitch, roll, shift, brightness] = numbers as [number, number, number, number, number];
    const moves = numbers.slice(5);
    const offsets = LOGO_BLOCKS.map((_, index): [number, number, number] => [moves[index * 3]!, moves[index * 3 + 1]!, moves[index * 3 + 2]!]);
    return { pose: { yaw, pitch, roll, shift, brightness, offsets }, moving: true };
  }

  /**
   * How Pi's logo stands now, which both the cache key and the drawing read: its pose,
   * and the frame while it moves (none while it stands still). Asks for a redraw when
   * it next changes.
   */
  function piLogoMotion(env: PanelEnv): { pose: LogoPose; frame?: number } {
    const { record } = sceneTime(env);
    const still = shownPose(record, env.now());
    if (!still.moving) {
      if (still.next !== undefined) env.redrawAt(still.next);
      return { pose: still.pose };
    }
    // The time of this frame, so that the pose is the same for the same key.
    const frame = env.every(FRAME_MS);
    return { pose: shownPose(record, frame * FRAME_MS).pose, frame };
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
    const footprint = logoFootprint(width);
    const art = render(footprint, piLogoMotion(env).pose, base, (glyph, [r, g, b]) => `${foregroundAnsi({ kind: "rgb", r, g, b }, mode)}${glyph}\x1b[0m`);
    const left = Math.max(0, Math.floor((width - footprint.columns) / 2));
    return { lines: art.map((line) => " ".repeat(left) + line), left, columns: footprint.columns };
  }

  return {
    key: logoKey,
    lines: logoLines,
    error: (env) => logo?.logoError(env.state, sceneTime(env).scene),
  };
}
