// One running game: the engine's state, the people's seats and their connections, the inputs for
// the next tick, and what the end of the game does to the sessions and the database. The game
// room (room.ts) is the Colyseus side: it passes connections and messages in and sends out what
// each tick gives.
import { randomInt } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { CloseCode } from '@colyseus/core';
import {
  botInputs,
  createGame,
  eventsVisibleTo,
  privateView,
  publicView,
  settingsHash,
  step,
  summarize,
  type ControlKind,
  type GameState,
  type GameSummary,
  type Input,
  type PrivateView,
} from '@river/engine';
import { fxEvents, MAX_PRESSES_PER_SECOND, parseGameMessage, type FxEvent, type GameSnapshot, type GameWelcome, type StepName } from '@river/shared';
import type { InterruptReason, NewPlayer } from '../../db/index.js';
import type { GameWriter } from '../../db/writer.js';
import type { ServerDeps } from '../../deps.js';
import type { LiveGame, LiveSeat } from '../../live.js';
import type { SeatActivity } from './registry.js';
import { DROPPED_AFTER_AWAY_SECONDS } from '../../sessions/service.js';
import { TokenBucket } from '../limits.js';
import { lettersBySeat, seatSpecs, type GamePlan } from '../plan.js';

const PINGS_PER_SECOND = 5;
const VISIBILITY_CHANGES_PER_SECOND = 10;
/** At most one ping per seat this often is written to the connections table. */
const PING_LOG_EVERY_MS = 5000;

export interface PersonSeat {
  readonly seat: number;
  readonly sessionId: string;
  readonly playerId: string;
  readonly letter: string;
  /** The connection (Colyseus session id) holding the seat now; null while away. */
  connection: string | null;
  tab: string | null;
  /** Whether a connection ever held the seat. */
  joined: boolean;
  /** Server clock (ms) since no connection holds the seat; the game's start until the first join. */
  awaySince: number | null;
  hidden: boolean;
  /** The highest press seq taken from this seat; older ones are dropped. */
  lastSeq: number;
  /** Server clock (ms) of the last press taken from this seat; null before the first. */
  lastPressAt: number | null;
  /** The step the session moved to when the game ended for this person; null while playing. */
  next: StepName | null;
  readonly limits: { presses: TokenBucket; pings: TokenBucket; visibility: TokenBucket };
  pingLoggedAt: number;
  /** Messages dropped from this seat, by why. Saved with the connections at the end. */
  readonly dropped: { malformed: number; tooFast: number; stale: number };
}

export interface SeatOutput {
  seat: PersonSeat;
  self: PrivateView;
  fx: FxEvent[];
}

export interface TickOutput {
  snapshot: GameSnapshot;
  /** For each person with a connection. */
  seats: SeatOutput[];
  /** Effects as a researcher sees them (empty unless asked for). */
  spectatorFx: FxEvent[];
  /** People who ran out of health and go on now (starvation.whenOut: leave). */
  out: PersonSeat[];
  ended: boolean;
}

export interface Pong {
  t: number;
  serverTime: number;
  tick: number;
}

export class Match {
  readonly people: readonly PersonSeat[];
  readonly settingsHash: string;
  private pending: Input[] = [];
  private readonly writer: GameWriter;
  /** Connections rows written after the end that failed (logged once). */
  private recordFailures = 0;
  /** Set when the game is over: its results and end time, and whether the game row is saved. */
  private ending: { summary: GameSummary; at: number; saved: boolean } | null = null;
  private endFailures = 0;
  /** Sessions whose move on from the game failed once (logged once each). */
  private readonly endingFailed = new Set<string>();

  private constructor(
    private readonly deps: ServerDeps,
    readonly gameId: string,
    readonly roomId: string,
    readonly studyId: string,
    readonly conditionId: string,
    readonly state: GameState,
    readonly startedAt: number,
    people: PersonSeat[],
  ) {
    this.people = people;
    this.settingsHash = settingsHash(state.settings);
    this.writer = deps.writers.open(gameId);
  }

