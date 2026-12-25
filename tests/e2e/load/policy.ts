// How a load client plays: a simple person-like plan that keeps the group alive for the whole
// five minutes under the brief's rules (oranges grow only while the river holds 5 pieces of trash
// or fewer, and health runs out 30 seconds after the last orange). Random presses would let every
// player starve within a minute or so and end the game early (all out), which would take the load
// away. Pure functions, tested in policy.test.ts.

export type Direction = 'up' | 'down' | 'left' | 'right';

export interface Point {
  x: number;
  y: number;
}

/** What the plan reads from the public state. */
export interface Seen {
  players: ReadonlyArray<{ seat: number; x: number; y: number; dir: Direction | null; alive: boolean }>;
  items: ReadonlyArray<{ kind: string; x: number; y: number }>;
}

/**
 * cleaner: cleans whenever there is trash; helper: once 3 pieces are in the river; eater: only
 * when the river reaches the growth limit (5). Everyone eats when hungry.
 */
export type Role = 'cleaner' | 'helper' | 'eater';

export const ROLES: readonly Role[] = ['cleaner', 'helper', 'eater', 'eater'];

const CLEAN_FROM: Record<Role, number> = { cleaner: 1, helper: 3, eater: 5 };
/** Below this health a player goes for the nearest orange whatever its role (health starts at 30). */
export const HUNGRY_BELOW = 14;
/** Closer than this on an axis counts as there (as the engine's bots steer). */
const ARRIVE = 0.25;

export interface Choice {
  target: Point | null;
  why: 'eat' | 'clean' | 'none';
}

export function chooseTarget(seen: Seen, seat: number, health: number | null, role: Role): Choice {
  const me = seen.players.find((p) => p.seat === seat);
  if (!me || !me.alive) return { target: null, why: 'none' };
  const oranges = seen.items.filter((i) => i.kind === 'orange');
  const trash = seen.items.filter((i) => i.kind === 'trash');
  const hungry = health !== null && health < HUNGRY_BELOW;
  const orange = nearest(me, oranges);
  if (hungry && orange) return { target: orange, why: 'eat' };
  if (trash.length >= CLEAN_FROM[role]) return { target: nearest(me, trash)!, why: 'clean' };
  if (orange) return { target: orange, why: 'eat' };
  const piece = nearest(me, trash);
  return piece ? { target: piece, why: 'clean' } : { target: null, why: 'none' };
}

/** The key toward a target: along the axis with the larger distance, as the engine's bots steer. */
export function steer(from: Point, to: Point): Direction | null {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) < ARRIVE && Math.abs(dy) < ARRIVE) return null;
  if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? 'right' : 'left';
  return dy > 0 ? 'up' : 'down';
}

/** The two ways across a direction, the negative one first. */
const SIDEWAYS: Record<Direction, [Direction, Direction]> = { up: ['left', 'right'], down: ['left', 'right'], left: ['down', 'up'], right: ['down', 'up'] };

/**
 * The press to send now, or null: a new direction when the wanted one differs from the current
 * one, and now and then the same key again, as people tap keys they are already holding. A player
 * who has not moved since the last look (`stuck`: another player in the way, or the edge) turns
 * sideways, toward the target if it can; otherwise two players heading for each other would wait
 * for good, as players block (and that is how a whole group could starve).
 */
export function pressFor(seen: Seen, seat: number, health: number | null, role: Role, random: () => number, stuck = false): Direction | null {
  const me = seen.players.find((p) => p.seat === seat);
  if (!me || !me.alive) return null;
  const { target } = chooseTarget(seen, seat, health, role);
  if (stuck && me.dir) {
    const [a, b] = SIDEWAYS[me.dir];
    const along = a === 'left' ? (target ? target.x - me.x : 0) : target ? target.y - me.y : 0;
    if (Math.abs(along) >= ARRIVE) return along < 0 ? a : b;
    return random() < 0.5 ? a : b;
  }
  const want = target ? steer(me, target) : null;
  if (want === null) return null;
  if (want !== me.dir) return want;
  return random() < 0.1 ? want : null;
}

function nearest<T extends Point>(from: Point, items: readonly T[]): T | null {
  let best: T | null = null;
  let bestDistance = Infinity;
  for (const item of items) {
    const d = Math.abs(item.x - from.x) + Math.abs(item.y - from.y);
    if (d < bestDistance) {
      best = item;
      bestDistance = d;
    }
  }
  return best;
}
