// The own player, predicted in the browser with the engine's own movement code, and corrected from
// the server's word: restart from privateView.me and replay the presses the server has not applied
// yet (seq > lastSeq). Pure: no clock, no DOM. See docs/FIELD.md.
import { predictTick, type Body, type Direction, type MoveWorld, type Mover, type OwnMover, type Phase } from '@river/engine';

/** Tick counts of one round, as createGame derives them from the settings, and how health drops. */
export interface RoundTiming {
  countdown: number;
  play: number;
  /** Ticks in a second of play: health drops once per second. */
  second: number;
  /** Health lost each second of play, or null without starvation. */
  healthLoss: number | null;
}

export function roundTiming(settings: {
  tickRate: number;
  rounds: { countdownSeconds: number; durationSeconds: number };
  starvation: { enabled: boolean; lossPerSecond: number };
}): RoundTiming {
  const ticks = (s: number) => Math.round(s * settings.tickRate);
  const { enabled, lossPerSecond } = settings.starvation;
  return {
    countdown: ticks(settings.rounds.countdownSeconds),
    play: Math.max(1, ticks(settings.rounds.durationSeconds)),
    second: settings.tickRate,
    healthLoss: enabled && lossPerSecond > 0 ? lossPerSecond : null,
  };
}

/**
 * The tick in which a player with `health` at `tick` runs out, if nothing restores it: the
 * engine takes the loss on every full second of play (not on the round's last tick) after
 * movement, so the player still moves in that tick. Null when it does not happen this round.
 */
export function outTick(timing: RoundTiming, tick: number, health: number): number | null {
  if (timing.healthLoss === null) return null;
  const secondsDone = Math.max(0, Math.floor((tick - timing.countdown) / timing.second));
  const losses = Math.max(1, Math.ceil(health / timing.healthLoss));
  const at = timing.countdown + (secondsDone + losses) * timing.second;
  return at - timing.countdown < timing.play ? at : null;
}

/** What the server last said about the own player, with the round and phase from the latest snapshot. */
export interface ServerWord {
  round: number;
  phase: Phase;
  me: OwnMover;
  lastSeq: number;
  /** Ticks until the own player may move again, 0 when not frozen. */
  frozenTicks: number;
  alive: boolean;
  /** The own health at me.tick, or null when this seat is not shown it (or there is no starvation). */
  health: number | null;
}

interface PendingPress {
  seq: number;
  dir: Direction;
  /** The tick at which the prediction applied it. */
  tick: number;
  /** When it was made, in the caller's clock (ms). */
  at: number;
}

/** A correction this long (world units) is jumped, not blended. */
export const SNAP_DISTANCE = 1.5;
/** Blended corrections fade with this time constant (about gone after 100 ms). */
export const BLEND_MS = 30;
/** Presses the server has not applied this many ticks after they were predicted are given up. */
const STALE_TICKS = 90;
/**
 * At a drop, a press the server's word shows not applied this many ticks after the tick it was
 * predicted for had not got there: presses land within two ticks of it nearly always (FIELD.md).
 */
const OVERDUE_TICKS = 3;
/** An acknowledged press further off than this says nothing about the lead (sent while away). */
const LEAD_SAMPLE_LIMIT = 15;
/** Each acknowledged press moves the lead at least this share of the way. */
const LEAD_WEIGHT = 0.25;

export class OwnPredictor {
  /** The prediction at `tick`, and one tick earlier (for drawing between ticks). */
  readonly current: Mover = { x: 0, y: 0, dir: null, queued: null };
  readonly previous: Mover = { x: 0, y: 0, dir: null, queued: null };
  /** The predicted tick, in the server's tick count for this round. */
  tick = 0;
  /** What is still to be blended out of the drawn position after a correction, world units. */
  readonly correction = { x: 0, y: 0 };
  /**
   * Ticks between the newest tick the server has shown and the tick at which a press made now is
   * applied. It starts from a guess and follows the acknowledged presses.
   */
  lead = 6;

