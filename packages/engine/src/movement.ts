// Movement as in the 2023 Movement.cs (SPEC 4.1). This is the only movement code: step()
// and the browser's prediction both call movePlayer() and applyPress().
import type { MapDef, Rect } from './map/index.js';
import type { Direction, MoveWorld } from './types.js';

/** What movement reads and writes on a player. */
export interface Mover {
  x: number;
  y: number;
  dir: Direction | null;
  queued: Direction | null;
}

/** Another player's circle. Bodies that are not on the field do not block. */
export interface Body {
  readonly x: number;
  readonly y: number;
  readonly onField: boolean;
}

/** The settings movement depends on: all the browser needs for prediction. */
export interface MovementSettings {
  readonly tickRate: number;
  readonly movement: { readonly speed: number; readonly playersBlock: boolean };
  readonly sizes: { readonly playerRadius: number };
}

// Movement.cs: Physics2D.BoxCast(position, Vector2.one * 0.75f, 0, direction, 1.5f, obstacleLayer)
const PROBE_HALF = 0.375;
const PROBE_REACH = 1.5;
const FAR = 1e6;
/** How far past a wall corner a sliding circle goes, so that rounding cannot leave it touching. */
const CLEARANCE = 1e-9;
/** Unit steps of the search for a free spot: the four axes, then the diagonals. */
const RING: readonly [number, number][] = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
  [Math.SQRT1_2, Math.SQRT1_2],
  [-Math.SQRT1_2, Math.SQRT1_2],
  [-Math.SQRT1_2, -Math.SQRT1_2],
  [Math.SQRT1_2, -Math.SQRT1_2],
];
const SPOT_RINGS = 40;

export function movementWorld(settings: MovementSettings, map: Pick<MapDef, 'bounds' | 'walls'>): MoveWorld {
  const r = settings.sizes.playerRadius;
  const b = map.bounds;
  const walls: Rect[] = map.walls.map((w) => ({ ...w }));
  // The outer walls sit just outside bounds, so a circle whose centre is at a bound touches them.
  const outer: Rect[] = [
    { xMin: -FAR, xMax: b.xMin - r, yMin: -FAR, yMax: FAR },
    { xMin: b.xMax + r, xMax: FAR, yMin: -FAR, yMax: FAR },
    { xMin: -FAR, xMax: FAR, yMin: -FAR, yMax: b.yMin - r },
    { xMin: -FAR, xMax: FAR, yMin: b.yMax + r, yMax: FAR },
  ];
  return {
    step: settings.movement.speed / settings.tickRate,
    radius: r,
    // Never wider than the player: one that stands against a wall must be able to turn along it.
    probeHalf: Math.min(PROBE_HALF, r * (1 - 1e-6)),
    bounds: { ...b },
    walls,
    solid: [...walls, ...outer],
    playersBlock: settings.movement.playersBlock,
  };
}

/** Whether the probe box swept 1.5 units from (x, y) in this direction hits no wall. */
export function isFree(world: MoveWorld, x: number, y: number, dir: Direction): boolean {
  const half = world.probeHalf;
  let xMin = x - half;
  let xMax = x + half;
  let yMin = y - half;
  let yMax = y + half;
  if (dir === 'right') xMax += PROBE_REACH;
  else if (dir === 'left') xMin -= PROBE_REACH;
  else if (dir === 'up') yMax += PROBE_REACH;
  else yMin -= PROBE_REACH;
  for (const w of world.solid) {
    if (xMin < w.xMax && w.xMin < xMax && yMin < w.yMax && w.yMin < yMax) return false;
  }
  return true;
}

/**
 * A direction key press: if the way is free it becomes the direction at once and clears the
 * queue; otherwise it is queued and retried every tick. Returns whether it was queued.
 */
export function applyPress(world: MoveWorld, mover: Mover, dir: Direction): boolean {
  if (isFree(world, mover.x, mover.y, dir)) {
    mover.dir = dir;
    mover.queued = null;
    return false;
  }
  mover.queued = dir;
  return true;
}

/** One tick of movement for one player: retry the queued turn, then move unless held. */
export function movePlayer(world: MoveWorld, mover: Mover, bodies: readonly Body[], held: boolean): void {
  if (mover.queued && isFree(world, mover.x, mover.y, mover.queued)) {
    mover.dir = mover.queued;
    mover.queued = null;
  }
  if (!held) advance(world, mover, bodies);
}

/**
 * Moves along the current direction until something stops it: the bounds (a clamp), inner walls
 * (circles may not overlap them) and, with playersBlock, other circles (stop at contact, no pushing).
 *
 * In Unity a circle that caught a wall's corner slid off it. Here a circle stopped only by corners
 * that the turn test's box clears slides sideways with the rest of its step, so a turn the test
 * allowed does get through a gap instead of snagging on the fence end. Players never slide.
 */
function advance(world: MoveWorld, mover: Mover, bodies: readonly Body[]): void {
  const dir = mover.dir;
  if (!dir) return;
  const ahead = sweep(world, mover, dir, world.step, bodies);
  shift(mover, dir, ahead.travel);
  if (ahead.slide && ahead.travel < world.step) {
    const aside = sweep(world, mover, ahead.slide, Math.min(world.step - ahead.travel, ahead.clear), bodies);
    shift(mover, ahead.slide, aside.travel);
  }
}

