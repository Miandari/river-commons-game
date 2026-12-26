// The game room (SPEC 9 and 10): made by the server when a group is ready, it runs one game on a
// fixed 30 Hz loop and sends every browser exactly what its seat may see, as plain JSON messages.
// A seat belongs to its session for the whole game: a dropped connection may reconnect until the
// end, a fresh tab with the same link gets the seat back, and a newer tab takes it over.
import { CloseCode, Deferred, ErrorCode, Room, ServerError, type Client, type RoomException, type RoomMethodName } from '@colyseus/core';
import { GAME_CLIENT_MESSAGES, JoinOptionsSchema, SpectatorJoinOptionsSchema, type GameClientMessage, type GameSnapshot } from '@river/shared';
import type { InterruptReason } from '../../db/index.js';
import type { ServerDeps } from '../../deps.js';
import { UNREADABLE } from '../../http/errors.js';
import { metrics } from '../../metrics.js';
import { fail } from '../../sessions/errors.js';
import { checked, logRoomError } from '../errors.js';
import type { GameLauncher } from './launcher.js';
import { FixedLoop } from './loop.js';
import { Match, type PersonSeat, type TickOutput } from './match.js';
import type { GameRegistry, RunningGame, SeatActivity } from './registry.js';
import type { PendingEndings } from './endings.js';
import { SPECTATORS_LOCKED, type SpectatorGate } from './spectators.js';

export interface GameContext {
  deps: ServerDeps;
  launcher: GameLauncher;
  games: GameRegistry;
  /** Ends of games still to save after their room closed. */
  endings: PendingEndings;
  /** Counts wrong spectator tokens for every game room together. */
  spectators: SpectatorGate;
}

export interface GameRoomOptions {
  /** Given by registerRooms (the room definition's options); a browser cannot replace it. */
  context: GameContext;
  /** The launcher's one-time key for the plan. */
  launch?: unknown;
}

type PlayerAuth = { kind: 'player'; sessionId: string; seat: number; tab: string };
type GameAuth = PlayerAuth | { kind: 'spectator' };

/** Colyseus closes a connection that sends more messages than this in a second. */
const MESSAGES_PER_SECOND = 100;
/** After the end, the room stays open this long for browsers that are still connected. */
const LINGER_AFTER_END_MS = 15_000;
/** How often the room tries again to save the end of a game whose save failed. */
const END_RETRY_MS = 1000;
/** A researcher's live view that drops may come back for this long (the SDK reconnects by itself). */
const SPECTATOR_RECONNECT_SECONDS = 30;
const GAME_OVER = 'This game is over.';

export class GameRoom extends Room implements RunningGame {
  override autoDispose = false;
  override maxMessagesPerSecond = MESSAGES_PER_SECOND;
  readonly settled: Promise<void>;
  private settle!: () => void;
  private context!: GameContext;
  private match!: Match;
  private loop: FixedLoop | null = null;
  private readonly spectators = new Set<string>();
  /** Dropped connections allowed to reconnect, by seat. */
  private readonly reconnections = new Map<number, { connection: string; pending: Deferred<Client> }>();
  private readonly watchers = new Set<(snapshot: GameSnapshot) => void>();
  private over = false;
  private deliveryFailed = false;
  private linger: NodeJS.Timeout | undefined;
  private endRetry: NodeJS.Timeout | undefined;
  /** Seats already sent `end`. */
  private readonly endSent = new Set<number>();

  constructor() {
    super();
    this.settled = new Promise((resolve) => (this.settle = resolve));
  }

  get gameId(): string {
    return this.match.gameId;
  }

  override async onCreate(options: GameRoomOptions): Promise<void> {
    this.context = options.context;
    const plan = this.context.launcher.claim(options.launch);
    if (!plan) throw new ServerError(ErrorCode.MATCHMAKE_UNHANDLED, 'Game rooms are made by the server when a group is ready.');
    await this.setPrivate(true);
    const { deps } = this.context;
    this.match = Match.start(deps, plan, this.roomId);
    this.context.games.add(this);
    deps.live.setGame({ ...this.match.live(deps.now()), spectate: (onSnapshot) => this.watch(onSnapshot) });
    for (const type of GAME_CLIENT_MESSAGES) this.onMessage(type, (client, payload: unknown) => this.receive(client, type, payload));
    this.onMessage('*', (client) => this.match.unknown(this.personOf(client)));
    this.loop = new FixedLoop(this.match.state.settings.tickRate, () => this.tick());
    this.loop.start();
  }

