/**
 * Pi's logo as blocks in 3D, drawn in braille: a cell holds 2 x 4 dots.
 *
 * Each pixel of the logo is a block. A ray from the camera through each dot finds the
 * nearest face; the face's direction to one light gives the dot its brightness, and a
 * cell takes the average colour of its dots. Braille is in nearly every font, which the
 * half and octant blocks are not. The blocks, their lighting and their puzzle are
 * derived from Pi's 3D easter egg (see THIRD_PARTY_NOTICES.md), which is internal to
 * Pi's interactive mode.
 *
 * Brightness shades one base colour, so that the logo stays in the theme's colour like
 * the rest of STATUS. Colouring is passed in, which keeps the drawing testable without
 * a terminal.
 */

export type Rgb = [number, number, number];
export type Vec3 = [number, number, number];

/** Pi's logo, as laid out in pi's own pi-logo.d.ts. */
export const PI_LOGO: readonly string[] = ["ccc.", "b.c.", "bb.y", "b..y"];

/**
 * The logo's three colours as brightnesses of one colour. Pi's own logo is coral, blue
 * and yellow, which clash with a CRT screen, so the theme's colour is shaded instead.
 */
export const PI_LOGO_SHADES: Readonly<Record<string, number>> = { c: 1, y: 0.76, b: 0.52 };

/** The colour at a brightness: 1 keeps it, 0 is black. */
export function shade(color: Rgb, factor: number): Rgb {
  const clamp = (value: number): number => Math.max(0, Math.min(255, Math.round(value)));
  return [clamp(color[0] * factor), clamp(color[1] * factor), clamp(color[2] * factor)];
}

/** Blocks across and down. */
const SIDE = 4;
/** A block's depth; its face is 1 x 1. */
const DEPTH = 0.7;
/** The camera's distance from the logo's centre, in blocks. */
const CAMERA = 10;
/** The direction to the light: from the upper left, in front. */
const LIGHT = normalize([-0.45, -0.6, 0.75]);
/** Halfway between the light and the camera, for highlights. */
const HALF_VECTOR = normalize([LIGHT[0], LIGHT[1], LIGHT[2] + 1]);
/** How far a highlight goes toward white at most: halfway, so that the logo stays one colour. */
const HIGHLIGHT = 0.5;
/** Colours are rounded to this step, so that a still face keeps one colour from cell to cell. */
const COLOR_STEP = 5;
/**
 * How much larger than the logo seen from the front its room is, across and down: as
 * large as it becomes when it turns as it does while the agent runs, its blocks moved
 * in depth. The room does not change with the pose, so that STATUS does not move.
 */
const ROOM: readonly [number, number] = [1.28, 1.53];

const DOT_BITS = [1, 8, 2, 16, 4, 32, 64, 128];

/** A block of the logo: its place on the 4 x 4 grid and its brightness. */
export interface LogoBlock {
  home: Vec3;
  shade: number;
}

export const LOGO_BLOCKS: readonly LogoBlock[] = PI_LOGO.flatMap((row, y) =>
  [...row].flatMap((pixel, x) => {
    const factor = PI_LOGO_SHADES[pixel];
    return factor === undefined ? [] : [{ home: [x, y, 0] as Vec3, shade: factor }];
  }));

/**
 * The cells the logo takes: scale is the size of the logo seen from the front (4 x scale
 * cells across and 2 x scale down, as large as the panel allows up to 4), and columns x
 * rows its room.
 */
export interface LogoFootprint {
  scale: number;
  columns: number;
  rows: number;
}

/** The logo's room in a panel width cells wide. */
export function logoFootprint(width: number): LogoFootprint {
  const of = (scale: number): LogoFootprint => ({
    scale,
    // As many spare cells on the left as on the right: the front stands on whole cells.
    columns: SIDE * scale + 2 * Math.ceil((SIDE * scale * (ROOM[0] - 1)) / 2),
    rows: Math.ceil((SIDE / 2) * scale * ROOM[1]),
  });
  let scale = 4;
  while (scale > 1 && of(scale).columns > width) scale--;
  return of(scale);
}

/** How the logo stands: its turn, a sideways shift and its blocks' moves, in blocks. */
export interface LogoPose {
  yaw: number;
  pitch: number;
  roll: number;
  shift: number;
  /** Each block's move from its place, in the order of LOGO_BLOCKS; none when all are home. */
  offsets?: readonly Vec3[];
  /** Multiplies the brightness of every face. */
  brightness: number;
}

