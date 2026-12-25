// The live game as one browser sees it: the server's messages in, a frame to draw out. Others are
// drawn about 100 ms in the past from a snapshot buffer; the own player is predicted with the
// engine and corrected from 'self'. No room, no DOM: the connection feeds it (and tests do).
import { movementWorld, type Body, type Direction, type MapDef, type Phase, type PrivateView, type PublicPlayer, type Settings } from '@river/engine';
import type { FxEvent, GameSnapshot } from '@river/shared';
import { copyPlayer, playerSlot, type FieldEffect, type FieldFrame, type FieldSource } from '../field/frame.js';
import { interpolatePlayer, SnapshotBuffer, walkLimit } from '../field/interpolation.js';
import { interpolationDelay, ServerClock } from './clock.js';
import { ItemTimeline } from './item-timeline.js';
import { OwnPredictor, roundTiming } from './prediction.js';

/** The prediction's tick count may drift this far from its target before it jumps there. */
const JUMP_TICKS = 3;
/** ...and is nudged toward it by up to this fraction of real time. */
const NUDGE = 0.1;
/** Pongs the lead is worked out from. */
const PONGS_KEPT = 5;

export interface NetStats {
  jitterMs: number;
  /** How far in the past others are drawn. */
  delayMs: number;
  leadTicks: number;
  unacknowledged: number;
  /** What is left to blend out of the own player's drawn position, world units. */
  correction: number;
  predictedTick: number;
  serverTick: number;
}

export interface NetGameOptions {
  settings: Settings;
  map: MapDef;
  /** The own seat, or null for a spectator (no prediction, no 'self'). */
  seat: number | null;
}

export class NetGame implements FieldSource {
  readonly seat: number | null;
  private readonly settings: Settings;
  private readonly snapshots = new SnapshotBuffer<GameSnapshot>(90);
  private readonly clock = new ServerClock();
  private readonly items = new ItemTimeline();
  private readonly predictor: OwnPredictor | null;
  private readonly tickMs: number;
  private readonly others: Body[] = [];
  private readonly effects: FieldEffect[] = [];
  private self: PrivateView | null = null;
  /**
   * The round and phase of the snapshot that came with `self` (the server sends 'state' then
   * 'self' every tick), so a self is never paired with another round's snapshot.
   */
  private selfRound = 0;
  private selfPhase: Phase = 'countdown';
  /**
   * False from a dropped connection until the first 'self' on the new one: the self held from
   * before the drop does not know about presses made since, and must not be replayed from.
   */
  private selfLive = false;
  private lastFill: number | null = null;
  private lastSteer: number | null = null;
  /** Set once a press has been made: from then on acknowledged presses set the lead, not pings. */
  private hasLeadSamples = false;
  /** serverTime - sentAt of the last pongs, ms. */
  private readonly pongs: number[] = [];
  /** Round trips of the last pongs, ms. */
  private readonly roundTrips: number[] = [];
  /** Fraction of a tick since the prediction's last tick, in ms. */
  private accumulator = 0;
  private listeners = new Set<() => void>();

  constructor(options: NetGameOptions) {
    this.seat = options.seat;
    this.settings = options.settings;
    this.tickMs = 1000 / options.settings.tickRate;
    this.predictor =
      options.seat === null ? null : new OwnPredictor(movementWorld(options.settings, options.map), roundTiming(options.settings));
  }

  // ---------------------------------------------------------------- what the server says

  onState(snapshot: GameSnapshot, arrival: number): void {
    if (!this.snapshots.push(snapshot)) return;
    const offset = this.clock.ready ? this.clock.offset : null;
    this.clock.observe(snapshot.serverTime, arrival);
    // The lead is counted from the clock estimate; a better estimate must not move where presses land.
    if (offset !== null) this.predictor?.shiftLead((offset - this.clock.offset) / this.tickMs);
    this.items.onSnapshot(snapshot.items, snapshot.round, snapshot.serverTime);
    this.refreshOthers(snapshot.players);
    this.reconcile();
    this.emit();
  }

  onSelf(view: PrivateView): void {
    this.self = view;
    this.selfLive = true;
    const latest = this.snapshots.latest();
    if (latest) {
      this.selfRound = latest.round;
      this.selfPhase = latest.phase;
    }
    this.reconcile();
    this.emit();
  }