  override onAuth(_client: Client, options: unknown): GameAuth {
    return checked(() => this.authenticate(options));
  }

  override onJoin(client: Client): void {
    const auth = client.auth as GameAuth;
    const now = this.context.deps.now();
    if (auth.kind === 'spectator') {
      this.spectators.add(client.sessionId);
      client.send('state', this.match.snapshot(now));
      return;
    }
    const seat = this.match.seatAt(auth.seat)!;
    this.cancelReconnection(seat.seat);
    this.hold(client, seat, auth.tab);
  }

  override onDrop(client: Client, code?: number): void {
    const auth = client.auth as GameAuth;
    if (auth.kind === 'spectator') {
      // Stays in `spectators` meanwhile: a dropped client is not in this.clients, so it is sent nothing.
      if (!this.over) this.allowReconnection(client, SPECTATOR_RECONNECT_SECONDS).catch(() => {});
      return;
    }
    const seat = this.match.seatAt(auth.seat)!;
    if (!this.match.release(seat, client.sessionId, 'disconnect', code)) return;
    // Also after the end, while the room is still open: a connection that drops just before or
    // after the end may come back and get `end`. The room closes after LINGER_AFTER_END_MS anyway.
    const pending = this.allowReconnection(client, 'manual');
    pending.catch(() => {});
    // allowReconnection gives a plain rejected promise for a client that never finished joining.
    if (pending instanceof Deferred) this.reconnections.set(seat.seat, { connection: client.sessionId, pending });
    this.updateLive();
  }

  override onReconnect(client: Client): void {
    const auth = client.auth as GameAuth;
    if (auth.kind === 'spectator') {
      checked(() => {
        if (this.over) throw fail('not_found', { message: GAME_OVER });
      });
      this.spectators.add(client.sessionId);
      client.send('state', this.match.snapshot(this.context.deps.now()));
      return;
    }
    if (this.reconnections.get(auth.seat)?.connection === client.sessionId) this.reconnections.delete(auth.seat);
    checked(() => {
      if (!this.context.deps.sessions.isCurrentTab(auth.sessionId, auth.tab)) throw fail('taken_over');
    });
    this.hold(client, this.match.seatAt(auth.seat)!, auth.tab);
  }

  override onLeave(client: Client, code?: number): void {
    const auth = client.auth as GameAuth | undefined;
    if (!auth) return;
    if (auth.kind === 'spectator') {
      this.spectators.delete(client.sessionId);
      return;
    }
    if (this.reconnections.get(auth.seat)?.connection === client.sessionId) this.reconnections.delete(auth.seat);
    const seat = this.match.seatAt(auth.seat)!;
    this.match.release(seat, client.sessionId, 'leave', code);
    if (this.over) this.closeWhenEmpty();
    else this.updateLive();
  }

  override onDispose(): void {
    clearTimeout(this.linger);
    this.loop?.stop();
    if (!this.match) return;
    if (!this.over) this.interrupt('room_closed', 'its room closed');
    if (this.endRetry) {
      // The end is still not saved: the game service keeps trying after the room is gone.
      clearInterval(this.endRetry);
      this.endRetry = undefined;
      this.context.endings.keep(this.gameId, () => this.match.tryEnd(), () => this.afterGame());
    }
    this.context.games.remove(this);
  }

  override onUncaughtException(error: RoomException, method: RoomMethodName): void {
    logRoomError(this.context.deps.log, `Game room ${this.roomId}`, error, method);
  }

  // ---------------------------------------------------------------- RunningGame

  seats(sessionId: string): boolean {
    return !this.over && this.match.seatOf(sessionId) !== undefined;
  }