export const FRONT: Readonly<LogoPose> = Object.freeze({ yaw: 0, pitch: 0, roll: 0, shift: 0, brightness: 1 });

/** Paints a glyph in a colour; returning the glyph unchanged draws the logo without colour. */
export type LogoPaint = (glyph: string, rgb: Rgb) => string;

interface Box {
  min: Vec3;
  max: Vec3;
  shade: number;
}

interface Face {
  axis: number;
  plane: number;
  uMin: number;
  uMax: number;
  vMin: number;
  vMax: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  rgb: Rgb;
}

/** The logo in the pose: footprint.rows lines of footprint.columns cells, shading base. */
export function renderLogo(footprint: LogoFootprint, pose: LogoPose, base: Rgb, paint: LogoPaint): string[] {
  const { columns, rows, scale } = footprint;
  const dotWidth = columns * 2;
  const dotHeight = rows * 4;
  // Dots per block where z is 0, so that the front faces are 2 x scale dots a block.
  const unit = (2 * scale * (CAMERA - DEPTH / 2)) / CAMERA;
  // The front of the logo on whole cells, so that its edges are full cells when it faces the front.
  const front = 8 * scale;
  const centerX = Math.round((dotWidth - front) / 4) * 2 + front / 2 + pose.shift * unit;
  const centerY = Math.round((dotHeight - front) / 8) * 4 + front / 2;
  const m = rotation(pose.yaw, pose.pitch, pose.roll);
  // The camera, in the logo's own terms.
  const origin: Vec3 = [m[6]! * CAMERA, m[7]! * CAMERA, m[8]! * CAMERA];
  const boxes: Box[] = LOGO_BLOCKS.map((block, index) => {
    const [dx, dy, dz] = pose.offsets?.[index] ?? [0, 0, 0];
    const x = block.home[0] - SIDE / 2 + dx;
    const y = block.home[1] - SIDE / 2 + dy;
    return { min: [x, y, dz - DEPTH / 2], max: [x + 1, y + 1, dz + DEPTH / 2], shade: block.shade };
  });

  const faces: Face[] = [];
  for (const box of boxes) {
    for (let a = 0; a < 3; a++) {
      const u = (a + 1) % 3;
      const v = (a + 2) % 3;
      for (const side of [-1, 1]) {
        const plane = side > 0 ? box.max[a]! : box.min[a]!;
        // Facing away from the camera, or covered by a neighbour.
        if ((origin[a]! - plane) * side <= 0) continue;
        if (boxes.some((other) => other !== box && (side > 0 ? other.min[a] : other.max[a]) === plane &&
          other.min[u]! <= box.min[u]! && other.max[u]! >= box.max[u]! && other.min[v]! <= box.min[v]! && other.max[v]! >= box.max[v]!)) continue;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        const corner: Vec3 = [0, 0, 0];
        for (const cornerU of [box.min[u]!, box.max[u]!]) {
          for (const cornerV of [box.min[v]!, box.max[v]!]) {
            corner[a] = plane;
            corner[u] = cornerU;
            corner[v] = cornerV;
            const x = m[0]! * corner[0] + m[1]! * corner[1] + m[2]! * corner[2];
            const y = m[3]! * corner[0] + m[4]! * corner[1] + m[5]! * corner[2];
            const z = m[6]! * corner[0] + m[7]! * corner[1] + m[8]! * corner[2];
            const perspective = (unit * CAMERA) / (CAMERA - z);
            minX = Math.min(minX, centerX + x * perspective);
            maxX = Math.max(maxX, centerX + x * perspective);
            minY = Math.min(minY, centerY + y * perspective);
            maxY = Math.max(maxY, centerY + y * perspective);
          }
        }
        const bounds = {
          minX: Math.max(0, Math.floor(minX)),
          minY: Math.max(0, Math.floor(minY)),
          maxX: Math.min(dotWidth - 1, Math.ceil(maxX)),
          maxY: Math.min(dotHeight - 1, Math.ceil(maxY)),
        };
        if (bounds.maxX < bounds.minX || bounds.maxY < bounds.minY) continue;
        faces.push({
          axis: a, plane,
          uMin: box.min[u]!, uMax: box.max[u]!, vMin: box.min[v]!, vMax: box.max[v]!,
          ...bounds,
          rgb: shadeFace(base, box.shade * pose.brightness, [m[a]! * side, m[3 + a]! * side, m[6 + a]! * side]),
        });
      }
    }
  }

  // The nearest face through each dot.
  const depth = new Float32Array(dotWidth * dotHeight).fill(Infinity);
  const hits = new Int32Array(dotWidth * dotHeight).fill(-1);
  faces.forEach((face, index) => {
    const a = face.axis;
    const u = (a + 1) % 3;
    const v = (a + 2) % 3;
    for (let dotY = face.minY; dotY <= face.maxY; dotY++) {
      const sy = (dotY + 0.5 - centerY) / unit;
      for (let dotX = face.minX; dotX <= face.maxX; dotX++) {
        const sx = (dotX + 0.5 - centerX) / unit;
        const t = (face.plane - origin[a]!) / (m[a]! * sx + m[3 + a]! * sy - m[6 + a]! * CAMERA);
        const dot = dotY * dotWidth + dotX;
        if (!(t > 0 && t < depth[dot]!)) continue;
        const hitU = origin[u]! + t * (m[u]! * sx + m[3 + u]! * sy - m[6 + u]! * CAMERA);
        const hitV = origin[v]! + t * (m[v]! * sx + m[3 + v]! * sy - m[6 + v]! * CAMERA);
        if (hitU < face.uMin || hitU > face.uMax || hitV < face.vMin || hitV > face.vMax) continue;
        depth[dot] = t;
        hits[dot] = index;
      }
    }
  });

  const lines: string[] = [];
  for (let row = 0; row < rows; row++) {
    let line = "";
    for (let column = 0; column < columns; column++) {
      let bits = 0;
      let count = 0;
      const sum: Rgb = [0, 0, 0];
      for (let i = 0; i < 8; i++) {
        const hit = hits[(row * 4 + (i >> 1)) * dotWidth + column * 2 + (i & 1)]!;
        if (hit < 0) continue;
        const rgb = faces[hit]!.rgb;
        bits |= DOT_BITS[i]!;
        count++;
        sum[0] += rgb[0];
        sum[1] += rgb[1];
        sum[2] += rgb[2];
      }
      if (!bits) {
        line += " ";
        continue;
      }
      const step = (value: number) => Math.round(value / count / COLOR_STEP) * COLOR_STEP;
      line += paint(String.fromCharCode(0x2800 + bits), [step(sum[0]), step(sum[1]), step(sum[2])]);
    }
    lines.push(line);
  }
  return lines;
}