  private base: OwnMover | null = null;
  private leadSamples = 0;
  private round = 0;
  private phase: Phase = 'countdown';
  private alive = true;
  private frozenUntil = 0;
  /** The tick in which the prediction runs out of health, or null. */
  private outAt: number | null = null;
  private readonly pending: PendingPress[] = [];
  private readonly scratch: Mover = { x: 0, y: 0, dir: null, queued: null };
  private readonly presses: Direction[] = [];

  constructor(
    private readonly world: MoveWorld,
    private readonly timing: RoundTiming,
  ) {}

  /**
   * Whether the own player is known, so it is drawn from here: also once out (where the server
   * stopped it) and after the round (where the round ended, which the prediction respects).
   */
  get drawable(): boolean {
    return this.base !== null;
  }

  /** Whether the own player is being predicted (known, alive, and a round is on). */
  get active(): boolean {
    return this.base !== null && this.alive && (this.phase === 'countdown' || this.phase === 'playing');
  }

  /** False once the server has said the own player is out. */
  get isAlive(): boolean {
    return this.alive;
  }

  get unacknowledged(): number {
    return this.pending.length;
  }

  /**
   * Takes the server's word and replays the presses it has not applied yet on top of it. `alpha`
   * is where between the previous and current tick the player is being drawn, so the drawn
   * position stays where it was and the difference is blended out. A word older than the one
   * held (same round, earlier tick) says nothing new and is ignored.
   */
  reconcile(word: ServerWord, others: readonly Body[], alpha = 1): void {
    const sameRound = this.base !== null && word.round === this.round;
    if (sameRound && word.me.tick < this.base!.tick) return;
    const oldX = this.drawnX(alpha);
    const oldY = this.drawnY(alpha);
    this.learnLead(word);
    this.dropApplied(word);
    this.base = { ...word.me };
    this.round = word.round;
    this.phase = word.phase;
    this.alive = word.alive;
    this.frozenUntil = word.frozenTicks > 0 ? word.me.tick + word.frozenTicks : 0;
    this.outAt = word.alive && word.health !== null ? outTick(this.timing, word.me.tick, word.health) : null;
    this.tick = sameRound ? Math.max(this.tick, word.me.tick) : word.me.tick;
    this.replay(others);

    const ex = oldX - (this.previous.x + (this.current.x - this.previous.x) * alpha);
    const ey = oldY - (this.previous.y + (this.current.y - this.previous.y) * alpha);
    // In a new round the player is somewhere new: nothing to blend from.
    const blend = sameRound && Math.hypot(ex, ey) <= SNAP_DISTANCE;
    this.correction.x = blend ? ex : 0;
    this.correction.y = blend ? ey : 0;
  }

  /** A direction key pressed now (`at`, ms): the prediction applies it at the next tick. */
  press(dir: Direction, seq: number, at: number): void {
    this.pending.push({ seq, dir, tick: this.tick + 1, at });
  }

  /**
   * Forgets the presses not yet applied. After a dropped connection none of them is still on its
   * way: the server either applied them (the next word shows it) or never got them.
   */
  forgetPending(): void {
    this.pending.length = 0;
  }

  /**
   * The connection dropped at `now` (ms, the clock of `press`): gives up the unacknowledged
   * presses that cannot have reached the server, so the prediction stops steering by them (the
   * caller then replays the server's last word without them). A press is given up when
   * - the server's last word is about a tick OVERDUE_TICKS or more past the one it was predicted
   *   for: the server had not got it (the link had gone quiet that way first);
   * - it was made less than half a round trip ago: it was still on its way, and a cut loses it;
   * - it was made longer ago than its answer usually takes (a round trip, and half a tick waiting
   *   for the tick that applies it): it was most likely lost before the drop.
   * A press in between most likely got there, its answer lost on the way back: it stays. Ages are
   * in real time: the predicted ticks run up to 10% slow or fast while they are steered, and
   * counting them kept a press 402 ms old with a 351 ms round trip (11 predicted ticks).
   * Returns whether any was given up.
   */
  giveUpLost(now: number, roundTripMs: number, tickMs: number): boolean {
    const heard = this.base?.tick ?? -Infinity;
    const before = this.pending.length;
    let kept = 0;
    for (const p of this.pending) {
      const age = now - p.at;
      const overdue = heard >= p.tick + OVERDUE_TICKS;
      if (!overdue && age >= roundTripMs / 2 && age <= roundTripMs + tickMs / 2) this.pending[kept++] = p;
    }
    this.pending.length = kept;
    return kept < before;
  }

