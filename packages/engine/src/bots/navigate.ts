// Finding the way around inner walls. Without inner walls a bot steers straight (along the
// larger gap, as river_sim.c moves). With them it follows a shortest path over the whole-number
// cells, from a breadth-first search outward from its target.
import type { Layout } from '../map/index.js';
import { circleHitsWall, isFree } from '../movement.js';
import type { Direction, MoveWorld } from '../types.js';
import type { Point } from './helpers.js';

/** Closer than this on both axes counts as arrived. */
export const ARRIVE = 0.25;

interface Grid {
  x0: number;
  y0: number;
  cols: number;
  rows: number;
  /** 1 where a player's circle centred on the cell clears every wall. */
  open: Uint8Array;
  /** Steps to each cell from a target cell (-1: cannot get there), by target cell, oldest first. */
  fields: Map<number, Int32Array>;
}

const STEPS: readonly [Direction, number, number][] = [
  ['right', 1, 0],
  ['left', -1, 0],
  ['up', 0, 1],
  ['down', 0, -1],
];
export const REVERSE: Readonly<Record<Direction, Direction>> = { up: 'down', down: 'up', left: 'right', right: 'left' };
/** Distance fields kept per game: targets repeat from one decision to the next. */
const KEPT_FIELDS = 64;
const grids = new WeakMap<MoveWorld, Grid>();

/** The direction toward a target: along the axis with the larger distance, the other if that way is walled. */
export function steer(world: MoveWorld, from: Point, to: Point): Direction | null {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) < ARRIVE && Math.abs(dy) < ARRIVE) return null;
  const alongX: Direction | null = Math.abs(dx) < ARRIVE ? null : dx > 0 ? 'right' : 'left';
  const alongY: Direction | null = Math.abs(dy) < ARRIVE ? null : dy > 0 ? 'up' : 'down';
  const [first, second] = Math.abs(dx) >= Math.abs(dy) ? [alongX, alongY] : [alongY, alongX];
  if (first && isFree(world, from.x, from.y, first)) return first;
  if (second && isFree(world, from.x, from.y, second)) return second;
  return first ?? second;
}

/**
 * The direction to press to get to a target, around inner walls: toward the neighbouring cell
 * that is fewest steps from the target. A turn that is not free yet is only queued, and happens
 * later only if the player goes on, so it counts only while going on also gets closer. On a tie
 * the bot keeps its direction, then takes the straight one, then another free turn, then a queued
 * one, and turns back last while the way ahead is open: it moves more than a cell between
 * decisions, and turning back on a tie can swing it in and out of a dead end for good.
 */
export function navigate(world: MoveWorld, layout: Layout, mover: Point & { dir: Direction | null }, to: Point): Direction | null {
  const straight = steer(world, mover, to);
  if (world.walls.length === 0 || straight === null) return straight;
  const grid = gridFor(world, layout);
  const goal = nearestOpen(grid, cellAt(grid, to.x, to.y));
  const here = cellAt(grid, mover.x, mover.y);
  if (goal < 0 || goal === here) return straight;
  const field = distancesTo(grid, goal);
  const stepsAfter = (dx: number, dy: number) => {
    const next = cellAt(grid, mover.x + dx, mover.y + dy);
    return next < 0 || field[next]! < 0 ? Infinity : field[next]!;
  };
  const now = here >= 0 && field[here]! >= 0 ? field[here]! : Infinity;
  const current = STEPS.find(([dir]) => dir === mover.dir);
  const ahead = current !== undefined && isFree(world, mover.x, mover.y, current[0]);
  const goingOn = ahead && stepsAfter(current![1], current![2]) <= now;

  let best = Infinity;
  let choice: Direction | null = null;
  for (const [dir, dx, dy] of STEPS) {
    const steps = stepsAfter(dx, dy);
    const free = isFree(world, mover.x, mover.y, dir);
    if (steps === Infinity || (!free && !goingOn)) continue;
    const back = ahead && dir === REVERSE[mover.dir!];
    const tie = dir === mover.dir ? 0 : back ? 4 : !free ? 3 : dir === straight ? 1 : 2;
    if (steps * 5 + tie < best) {
      best = steps * 5 + tie;
      choice = dir;
    }
  }
  return choice ?? straight;
}

function gridFor(world: MoveWorld, layout: Layout): Grid {
  let grid = grids.get(world);
  if (grid) return grid;
  const { x0, y0, cols, rows } = layout;
  const b = world.bounds;
  const open = new Uint8Array(cols * rows);
  for (let i = 0; i < open.length; i++) {
    const x = x0 + (i % cols);
    const y = y0 + Math.floor(i / cols);
    const inside = x >= b.xMin && x <= b.xMax && y >= b.yMin && y <= b.yMax;
    open[i] = inside && !circleHitsWall(world, x, y) ? 1 : 0;
  }
  grid = { x0, y0, cols, rows, open, fields: new Map() };
  grids.set(world, grid);
  return grid;
}

function cellAt(grid: Grid, x: number, y: number): number {
  const cx = Math.round(x) - grid.x0;
  const cy = Math.round(y) - grid.y0;
  if (cx < 0 || cy < 0 || cx >= grid.cols || cy >= grid.rows) return -1;
  return cy * grid.cols + cx;
}

/** The cell itself when a player fits there, else the nearest one that does (a wait point inside a rock). */
function nearestOpen(grid: Grid, cell: number): number {
  if (cell < 0 || grid.open[cell]) return cell;
  const { cols, rows, open } = grid;
  const seen = new Uint8Array(cols * rows);
  const queue = [cell];
  seen[cell] = 1;
  for (let head = 0; head < queue.length; head++) {
    const at = queue[head]!;
    if (open[at]) return at;
    const cx = at % cols;
    const cy = (at - cx) / cols;
    for (const [, dx, dy] of STEPS) {
      const nx = cx + dx;
      const ny = cy + dy;
      const next = ny * cols + nx;
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows || seen[next]) continue;
      seen[next] = 1;
      queue.push(next);
    }
  }
  return -1;
}

/** Breadth-first steps from the goal cell to every open cell it connects to. */
function distancesTo(grid: Grid, goal: number): Int32Array {
  const kept = grid.fields.get(goal);
  if (kept) return kept;
  const { cols, rows, open } = grid;
  const field = new Int32Array(cols * rows).fill(-1);
  const queue = new Int32Array(cols * rows);
  field[goal] = 0;
  queue[0] = goal;
  for (let head = 0, tail = 1; head < tail; head++) {
    const cell = queue[head]!;
    const cx = cell % cols;
    const cy = (cell - cx) / cols;
    for (const [, dx, dy] of STEPS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
      const next = ny * cols + nx;
      if (!open[next] || field[next]! >= 0) continue;
      field[next] = field[cell]! + 1;
      queue[tail++] = next;
    }
  }
  if (grid.fields.size >= KEPT_FIELDS) grid.fields.delete(grid.fields.keys().next().value!);
  grid.fields.set(goal, field);
  return field;
}