  takeOver(sessionId: string, previousTab: string): void {
    const seat = this.match.seatOf(sessionId);
    if (!seat || seat.tab !== previousTab) return;
    if (seat.connection === null) {
      this.cancelReconnection(seat.seat);
      return;
    }
    const old = this.match.takeOver(seat, { previousTab });
    if (old !== null) this.closeTakenOver(old);
    this.updateLive();
  }

  /** Stops the game before its end: what was played is saved and everyone is told. */
  interrupt(reason: InterruptReason, why: string): void {
    if (this.over) return;
    this.over = true;
    this.loop?.stop();
    const { deps } = this.context;
    try {
      this.match.interrupt(deps.now(), reason);
    } catch (error) {
      deps.log.error(`Saving interrupted game ${this.gameId} failed`, error);
    }
    for (const client of this.clients) client.send('notice', { kind: 'interrupted' });
    deps.log.warn(`Game ${this.gameId} was interrupted: ${why}`);
    this.afterGame();
    this.close();
  }

  activity(): SeatActivity[] {
    return this.match.activity();
  }

  // ---------------------------------------------------------------- the loop

  private tick(): void {
    const { deps } = this.context;
    const now = deps.now();
    let out: TickOutput;
    try {
      out = this.match.tick(now, this.spectators.size > 0);
    } catch (error) {
      deps.log.error(`Game ${this.gameId} failed at tick ${this.match.state.tick}`, error);
      this.interrupt('tick_error', 'the server could not go on with it');
      return;
    }
    metrics?.tickStepped();
    this.deliver(out);
    if (out.ended) this.finish(now);
    else if (this.match.state.tick % this.match.state.timing.second === 0) this.updateLive();
    metrics?.tickEnd(this.roomId);
  }

  private deliver(out: TickOutput): void {
    try {
      this.batchMessages(() => {
        this.broadcast('state', out.snapshot);
        for (const { seat, self, fx } of out.seats) {
          const client = this.clientOf(seat);
          if (!client) continue;
          client.send('self', self);
          if (fx.length) client.send('fx', { events: fx });
        }
        if (out.spectatorFx.length) for (const id of this.spectators) this.clients.get(id)?.send('fx', { events: out.spectatorFx });
        for (const seat of out.out) this.clientOf(seat)?.send('out', { next: seat.next! });
      });
      for (const watch of this.watchers) watch(out.snapshot);
    } catch (error) {
      if (!this.deliveryFailed) this.context.deps.log.error(`Sending game ${this.gameId} to its browsers failed; the game goes on`, error);
      this.deliveryFailed = true;
    }
  }

  private finish(now: number): void {
    this.over = true;
    this.loop?.stop();
    const { deps } = this.context;
    let done = false;
    try {
      done = this.match.finish(now);
    } catch (error) {
      deps.log.error(`Saving the end of game ${this.gameId} failed`, error);
    }
    this.sendEnds();
    deps.log.info(`Game ${this.gameId} ended (${this.match.state.endReason ?? 'time'})`);
    if (done) this.afterGame();
    else this.retryEnd();
    this.linger = setTimeout(() => this.close(), LINGER_AFTER_END_MS);
    this.closeWhenEmpty();
  }

  /** Tells each connected person their next step, once it is saved (never a step their session is not at). */
  private sendEnds(): void {
    const reason = this.match.state.endReason ?? 'time';
    for (const person of this.match.people) {
      if (!person.next || this.endSent.has(person.seat)) continue;
      const client = this.clientOf(person);
      if (!client) continue;
      client.send('end', { reason, next: person.next });
      this.endSent.add(person.seat);
    }
  }

  /** The end could not be saved: try again every second while the room is open, then in the background. */
  private retryEnd(): void {
    this.endRetry = setInterval(() => {
      let done = false;
      try {
        done = this.match.tryEnd();
      } catch (error) {
        this.context.deps.log.error(`Saving the end of game ${this.gameId} failed`, error);
      }
      this.sendEnds();
      if (!done) return;
      clearInterval(this.endRetry);
      this.endRetry = undefined;
      this.afterGame();
    }, END_RETRY_MS);
  }