interface Sweep {
  /** How far the centre can go, at most the distance asked. */
  travel: number;
  /** When what stops it is only wall corners outside the probe box, all on one side: the way off them. */
  slide: Direction | null;
  /** How far sideways it must go to clear those corners. */
  clear: number;
}

const SIDEWAYS: Readonly<Record<Direction, readonly [Direction, Direction]>> = {
  up: ['left', 'right'],
  down: ['left', 'right'],
  left: ['down', 'up'],
  right: ['down', 'up'],
};

/** How far a circle can go from where it is in one direction, and what stops it. */
function sweep(world: MoveWorld, from: Mover, dir: Direction, distance: number, bodies: readonly Body[]): Sweep {
  // Work in forward/lateral coordinates: u grows in the direction of travel, v is across it.
  const horizontal = dir === 'left' || dir === 'right';
  const sign = dir === 'right' || dir === 'up' ? 1 : -1;
  const u = sign * (horizontal ? from.x : from.y);
  const v = horizontal ? from.y : from.x;
  const r = world.radius;
  const b = world.bounds;

  const boundU = horizontal ? (sign > 0 ? b.xMax : -b.xMin) : sign > 0 ? b.yMax : -b.yMin;
  let travel = Math.min(distance, Math.max(0, boundU - u));
  let slide: Direction | null = null;
  let clear = 0;

  for (const w of world.walls) {
    const uMin = horizontal ? (sign > 0 ? w.xMin : -w.xMax) : sign > 0 ? w.yMin : -w.yMax;
    if (uMin < u) continue; // the wall's near face is behind the centre
    const vMin = horizontal ? w.yMin : w.xMin;
    const vMax = horizontal ? w.yMax : w.xMax;
    const dv = v < vMin ? vMin - v : v > vMax ? v - vMax : 0;
    if (dv >= r) continue;
    const t = Math.max(0, uMin - u - Math.sqrt(r * r - dv * dv));
    if (t > travel) continue;
    const side = dv >= world.probeHalf ? SIDEWAYS[dir][v < vMin ? 0 : 1] : null;
    if (t < travel) {
      travel = t;
      slide = side;
      clear = r - dv + CLEARANCE;
    } else if (side !== slide) {
      slide = null; // stopped by two things at once with no single way off
    } else {
      clear = Math.max(clear, r - dv + CLEARANCE);
    }
  }

  if (world.playersBlock) {
    const reach = 2 * r;
    const self: unknown = from;
    for (const other of bodies) {
      if (other === self || !other.onField) continue;
      const ou = sign * (horizontal ? other.x : other.y);
      if (ou <= u) continue; // behind or level: moving on only separates them
      const dv = Math.abs((horizontal ? other.y : other.x) - v);
      if (dv >= reach) continue;
      const t = Math.max(0, ou - u - Math.sqrt(reach * reach - dv * dv));
      if (t <= travel) {
        travel = t;
        slide = null;
      }
    }
  }
  return { travel, slide, clear };
}

function shift(mover: Mover, dir: Direction, distance: number): void {
  if (distance <= 0) return;
  const signed = dir === 'right' || dir === 'up' ? distance : -distance;
  if (dir === 'left' || dir === 'right') mover.x += signed;
  else mover.y += signed;
}

/** Whether a circle overlaps any inner wall. */
export function circleHitsWall(world: MoveWorld, x: number, y: number): boolean {
  const r = world.radius;
  return world.walls.some((w) => {
    const dx = x < w.xMin ? w.xMin - x : x > w.xMax ? x - w.xMax : 0;
    const dy = y < w.yMin ? w.yMin - y : y > w.yMax ? y - w.yMax : 0;
    return dx * dx + dy * dy < r * r;
  });
}

/**
 * The nearest place to (x, y) where a circle is inside the bounds, clear of the inner walls and
 * not overlapping any body on the field: (x, y) itself when it is free, else the first free point
 * on rings around it, half a radius apart. Gives (x, y) back if nothing near is free.
 * Uses only + and *, so it gives the same answer on every machine.
 */
export function nearestFreeSpot(world: MoveWorld, x: number, y: number, bodies: readonly Body[]): { x: number; y: number } {
  const b = world.bounds;
  const gap = 2 * world.radius;
  const free = (px: number, py: number) =>
    px >= b.xMin &&
    px <= b.xMax &&
    py >= b.yMin &&
    py <= b.yMax &&
    !circleHitsWall(world, px, py) &&
    bodies.every((o) => !o.onField || Math.hypot(o.x - px, o.y - py) >= gap);
  if (free(x, y)) return { x, y };
  for (let ring = 1; ring <= SPOT_RINGS; ring++) {
    const d = (ring * world.radius) / 2;
    for (const [dx, dy] of RING) {
      if (free(x + dx * d, y + dy * d)) return { x: x + dx * d, y: y + dy * d };
    }
  }
  return { x, y };
}