  onFx(events: readonly FxEvent[]): void {
    for (const e of events) {
      if (e.event === 'eat' || e.event === 'clean') {
        const id = e.extra?.['item'];
        if (typeof id === 'number') this.items.onTaken(id, e.event, this.seat !== null && e.seat === this.seat);
      } else if (e.event === 'punish') {
        const target = e.extra?.['target'];
        if (typeof target === 'number') this.effects.push({ kind: 'punish', target, by: e.seat });
      }
    }
  }

  /**
   * A pong for a ping sent at local time `sentAt`, which the server got at `serverTime`. Until
   * presses tell the prediction its lead, the lead follows the pongs: how far the server's clock
   * at arrival is ahead of this browser's estimate of it at sending is exactly how many ticks
   * ahead a press made now lands, whatever the delays each way.
   */
  onPong(sentAt: number, serverTime: number, arrival: number): void {
    const trips = this.roundTrips;
    trips.push(arrival - sentAt);
    if (trips.length > PONGS_KEPT) trips.shift();
    const predictor = this.predictor;
    if (!predictor || predictor.unacknowledged > 0 || this.hasLeadSamples) return;
    if (!this.clock.ready) {
      predictor.lead = Math.max(1, Math.min(30, (arrival - sentAt) / this.tickMs + 1));
      return;
    }
    // The median of the last few, each against the clock as it is known now (it sharpens as
    // snapshots come in), so one slow ping or an early clock does not set the lead.
    const pongs = this.pongs;
    pongs.push(serverTime - sentAt);
    if (pongs.length > PONGS_KEPT) pongs.shift();
    const sorted = [...pongs].sort((a, b) => a - b);
    const ahead = (sorted[Math.floor(sorted.length / 2)]! - this.clock.offset) / this.tickMs;
    predictor.lead = Math.max(1, Math.min(30, ahead));
  }

  /**
   * The own player pressed a direction key at local time `now` and it was sent with this seq. The
   * prediction first catches up to `now`, so the press lands on the tick it was made in.
   */
  onPress(dir: Direction, seq: number, now: number): void {
    if (!this.predictor) return;
    this.steerPrediction(now);
    this.predictor.press(dir, seq, now);
    this.hasLeadSamples = true;
  }

  /**
   * The connection dropped at local time `now`: presses not yet applied will never be. Those that
   * cannot have reached the server are taken out of the prediction at once (replayed from the
   * server's last word without them), so the own player goes on as the server moves it, not the
   * way of a press the server never got. Then the prediction goes on from what it has until the
   * first 'self' on the new connection.
   */
  onConnectionLost(now: number): void {
    const predictor = this.predictor;
    const trip = median(this.roundTrips);
    if (predictor && this.selfLive && trip !== null && predictor.giveUpLost(now, trip, this.tickMs)) this.reconcile();
    predictor?.forgetPending();
    this.selfLive = false;
  }

  // ---------------------------------------------------------------- what the screens read

  get latest(): GameSnapshot | null {
    return this.snapshots.latest() ?? null;
  }

  get privateView(): PrivateView | null {
    return this.self;
  }

  /** How the network looks from here, for the dev harness and tests. */
  stats(now: number): NetStats {
    const latest = this.snapshots.latest();
    const gap = latest && latest.tickRate > 0 ? 1000 / latest.tickRate : 33;
    const p = this.predictor;
    return {
      jitterMs: this.clock.jitter(),
      delayMs: interpolationDelay(this.clock.jitter(), gap),
      leadTicks: p?.lead ?? 0,
      unacknowledged: p?.unacknowledged ?? 0,
      correction: p ? Math.hypot(p.correction.x, p.correction.y) : 0,
      predictedTick: p?.tick ?? 0,
      serverTick: latest ? latest.tick + (this.clock.serverNow(now) - latest.serverTime) / this.tickMs : 0,
    };
  }

