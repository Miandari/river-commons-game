// Own-player prediction for the browser. It runs the very functions step() uses for one player:
// the same applyPress for key presses and the same movePlayer for the tick's movement.
import { applyPress, movePlayer, type Body, type Mover } from './movement.js';
import type { Direction, MoveWorld } from './types.js';

export interface PredictedTick {
  /** For each press, whether it had to wait (was queued), as the server will log it. */
  queued: boolean[];
}

/**
 * Advances one player by one tick, in place: applies this tick's direction presses, then moves.
 * `others` are the other players as last seen (bodies with onField false do not block).
 * Pass held = true while the player is frozen or the round has not started.
 */
export function predictTick(
  world: MoveWorld,
  me: Mover,
  others: readonly Body[],
  presses: readonly Direction[] = [],
  held = false,
): PredictedTick {
  const queued = presses.map((dir) => applyPress(world, me, dir));
  movePlayer(world, me, others, held);
  return { queued };
}
