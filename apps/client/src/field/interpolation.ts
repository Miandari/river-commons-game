// Drawing other players a little in the past: a buffer of snapshots keyed on the server's clock,
// and interpolation between the two around the time being drawn. Pure: no Pixi, no DOM.
import type { PublicPlayer } from '@river/engine';
import type { DrawnPlayer } from './frame.js';
import { copyPlayer } from './frame.js';

export interface Timed {
  /** Server clock, ms. */
  serverTime: number;
}

export interface Bracket<S> {
  before: S;
  after: S;
  /** 0 at `before`, 1 at `after`; above 1 when drawing past the newest snapshot. */
  alpha: number;
}

/** Snapshots in the order of their server time, oldest first, at most `capacity` of them. */
export class SnapshotBuffer<S extends Timed> {
  private readonly list: S[] = [];
  private readonly found: Bracket<S> = { before: undefined as unknown as S, after: undefined as unknown as S, alpha: 0 };

  constructor(private readonly capacity = 90) {}

  /** Adds a snapshot. One that is not newer than the newest is dropped (returns false). */
  push(snapshot: S): boolean {
    const last = this.list[this.list.length - 1];
    if (last && snapshot.serverTime <= last.serverTime) return false;
    this.list.push(snapshot);
    if (this.list.length > this.capacity) this.list.shift();
    return true;
  }

  get size(): number {
    return this.list.length;
  }

  latest(): S | undefined {
    return this.list[this.list.length - 1];
  }

  clear(): void {
    this.list.length = 0;
  }

  /**
   * The snapshots around `time`. Before the oldest: the oldest twice (alpha 0). Past the newest:
   * the last two, with alpha above 1, so the caller may extrapolate a little. The returned object
   * is reused by the next call.
   */
  bracket(time: number): Bracket<S> | null {
    const list = this.list;
    const n = list.length;
    if (n === 0) return null;
    const out = this.found;
    if (n === 1 || time <= list[0]!.serverTime) {
      out.before = list[0]!;
      out.after = list[0]!;
      out.alpha = 0;
      return out;
    }
    let i = n - 1;
    while (i > 0 && list[i - 1]!.serverTime > time) i--;
    // list[i - 1] <= time < list[i], or i = n - 1 when time is past the newest.
    const a = list[i - 1]!;
    const b = list[i]!;
    out.before = a;
    out.after = b;
    out.alpha = (time - a.serverTime) / (b.serverTime - a.serverTime);
    return out;
  }
}

/** How far past the newest snapshot positions are carried on, as a fraction of the last gap. */
export const MAX_EXTRAPOLATION = 1.5;

/**
 * One player between two snapshots. A move too long to be walking (a new round, coming back to
 * the field) is not smoothed: the player is drawn where it was, then where it is.
 */
export function interpolatePlayer(a: PublicPlayer, b: PublicPlayer, alpha: number, maxStep: number, out: DrawnPlayer): void {
  const t = Math.min(alpha, MAX_EXTRAPOLATION);
  const from = t < 1 ? a : b;
  copyPlayer(out, from);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const walking = a.onField && b.onField && Math.abs(dx) + Math.abs(dy) <= maxStep;
  if (!walking) {
    if (t >= 0.5) copyPlayer(out, b);
    return;
  }
  out.x = a.x + dx * t;
  out.y = a.y + dy * t;
  // Facing follows the newer snapshot as soon as it has started to show.
  if (t > 0) out.dir = b.dir;
}

/** The longest distance a player can walk between two snapshots this far apart. */
export function walkLimit(speed: number, gapMs: number): number {
  return speed * (gapMs / 1000) * 1.5 + 0.05;
}