  /**
   * The browser's estimate of the server's clock moved by `ticks` (a less delayed message came,
   * or the best one left the window). The lead is counted from that estimate, while where a press
   * lands is not: it moves the other way, so the prediction keeps its place in time.
   */
  shiftLead(ticks: number): void {
    if (Number.isFinite(ticks)) this.lead = Math.max(1, Math.min(30, this.lead + ticks));
  }

  /** Runs the prediction forward to `target`. */
  advanceTo(target: number, others: readonly Body[]): void {
    while (this.tick < target) this.stepOnce(this.tick + 1, others, this.current);
  }

  /** Fades the correction; call once per drawn frame. */
  decay(elapsedMs: number): void {
    const keep = Math.exp(-Math.max(0, elapsedMs) / BLEND_MS);
    this.correction.x *= keep;
    this.correction.y *= keep;
    if (Math.abs(this.correction.x) < 1e-4) this.correction.x = 0;
    if (Math.abs(this.correction.y) < 1e-4) this.correction.y = 0;
  }

  /** Where to draw the own player, `alpha` of the way from the previous tick to the current one. */
  drawnX(alpha: number): number {
    return this.previous.x + (this.current.x - this.previous.x) * alpha + this.correction.x;
  }

  drawnY(alpha: number): number {
    return this.previous.y + (this.current.y - this.previous.y) * alpha + this.correction.y;
  }

  // ---------------------------------------------------------------- inside

  private learnLead(word: ServerWord): void {
    for (const p of this.pending) {
      if (p.seq > word.lastSeq) continue;
      // The first word that covers a press is about the tick that applied it. The first few such
      // samples count more, so a poor first guess (from pings) is soon put right.
      const late = p.tick - word.me.tick;
      if (Math.abs(late) > LEAD_SAMPLE_LIMIT) continue;
      const weight = Math.max(LEAD_WEIGHT, 1 / (++this.leadSamples + 1));
      this.lead = Math.max(1, Math.min(30, this.lead - weight * late));
    }
  }

  private dropApplied(word: ServerWord): void {
    let kept = 0;
    for (const p of this.pending) {
      if (p.seq > word.lastSeq && p.tick > word.me.tick - STALE_TICKS) this.pending[kept++] = p;
    }
    this.pending.length = kept;
  }

  /** Recomputes current (and previous) from the server's mover, through every tick up to `tick`. */
  private replay(others: readonly Body[]): void {
    const base = this.base!;
    const me = this.scratch;
    me.x = base.x;
    me.y = base.y;
    me.dir = base.dir;
    me.queued = base.queued;
    copyMover(this.previous, me);
    for (let t = base.tick + 1; t <= this.tick; t++) {
      if (t === this.tick) copyMover(this.previous, me);
      this.stepOnce(t, others, me, t === base.tick + 1);
    }
    copyMover(this.current, me);
    if (this.tick === base.tick) copyMover(this.previous, me);
  }

  /** One predicted tick for `me`; `late` also applies presses predicted before the server's tick. */
  private stepOnce(t: number, others: readonly Body[], me: Mover, late = false): void {
    if (me === this.current) copyMover(this.previous, me);
    this.tick = Math.max(this.tick, t);
    if (!this.active) return;
    const end = this.timing.countdown + this.timing.play;
    if (t > end || (this.outAt !== null && t > this.outAt)) return;
    const presses = this.presses;
    presses.length = 0;
    for (const p of this.pending) if (p.tick === t || (late && p.tick < t)) presses.push(p.dir);
    const held = t <= this.timing.countdown || t < this.frozenUntil;
    predictTick(this.world, me, others, presses, held);
  }
}

function copyMover(to: Mover, from: Mover): void {
  to.x = from.x;
  to.y = from.y;
  to.dir = from.dir;
  to.queued = from.queued;
}