  /**
   * Makes the game for a plan: the game row with its frozen settings, map, seed and code
   * version, the engine's state, and every person's session seated, all in one transaction.
   */
  static start(deps: ServerDeps, plan: GamePlan, roomId: string): Match {
    const { settings, map } = deps.catalog.rules(plan.studyId, plan.conditionId);
    const seed = settings.seed ?? randomInt(1, 2 ** 31 - 1);
    const specs = seatSpecs(plan);
    const letters = lettersBySeat(specs);
    const players: NewPlayer[] = specs.map((spec) => ({
      seat: spec.seat,
      sessionId: plan.people.find((p) => p.seat === spec.seat)?.sessionId ?? null,
      isBot: Boolean(spec.bot),
      policy: spec.bot?.policy ?? null,
      // Every setting of a computer player, a fill-in one's (waiting.fillBot) too, so the game replays.
      bot: spec.bot ?? null,
      letter: letters.get(spec.seat)!,
    }));
    const at = deps.now();
    const { gameId, state } = deps.db.transaction(() => {
      const gameId = deps.db.games.create({ studyId: plan.studyId, conditionId: plan.conditionId, roomId, settings, map, seed, at }, players);
      const state = createGame(settings, map, specs, seed, { gameId });
      for (const person of plan.people) deps.sessions.seat(person.sessionId, { gameId, roomId, seat: person.seat });
      return { gameId, state };
    });
    const now = performance.now();
    const people = plan.people.map((p): PersonSeat => {
      const player = state.players.find((q) => q.seat === p.seat)!;
      return {
        seat: p.seat,
        sessionId: p.sessionId,
        playerId: player.id,
        letter: player.letter,
        connection: null,
        tab: null,
        joined: false,
        awaySince: at,
        hidden: false,
        lastSeq: 0,
        lastPressAt: null,
        next: null,
        limits: {
          presses: new TokenBucket(MAX_PRESSES_PER_SECOND, now),
          pings: new TokenBucket(PINGS_PER_SECOND, now),
          visibility: new TokenBucket(VISIBILITY_CHANGES_PER_SECOND, now),
        },
        pingLoggedAt: -Infinity,
        dropped: { malformed: 0, tooFast: 0, stale: 0 },
      };
    });
    deps.log.info(`Game ${gameId} started in room ${roomId}: ${people.length} people, ${specs.length - people.length} computer players, seed ${seed}`);
    return new Match(deps, gameId, roomId, plan.studyId, plan.conditionId, state, at, people);
  }

  seatAt(seat: number): PersonSeat | undefined {
    return this.people.find((p) => p.seat === seat);
  }

  seatOf(sessionId: string): PersonSeat | undefined {
    return this.people.find((p) => p.sessionId === sessionId);
  }

  welcome(seat: PersonSeat): GameWelcome {
    return { gameId: this.gameId, seat: seat.seat, letter: seat.letter, tickRate: this.state.settings.tickRate, settingsHash: this.settingsHash };
  }

  snapshot(now: number): GameSnapshot {
    return { ...publicView(this.state), serverTime: now };
  }

  /** What only this person may see now (the `self` message). */
  selfOf(seat: PersonSeat): PrivateView {
    return privateView(this.state, seat.seat);
  }

  // ---------------------------------------------------------------- connections

  /**
   * A connection now holds the seat: the first one is a join, a later one after an absence a
   * reconnect. A connection that still held the seat (another tab, or a reload before the old
   * socket closed) is taken over first, and returned for the room to close.
   */
  connect(seat: PersonSeat, connection: string, tab: string): string | null {
    const replaced = seat.connection !== null && seat.connection !== connection ? this.takeOver(seat, { tab, previousTab: seat.tab }) : null;
    const now = this.deps.now();
    const awaySeconds = seat.awaySince === null ? null : Math.round((now - seat.awaySince) / 100) / 10;
    seat.connection = connection;
    seat.tab = tab;
    this.control(seat, seat.joined ? 'reconnect' : 'join', { tab });
    this.record(seat, seat.joined ? 'reconnect' : 'connect', { tab, awaySeconds });
    seat.joined = true;
    seat.awaySince = null;
    // A new connection says when its tab is hidden; until then it counts as visible.
    if (seat.hidden) {
      seat.hidden = false;
      this.control(seat, 'tab_visible', { reason: 'new_connection' });
    }
    return replaced;
  }