/**
 * A face's colour from its direction (seen from the camera): light all around, light
 * from LIGHT, a little light on faces turned sideways, and a highlight toward white.
 */
function shadeFace(base: Rgb, brightness: number, [nx, ny, nz]: Vec3): Rgb {
  const diffuse = Math.max(0, nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]);
  const rim = Math.max(0, nx * 0.8 - nz * 0.3);
  const specular = Math.max(0, nx * HALF_VECTOR[0] + ny * HALF_VECTOR[1] + nz * HALF_VECTOR[2]) ** 24 * 0.6;
  const color = shade(base, brightness * (0.45 + diffuse * 0.78 + rim * 0.25));
  const white = Math.min(HIGHLIGHT, specular);
  return color.map((value) => value + (255 - value) * white) as Rgb;
}

function rotation(yaw: number, pitch: number, roll: number): number[] {
  const [sy, cy, sx, cx, sz, cz] = [Math.sin(yaw), Math.cos(yaw), Math.sin(pitch), Math.cos(pitch), Math.sin(roll), Math.cos(roll)];
  const ry = [cy, 0, sy, 0, 1, 0, -sy, 0, cy];
  const rx = [1, 0, 0, 0, cx, -sx, 0, sx, cx];
  const rz = [cz, -sz, 0, sz, cz, 0, 0, 0, 1];
  return multiply(rz, multiply(rx, ry));
}

function multiply(a: number[], b: number[]): number[] {
  const result = new Array<number>(9);
  for (let row = 0; row < 3; row++) {
    for (let column = 0; column < 3; column++) {
      result[row * 3 + column] = a[row * 3]! * b[column]! + a[row * 3 + 1]! * b[3 + column]! + a[row * 3 + 2]! * b[6 + column]!;
    }
  }
  return result;
}

function normalize(v: Vec3): Vec3 {
  const length = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / length, v[1] / length, v[2] / length];
}