  /** Called whenever a snapshot or private view arrives. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // ---------------------------------------------------------------- FieldSource

  fill(now: number, frame: FieldFrame): void {
    const elapsed = this.lastFill === null ? 0 : Math.min(250, now - this.lastFill);
    this.lastFill = now;
    frame.you = this.seat;
    const latest = this.snapshots.latest();
    if (!latest || !this.clock.ready) {
      frame.playerCount = 0;
      frame.items = this.items.itemsAt(-Infinity, this.effects);
      return;
    }
    const gap = latest.tickRate > 0 ? 1000 / latest.tickRate : 33;
    const renderTime = this.clock.renderTime(now, interpolationDelay(this.clock.jitter(), gap));
    this.drawOthers(renderTime, frame);
    this.drawOwn(now, elapsed, latest, frame);
    frame.items = this.items.itemsAt(renderTime, this.effects);
  }

  takeEffects(out: FieldEffect[]): void {
    for (const e of this.effects) out.push(e);
    this.effects.length = 0;
  }

  // ---------------------------------------------------------------- inside

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  private refreshOthers(players: readonly PublicPlayer[]): void {
    this.others.length = 0;
    for (const p of players) if (p.seat !== this.seat) this.others.push({ x: p.x, y: p.y, onField: p.onField });
  }

  private reconcile(): void {
    const latest = this.snapshots.latest();
    const self = this.self;
    if (!this.predictor || !latest || !self || !this.selfLive) return;
    const frozen = self['frozenTicks'];
    this.predictor.reconcile(
      {
        round: this.selfRound,
        // A phase change shows in the snapshot first; a new round waits for its own self.
        phase: latest.round === this.selfRound ? latest.phase : this.selfPhase,
        me: self.me,
        lastSeq: self.lastSeq,
        frozenTicks: typeof frozen === 'number' ? frozen : 0,
        alive: self.alive,
        health: typeof self.health === 'number' ? self.health : null,
      },
      this.others,
      Math.min(1, this.accumulator / this.tickMs),
    );
  }

  private drawOthers(renderTime: number, frame: FieldFrame): void {
    const bracket = this.snapshots.bracket(renderTime);
    if (!bracket) return;
    const { before, after, alpha } = bracket;
    const maxStep = walkLimit(this.settings.movement.speed, Math.max(1, after.serverTime - before.serverTime));
    const sameRound = before.round === after.round;
    const players = after.players;
    frame.playerCount = players.length;
    for (let i = 0; i < players.length; i++) {
      const b = players[i]!;
      const a = before.players[i];
      const slot = playerSlot(frame, i);
      if (!a || a.seat !== b.seat) copyPlayer(slot, b);
      else if (sameRound) interpolatePlayer(a, b, alpha, maxStep, slot);
      // Across a new round, the old round's last positions until the new one's first snapshot.
      else copyPlayer(slot, alpha < 1 ? a : b);
    }
  }

  /**
   * Puts the predicted own player into the frame, over its interpolated slot. Once out, or once the
   * round is over, it stays where the server stopped it (not where the delayed snapshots still show
   * it walking), and one that is out fades from there.
   */
  private drawOwn(now: number, elapsed: number, latest: GameSnapshot, frame: FieldFrame): void {
    const predictor = this.predictor;
    if (!predictor || !predictor.drawable) return;
    this.steerPrediction(now);
    predictor.decay(elapsed);
    const alpha = Math.min(1, this.accumulator / this.tickMs);
    for (let i = 0; i < frame.playerCount; i++) {
      const slot = frame.players[i]!;
      if (slot.seat !== this.seat) continue;
      const own = latest.players[i];
      if (own && own.seat === this.seat) copyPlayer(slot, own);
      slot.x = predictor.drawnX(alpha);
      slot.y = predictor.drawnY(alpha);
      slot.dir = predictor.current.dir;
      if (!predictor.isAlive) {
        slot.alive = false;
        slot.onField = false;
      }
    }
  }

  /**
   * Keeps the prediction about `lead` ticks ahead of the newest tick the server has shown: it runs
   * at real-time pace, nudged a little faster or slower, and jumps when far off.
   */
  private steerPrediction(now: number): void {
    const predictor = this.predictor;
    const latest = this.snapshots.latest();
    const elapsed = this.lastSteer === null ? 0 : Math.min(250, Math.max(0, now - this.lastSteer));
    this.lastSteer = now;
    if (!predictor || !predictor.active || !latest || !this.clock.ready) return;
    const serverTick = latest.tick + ((this.clock.serverNow(now) - latest.serverTime) / this.tickMs);
    const target = serverTick + predictor.lead;
    const at = predictor.tick + this.accumulator / this.tickMs;
    const drift = target - at;
    if (drift > JUMP_TICKS) {
      predictor.advanceTo(Math.floor(target), this.others);
      this.accumulator = (target - Math.floor(target)) * this.tickMs;
      return;
    }
    if (drift < -JUMP_TICKS) {
      // Far ahead of the server: wait for it.
      this.accumulator = 0;
      return;
    }
    this.accumulator += elapsed * (1 + Math.max(-NUDGE, Math.min(NUDGE, drift * NUDGE)));
    while (this.accumulator >= this.tickMs) {
      this.accumulator -= this.tickMs;
      predictor.advanceTo(predictor.tick + 1, this.others);
    }
  }
}

function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}