  /**
   * A newer connection or tab of the same person takes the seat from the connection holding it,
   * which the room then closes (code 4000). It is logged as a `disconnect` with reason
   * `taken_over`, never as leaving the game for good, and the same whether the new connection
   * joins before the old one is closed or after. Returns the connection taken over, if any.
   */
  takeOver(seat: PersonSeat, detail: { tab?: string; previousTab: string | null }): string | null {
    const old = seat.connection;
    if (old === null) return null;
    this.record(seat, 'takeover', detail);
    this.release(seat, old, 'disconnect', CloseCode.CONSENTED, 'taken_over');
    return old;
  }

  /**
   * The connection holding the seat is gone: dropped (`disconnect`) or closed on purpose
   * (`leave`), with why when the server closed it (`taken_over`). Returns false for a connection
   * that no longer held the seat.
   */
  release(seat: PersonSeat, connection: string, kind: 'disconnect' | 'leave', code: number | undefined, reason?: 'taken_over'): boolean {
    if (seat.connection !== connection) return false;
    seat.connection = null;
    seat.awaySince = this.deps.now();
    const detail = { code: code ?? null, ...(reason ? { reason } : {}) };
    this.control(seat, kind, detail);
    this.record(seat, kind, detail);
    return true;
  }

  /**
   * A row of the connections table for this seat. While the game runs it goes through the game's
   * writer, in the same transaction as the game's events, so the game loop makes no write of its
   * own for it; after the end it is written at once.
   */
  record(seat: PersonSeat, kind: string, detail: Record<string, unknown> | null = null): void {
    const row = { sessionId: seat.sessionId, gameId: this.gameId, place: 'game', kind, at: this.deps.now(), detail } as const;
    if (!this.writer.isClosed) return this.writer.addConnection(row);
    // After the end the row is written at once. It never throws: a failed write (a full disk, a
    // held lock) must not stop a connection from being let go, nor reach Colyseus uncaught.
    try {
      this.deps.db.connections.add(row);
    } catch (error) {
      if (this.recordFailures === 0) this.deps.log.error(`Could not write a connections row of game ${this.gameId} (${kind}); the room goes on without it`, error);
      this.recordFailures += 1;
    }
  }

  // ---------------------------------------------------------------- messages

  /** A key press. Only the connection holding the seat may press, each seq once, not too fast. */
  press(seat: PersonSeat, connection: string, kind: 'dir' | 'punish', payload: unknown): boolean {
    if (seat.connection !== connection || seat.next !== null) return false;
    const input = this.pressInput(seat, kind, payload);
    if (!input) {
      seat.dropped.malformed += 1;
      return false;
    }
    if (input.seq <= seat.lastSeq) {
      seat.dropped.stale += 1;
      return false;
    }
    if (!seat.limits.presses.take(performance.now())) {
      seat.dropped.tooFast += 1;
      return false;
    }
    seat.lastSeq = input.seq;
    seat.lastPressAt = this.deps.now();
    this.pending.push(input);
    return true;
  }

  /** Each person's seat as the play site's check for games nobody plays sees it. */
  activity(): SeatActivity[] {
    return this.people.map((p) => ({
      sessionId: p.sessionId,
      connected: p.connection !== null,
      lastPressAt: p.lastPressAt,
      out: this.state.players.find((q) => q.seat === p.seat)?.alive === false,
    }));
  }

  /**
   * The game was hidden or shown again. The browser may say why it was hidden (`hidden`: the tab
   * was hidden; `blur`: the window lost focus), which goes into the event's extra and the row.
   */
  visibility(seat: PersonSeat, connection: string, payload: unknown): void {
    if (seat.connection !== connection) return;
    const message = parseGameMessage('visibility', payload);
    if (!message) {
      seat.dropped.malformed += 1;
      return;
    }
    if (!seat.limits.visibility.take(performance.now())) {
      seat.dropped.tooFast += 1;
      return;
    }
    if (message.hidden === seat.hidden) return;
    seat.hidden = message.hidden;
    const kind = message.hidden ? 'tab_hidden' : 'tab_visible';
    const extra = message.hidden && message.reason ? { reason: message.reason } : undefined;
    this.control(seat, kind, extra);
    this.record(seat, kind, extra ?? null);
  }

