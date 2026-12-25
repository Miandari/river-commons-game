// What the renderer draws each display frame, and the interface of everything that feeds it:
// the live game, the practice round, demos, the waiting-screen picture and the spectator view.
import type { Direction, PublicItem } from '@river/engine';

export interface DrawnPlayer {
  seat: number;
  letter: string;
  x: number;
  y: number;
  dir: Direction | null;
  alive: boolean;
  /** False while out or hidden while away; the character fades away. */
  onField: boolean;
  away: boolean;
  isBot: boolean;
  frozen: boolean;
}

export interface FieldFrame {
  /** Only the first `playerCount` entries are in use; the rest are kept for reuse. */
  players: DrawnPlayer[];
  playerCount: number;
  /** Items on the field now. The renderer only reads this array. */
  items: readonly PublicItem[];
  /** The seat drawn with the ring and the word You, or null. */
  you: number | null;
  /** A faint circle around this seat's character showing how far the punish key reaches (the instruction demo), or null. */
  reach: { seat: number; radius: number } | null;
}

/**
 * An effect that goes with something on the field. `eat` and `clean` are given in the same frame
 * in which their item leaves `items`, so the renderer plays them where the item was.
 */
export type FieldEffect =
  | { kind: 'eat' | 'clean'; item: number; x: number; y: number }
  /** A key press reached `target`; `by` is the presser when this viewer may know it. */
  | { kind: 'punish'; target: number; by: number | null };

export interface FieldSource {
  /** Brings the frame up to this moment (performance.now() ms). Reuses the frame's objects. */
  fill(now: number, frame: FieldFrame): void;
  /** Moves the effects that became visible since the last call into `out`. */
  takeEffects(out: FieldEffect[]): void;
}

export function emptyFrame(): FieldFrame {
  return { players: [], playerCount: 0, items: [], you: null, reach: null };
}

/** The frame's player slot at `index`, made on first use. */
export function playerSlot(frame: FieldFrame, index: number): DrawnPlayer {
  let p = frame.players[index];
  if (!p) {
    p = { seat: 0, letter: '', x: 0, y: 0, dir: null, alive: true, onField: true, away: false, isBot: false, frozen: false };
    frame.players[index] = p;
  }
  return p;
}

/** Copies the public fields of a player into a drawn slot. */
export function copyPlayer(
  to: DrawnPlayer,
  from: { seat: number; letter: string; x: number; y: number; dir: Direction | null; alive: boolean; onField: boolean; away: boolean; isBot: boolean; frozen: boolean },
): void {
  to.seat = from.seat;
  to.letter = from.letter;
  to.x = from.x;
  to.y = from.y;
  to.dir = from.dir;
  to.alive = from.alive;
  to.onField = from.onField;
  to.away = from.away;
  to.isBot = from.isBot;
  to.frozen = from.frozen;
}
