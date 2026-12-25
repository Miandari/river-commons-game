// Starting positions (SPEC 4.1): fixed points in seat order, or uniform random spots in the start
// regions that clear the walls and each other. When random draws cannot place everyone (a crowded
// region), a grid packing is used instead. createGame checks that the packing holds every seat,
// so setting up a later round never fails in the middle of a game.
import { startAreas, type Rect } from './map/index.js';
import { circleHitsWall } from './movement.js';
import { randomInt, STREAMS, uniform, type RngState } from './rng.js';
import type { GameState, MoveWorld } from './types.js';

/** Random draws per player before falling back to the grid packing. */
const RANDOM_TRIES = 2000;

/** Puts every player who is still in the game on a starting spot, standing still. */
export function placeStarts(state: GameState): void {
  const { map, world } = state;
  for (const p of state.players) {
    p.dir = null;
    p.queued = null;
  }
  if (map.starts.mode === 'fixed') {
    const points = map.starts.points;
    state.players.forEach((p, index) => {
      if (p.alive) [p.x, p.y] = points[index]!;
    });
    return;
  }
  const playing = state.players.filter((p) => p.alive);
  const areas = startAreas(map, state.layout);
  const spots = randomStarts(world, areas, playing.length, state.rng[STREAMS.starts]!) ?? packedStarts(world, areas, playing.length);
  if (spots.length < playing.length) {
    // createGame refuses seat counts the packing cannot hold, so this means a broken invariant.
    throw new Error(`Map "${map.id}" has room to start only ${spots.length} of ${playing.length} players.`);
  }
  playing.forEach((p, i) => ([p.x, p.y] = spots[i]!));
}

/** Uniform spots in the start areas (weighted by their size), or null when some player found none. */
function randomStarts(world: MoveWorld, areas: readonly Rect[], count: number, stream: RngState): [number, number][] | null {
  const weights = areas.map((a) => (a.xMax - a.xMin + 1) * (a.yMax - a.yMin + 1));
  const total = weights.reduce((sum, w) => sum + w, 0);
  const b = world.bounds;
  const spots: [number, number][] = [];
  for (let n = 0; n < count; n++) {
    let found = false;
    for (let attempt = 0; attempt < RANDOM_TRIES && !found; attempt++) {
      let k = randomInt(stream, total);
      let area = areas[0]!;
      for (let i = 0; i < areas.length; i++) {
        if (k < weights[i]!) {
          area = areas[i]!;
          break;
        }
        k -= weights[i]!;
      }
      const x = uniform(stream, Math.max(area.xMin, b.xMin), Math.min(area.xMax, b.xMax));
      const y = uniform(stream, Math.max(area.yMin, b.yMin), Math.min(area.yMax, b.yMax));
      if (fits(world, spots, x, y)) {
        spots.push([x, y]);
        found = true;
      }
    }
    if (!found) return null;
  }
  return spots;
}

/**
 * Up to `count` spots on a grid over the start areas, row by row, two radii apart and clear of the
 * walls. Deterministic: the same map always gives the same spots.
 */
export function packedStarts(world: MoveWorld, areas: readonly Rect[], count: number): [number, number][] {
  // A hair more than two radii, so rounding never puts two grid neighbours closer than that.
  const spacing = 2 * world.radius * (1 + 1e-9);
  const b = world.bounds;
  const spots: [number, number][] = [];
  for (const area of areas) {
    const xMin = Math.max(area.xMin, b.xMin);
    const xMax = Math.min(area.xMax, b.xMax);
    const yMin = Math.max(area.yMin, b.yMin);
    const yMax = Math.min(area.yMax, b.yMax);
    for (let row = 0; yMin + row * spacing <= yMax; row++) {
      for (let col = 0; xMin + col * spacing <= xMax; col++) {
        if (spots.length >= count) return spots;
        const x = xMin + col * spacing;
        const y = yMin + row * spacing;
        if (fits(world, spots, x, y)) spots.push([x, y]);
      }
    }
  }
  return spots;
}

/** Whether a player's circle at (x, y) clears the inner walls and every spot taken so far. */
function fits(world: MoveWorld, taken: readonly [number, number][], x: number, y: number): boolean {
  const gap = 2 * world.radius;
  return !circleHitsWall(world, x, y) && taken.every(([tx, ty]) => Math.hypot(tx - x, ty - y) >= gap);
}