  /** The answer to a ping, or null to drop it. `seat` is null for a spectator. */
  ping(seat: PersonSeat | null, connection: string, payload: unknown): Pong | null {
    const message = parseGameMessage('ping', payload);
    if (seat) {
      if (seat.connection !== connection) return null;
      if (!message) {
        seat.dropped.malformed += 1;
        return null;
      }
      if (!seat.limits.pings.take(performance.now())) {
        seat.dropped.tooFast += 1;
        return null;
      }
    }
    if (!message) return null;
    const now = this.deps.now();
    if (seat && now - seat.pingLoggedAt >= PING_LOG_EVERY_MS) {
      seat.pingLoggedAt = now;
      this.record(seat, 'ping', { t: message.t, rtt: message.rtt ?? null });
    }
    return { t: message.t, serverTime: now, tick: this.state.tick };
  }

  /** A message of a type the game room does not take. */
  unknown(seat: PersonSeat | null): void {
    if (seat) seat.dropped.malformed += 1;
  }

  // ---------------------------------------------------------------- ticks

  /**
   * One tick: the inputs that arrived since the last tick, then the bots' (asked exactly once,
   * right before the step), the step, its rows to the writer, and what each person may see.
   */
  tick(now: number, forSpectators: boolean): TickOutput {
    const inputs = this.pending;
    this.pending = [];
    const result = step(this.state, [...inputs, ...botInputs(this.state)]);
    this.writer.add(result);
    const ended = this.state.phase === 'ended';
    const seats = this.people
      .filter((p) => p.connection !== null)
      .map((p) => ({ seat: p, self: privateView(this.state, p.seat), fx: fxEvents(eventsVisibleTo(this.state, result.events, p.seat)) }));
    const out: PersonSeat[] = [];
    if (!ended && this.state.settings.starvation.whenOut === 'leave') {
      for (const event of result.events) {
        const person = event.event === 'death' && event.seat !== null ? this.seatAt(event.seat) : undefined;
        // If the session cannot be moved on now (a failed write), the end of the game tries again.
        if (person && person.next === null && this.endFor(person, now)) out.push(person);
      }
    }
    return {
      snapshot: { ...publicView(this.state), serverTime: now },
      seats,
      spectatorFx: forSpectators ? fxEvents(eventsVisibleTo(this.state, result.events, null)) : [],
      out,
      ended,
    };
  }

  // ---------------------------------------------------------------- the end

  /**
   * The game is over: its last rows written, its results saved, and each person moved on (to
   * the questions after the game, or done as dropped if away for more than 15 seconds).
   */
  /**
   * The game is over: its rows, its results and each person's next step are saved. Returns true
   * when all of that is done. A write that fails (a full disk, a held lock) is not given up:
   * the writer keeps its rows, and the room calls tryEnd again until it returns true. Until then
   * a person's `next` stays null, so nobody is sent on to a step their session is not at.
   */
  finish(now: number): boolean {
    this.saveDropped();
    this.writer.close();
    this.ending = { summary: summarize(this.state), at: now, saved: false };
    return this.tryEnd();
  }

  /** Tries the end steps still to do (the game's results, then each person's next step). True once all are done. */
  tryEnd(): boolean {
    const ending = this.ending;
    if (!ending) return false;
    if (!ending.saved) {
      try {
        if (!this.deps.db.games.finish(this.gameId, ending.summary, ending.at)) {
          this.deps.log.warn(`Game ${this.gameId} ended, but its row was no longer running; its results were not saved again`);
        }
        ending.saved = true;
        if (this.endFailures > 0) this.deps.log.info(`The end of game ${this.gameId} is saved after ${this.endFailures} failed tries`);
      } catch (error) {
        if (this.endFailures === 0) this.deps.log.error(`Saving the end of game ${this.gameId} failed; it is tried again every second`, error);
        this.endFailures += 1;
        return false;
      }
    }
    let all = true;
    for (const person of this.people) if (person.next === null && !this.endFor(person, ending.at)) all = false;
    return all;
  }