/** 0..1, eased at both ends. */
export function smooth(value: number): number {
  const t = Math.max(0, Math.min(1, value));
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** A step of the puzzle, in ms. */
const PUZZLE_STEP_MS = 300;
const PUZZLE_STEPS = 12;
/** The blocks' way back home after the steps, and their rest there, in ms. */
const PUZZLE_RETURN_MS = 1000;
const PUZZLE_HOLD_MS = 600;
/** A round of the puzzle: the blocks move, go home and rest. */
export const PUZZLE_CYCLE_MS = PUZZLE_STEP_MS * PUZZLE_STEPS + PUZZLE_RETURN_MS + PUZZLE_HOLD_MS;
/** A block's moves, sideways ones twice as likely as ones in depth. */
const PUZZLE_MOVES: readonly Vec3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

/** 0..1 from an integer, the same each time. */
function hash(value: number): number {
  let x = Math.imul(value ^ 0x9e3779b9, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

/**
 * The places of the blocks after each step of the given round: a step moves one or two
 * blocks to a free place beside them, within the 4 x 4 grid and one block in depth.
 */
function shuffleSteps(cycle: number): Vec3[][] {
  let positions = LOGO_BLOCKS.map((block) => block.home);
  const steps = [positions];
  let lastMoved = new Set<number>();
  let seed = cycle * 7919 + 1;
  const next = () => hash(seed++);
  const key = ([x, y, z]: Vec3) => ((z + 1) * SIDE + y) * SIDE + x;
  for (let step = 0; step < PUZZLE_STEPS; step++) {
    const occupied = new Set(positions.map(key));
    const nextPositions = [...positions];
    const moved = new Set<number>();
    const count = next() < 0.4 ? 2 : 1;
    for (let move = 0; move < count; move++) {
      const candidates: { block: number; target: Vec3 }[] = [];
      positions.forEach(([x, y, z], block) => {
        if (moved.has(block)) return;
        for (const [dx, dy, dz] of PUZZLE_MOVES) {
          const target: Vec3 = [x + dx, y + dy, z + dz];
          if (target[0] < 0 || target[0] >= SIDE || target[1] < 0 || target[1] >= SIDE || target[2] < -1 || target[2] > 1 || occupied.has(key(target))) continue;
          candidates.push({ block, target });
        }
      });
      // A block that has just moved rests a step, when another can move.
      const fresh = candidates.filter((candidate) => !lastMoved.has(candidate.block));
      const pool = fresh.length ? fresh : candidates;
      const choice = pool[Math.floor(next() * pool.length)];
      if (!choice) break;
      occupied.add(key(choice.target));
      nextPositions[choice.block] = choice.target;
      moved.add(choice.block);
    }
    lastMoved = moved;
    positions = nextPositions;
    steps.push(positions);
  }
  return steps;
}

/** Each block's move from its place, elapsed ms into the puzzle, which starts with all blocks home. */
export function puzzleOffsets(elapsed: number): Vec3[] {
  const time = Math.max(0, elapsed);
  const cycle = Math.floor(time / PUZZLE_CYCLE_MS);
  const local = time - cycle * PUZZLE_CYCLE_MS;
  const steps = shuffleSteps(cycle);
  const offset = (position: Vec3, index: number): Vec3 => {
    const home = LOGO_BLOCKS[index]!.home;
    return [position[0] - home[0], position[1] - home[1], position[2] - home[2]];
  };
  const moving = PUZZLE_STEP_MS * PUZZLE_STEPS;
  if (local < moving) {
    const step = Math.floor(local / PUZZLE_STEP_MS);
    const progress = smooth((local - step * PUZZLE_STEP_MS) / PUZZLE_STEP_MS);
    return steps[step]!.map((from, index) => {
      const a = offset(from, index);
      const b = offset(steps[step + 1]![index]!, index);
      return [a[0] + (b[0] - a[0]) * progress, a[1] + (b[1] - a[1]) * progress, a[2] + (b[2] - a[2]) * progress];
    });
  }
  if (local < moving + PUZZLE_RETURN_MS) {
    // Home all at once, every other block arcing in front of the logo and the rest behind,
    // no further than a block in depth, which the room has space for.
    const u = (local - moving) / PUZZLE_RETURN_MS;
    const remaining = 1 - smooth(u);
    const arc = Math.sin(Math.PI * u) * 0.8;
    return steps[PUZZLE_STEPS]!.map((position, index) => {
      const [x, y, z] = offset(position, index);
      return [x * remaining, y * remaining, Math.max(-1, Math.min(1, z * remaining + (index % 2 === 0 ? arc : -arc)))];
    });
  }
  return LOGO_BLOCKS.map(() => [0, 0, 0]);
}