  private afterGame(): void {
    const { deps, games } = this.context;
    // The bundle is written from the database, so only once every row is there.
    void this.match.rowsWritten.then(() =>
      deps.archive.gameEnded(this.gameId).catch((error: unknown) => deps.log.error(`Archiving game ${this.gameId} failed`, error)),
    );
    deps.live.removeGame(this.gameId);
    games.remove(this);
    this.watchers.clear();
    this.settle();
  }

  // ---------------------------------------------------------------- connections

  /** Who may join: a person with the session seated in this game, or a researcher with the admin token. */
  private authenticate(options: unknown): GameAuth {
    const { deps } = this.context;
    const spectator = SpectatorJoinOptionsSchema.safeParse(options);
    if (spectator.success) {
      const check = this.context.spectators.check(spectator.data.adminToken);
      if (check === 'locked') throw fail('too_many_requests', { message: SPECTATORS_LOCKED });
      if (check === 'wrong') throw fail('not_admin');
      if (this.over) throw fail('not_found', { message: GAME_OVER });
      return { kind: 'spectator' };
    }
    const join = JoinOptionsSchema.safeParse(options);
    if (!join.success) throw fail('invalid', { message: UNREADABLE });
    const entry = deps.sessions.forGame(join.data.token, join.data.tab);
    if (entry.roomId !== this.roomId || !this.match.seatAt(entry.seat)) throw fail('wrong_step', { step: 'game' });
    return { kind: 'player', sessionId: entry.sessionId, seat: entry.seat, tab: join.data.tab };
  }

  /** The client now holds its seat: tell it who it is and what the game looks like. */
  private hold(client: Client, seat: PersonSeat, tab: string): void {
    const { deps } = this.context;
    if (this.over) {
      if (seat.next) client.send('end', { reason: this.match.state.endReason ?? 'time', next: seat.next });
      return;
    }
    const replaced = this.match.connect(seat, client.sessionId, tab);
    if (replaced !== null) this.closeTakenOver(replaced);
    client.send('welcome', this.match.welcome(seat));
    client.send('state', this.match.snapshot(deps.now()));
    client.send('self', this.match.selfOf(seat));
    this.updateLive();
  }

  private receive(client: Client, type: GameClientMessage, payload: unknown): void {
    const seat = this.personOf(client);
    switch (type) {
      case 'dir':
      case 'punish':
        if (seat) this.match.press(seat, client.sessionId, type, payload);
        return;
      case 'visibility':
        if (seat) this.match.visibility(seat, client.sessionId, payload);
        return;
      case 'ping': {
        const pong = this.match.ping(seat, client.sessionId, payload);
        if (pong) client.send('pong', pong);
      }
    }
  }

  private closeTakenOver(connection: string): void {
    const client = this.clients.get(connection);
    if (!client) return;
    client.send('notice', { kind: 'taken_over' });
    client.leave(CloseCode.CONSENTED);
  }

  /** A dropped connection may not come back: a newer one holds the seat, or its tab was replaced. */
  private cancelReconnection(seat: number): void {
    const held = this.reconnections.get(seat);
    if (!held) return;
    this.reconnections.delete(seat);
    held.pending.reject(new Error('A newer connection holds the seat.'));
  }

  private personOf(client: Client): PersonSeat | null {
    const auth = client.auth as GameAuth | undefined;
    return auth?.kind === 'player' ? (this.match.seatAt(auth.seat) ?? null) : null;
  }

  private clientOf(seat: PersonSeat): Client | undefined {
    return seat.connection === null ? undefined : this.clients.get(seat.connection);
  }

  private watch(onSnapshot: (snapshot: GameSnapshot) => void): () => void {
    if (!this.over) this.watchers.add(onSnapshot);
    return () => this.watchers.delete(onSnapshot);
  }

  private updateLive(): void {
    if (!this.over) this.context.deps.live.updateGame(this.gameId, this.match.live(this.context.deps.now()));
  }

  /** After the end: closes the room once no person is connected and none may still reconnect. */
  private closeWhenEmpty(): void {
    if (this.reconnections.size === 0 && !this.match.people.some((p) => p.connection !== null)) this.close();
  }

  private close(): void {
    clearTimeout(this.linger);
    this.disconnect().catch((error: unknown) => this.context.deps.log.error(`Closing game room ${this.roomId} failed`, error));
  }
}