  /** Resolves once every row of the game is in the database (the writer is closed and has written them all). */
  get rowsWritten(): Promise<void> {
    return this.writer.written;
  }

  /** Whether the end steps are all done. */
  get ended(): boolean {
    return this.ending !== null && this.ending.saved && this.people.every((p) => p.next !== null);
  }

  /** The server stopped the game before its end: what was played is kept, and each person moves on as interrupted. */
  interrupt(now: number, reason: InterruptReason): void {
    this.saveDropped();
    this.writer.close();
    this.deps.db.games.interrupt(this.gameId, now, summarize(this.state), reason);
    for (const person of this.people) {
      if (person.next !== null) continue;
      person.next = 'done';
      try {
        this.deps.sessions.interrupt(person.sessionId);
      } catch (error) {
        this.deps.log.error(`Moving session ${person.sessionId} on from interrupted game ${this.gameId} failed`, error);
      }
    }
  }

  // ---------------------------------------------------------------- the admin pages

  live(now: number): Omit<LiveGame, 'spectate'> {
    const view = publicView(this.state);
    return {
      gameId: this.gameId,
      roomId: this.roomId,
      studyId: this.studyId,
      conditionId: this.conditionId,
      startedAt: this.startedAt,
      phase: view.phase,
      round: view.round,
      rounds: view.rounds,
      tick: view.tick,
      secondsLeft: Math.max(0, this.state.phaseEnd - this.state.tick) / this.state.timing.second,
      seats: this.liveSeats(),
      updatedAt: now,
    };
  }

  private liveSeats(): LiveSeat[] {
    return this.state.players.map((p) => {
      const person = this.seatAt(p.seat);
      return {
        seat: p.seat,
        letter: p.letter,
        playerId: p.id,
        sessionId: person?.sessionId ?? null,
        isBot: p.isBot,
        policy: this.state.bots[p.seat]?.policy ?? null,
        connected: person ? person.connection !== null : true,
      };
    });
  }

  // ---------------------------------------------------------------- inside

  /**
   * Moves the person's session on: dropped when away for more than 15 seconds at `now` (the end
   * of the game, also when this is a later try), else completed. Returns false when the session
   * could not be moved on; `next` then stays null and the caller tries again.
   */
  private endFor(person: PersonSeat, now: number): boolean {
    const awayTooLong = person.awaySince !== null && now - person.awaySince > DROPPED_AFTER_AWAY_SECONDS * 1000;
    const result = awayTooLong ? 'dropped' : 'completed';
    try {
      person.next = this.deps.sessions.gameEnded(person.sessionId, result);
      return true;
    } catch (error) {
      if (!this.endingFailed.has(person.sessionId)) {
        this.deps.log.error(`Ending game ${this.gameId} for session ${person.sessionId} failed; it is tried again`, error);
        this.endingFailed.add(person.sessionId);
      }
      return false;
    }
  }

  private control(seat: PersonSeat, control: ControlKind, extra?: Record<string, unknown>): void {
    this.pending.push({ seat: seat.seat, kind: 'control', control, ...(extra ? { extra } : {}) });
  }

  private pressInput(seat: PersonSeat, kind: 'dir' | 'punish', payload: unknown): Extract<Input, { seq: number }> | null {
    if (kind === 'dir') {
      const message = parseGameMessage('dir', payload);
      return message && { seat: seat.seat, kind: 'dir', dir: message.dir, seq: message.seq };
    }
    const message = parseGameMessage('punish', payload);
    return message && { seat: seat.seat, kind: 'punish', seq: message.seq };
  }

  private saveDropped(): void {
    for (const person of this.people) {
      const { malformed, tooFast, stale } = person.dropped;
      if (malformed + tooFast + stale > 0) this.record(person, 'dropped_messages', { ...person.dropped });
    }
  }
}
