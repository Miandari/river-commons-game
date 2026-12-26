// PlayService on an in-memory play database with a clock the test moves, and a stand-in for the
// game rooms: launching a plan saves the game and seats its sessions as Match.start does, and the
// test ends, interrupts or (dis)connects each game. Lobby connections are recorded links.
import type { GameSummary } from '@river/engine';
import { loadPlay } from '@river/shared/node';
import type { GameTicket, LobbyServerMessage, LobbyServerMessages } from '@river/shared';
import { Catalog } from '../../src/config/catalog.js';
import { syncCatalog } from '../../src/config/sync.js';
import { Db } from '../../src/db/index.js';
import { PLAY_SITE_MIGRATIONS } from '../../src/db/migrations/index.js';
import type { InterruptReason } from '../../src/db/index.js';
import type { ServerDeps } from '../../src/deps.js';
import { LiveRegistry } from '../../src/live.js';
import { memoryLogger, type LogLine } from '../../src/log.js';
import { fixedReadings } from '../../src/play/guards.js';
import { PlayService, type LobbyAuth, type LobbyLink, type PlayRequest, type PlayTiming } from '../../src/play/service.js';
import { PlayTables } from '../../src/play/tables.js';
import type { RunningGame, SeatActivity } from '../../src/rooms/game/registry.js';
import { lettersBySeat, seatSpecs, type GamePlan } from '../../src/rooms/plan.js';
import { SessionService } from '../../src/sessions/service.js';
import { SessionError } from '../../src/sessions/errors.js';
import { Clock } from '../helpers/sessions.js';
import { DESKTOP, newTab } from '../helpers/participants.js';
import { playConfigDir, withLongRule } from './helpers.js';

export class FakeGame implements RunningGame {
  readonly settled: Promise<void>;
  private resolve!: () => void;
  over = false;
  interrupted: InterruptReason | null = null;
  /** Each person's seat as the room would report it: connected, last key press, out of health. */
  private readonly people = new Map<number, { connected: boolean; lastPressAt: number | null; out: boolean }>();

  constructor(
    private readonly h: Pick<PlayHarness, 'db' | 'sessions' | 'live' | 'clock'>,
    readonly roomId: string,
    readonly gameId: string,
    readonly plan: GamePlan,
  ) {
    this.settled = new Promise((resolve) => (this.resolve = resolve));
    for (const p of plan.people) this.people.set(p.seat, { connected: false, lastPressAt: null, out: false });
  }

  activity(): SeatActivity[] {
    return this.plan.people.map((p) => ({ sessionId: p.sessionId, ...this.people.get(p.seat)! }));
  }

  /** The person on `seat` presses a key now (the game took it). */
  press(seat: number): void {
    this.people.get(seat)!.lastPressAt = this.h.clock.now();
  }

  /** The person on `seat` ran out of health (or comes back). */
  out(seat: number, out = true): void {
    this.people.get(seat)!.out = out;
  }

  seats(sessionId: string): boolean {
    return !this.over && this.plan.people.some((p) => p.sessionId === sessionId);
  }

  takeOver(): void {}

  interrupt(reason: InterruptReason): void {
    if (this.over) return;
    this.interrupted = reason;
    this.h.db.games.interrupt(this.gameId, this.h.clock.now(), this.summary(), reason);
    for (const p of this.plan.people) this.h.sessions.interrupt(p.sessionId);
    this.settle();
  }

  /** The game ends on time; each person eats `eaten[seat]` oranges. */
  end(eaten: Record<number, number> = {}): void {
    if (this.over) return;
    this.h.db.games.finish(this.gameId, this.summary(eaten), this.h.clock.now());
    for (const p of this.plan.people) this.h.sessions.gameEnded(p.sessionId, 'completed');
    this.settle();
  }

  /** Whether the person on `seat` has a game connection now (the room's and the live registry's view). */
  connect(seat: number, connected: boolean): void {
    this.people.get(seat)!.connected = connected;
    const live = this.h.live.game(this.gameId);
    if (live) this.h.live.updateGame(this.gameId, { seats: live.seats.map((s) => (s.seat === seat ? { ...s, connected } : s)) });
  }

  private settle(): void {
    this.over = true;
    this.h.live.removeGame(this.gameId);
    this.resolve();
  }

  private summary(eaten: Record<number, number> = {}): GameSummary {
    const seats = seatSpecs(this.plan);
    return {
      gameId: this.gameId,
      seed: 1,
      roundsPlayed: 1,
      ended: true,
      endReason: 'time',
      players: seats.map((s) => ({
        seat: s.seat,
        id: `${this.gameId}-p${s.seat}`,
        isBot: Boolean(s.bot),
        policy: s.bot?.policy ?? null,
        score: eaten[s.seat] ?? 0,
        total: eaten[s.seat] ?? 0,
        eaten: eaten[s.seat] ?? 0,
        cleaned: 1,
        alive: true,
        rounds: [{ score: eaten[s.seat] ?? 0, eaten: eaten[s.seat] ?? 0, cleaned: 1, out: null }],
      })),
    };
  }
}

/** The launcher and the registry of running games, as the game room would be. */
export class FakeRooms {
  readonly games = new Map<string, FakeGame>();
  launches = 0;
  failNext = false;

  constructor(private readonly h: Pick<PlayHarness, 'db' | 'sessions' | 'live' | 'clock' | 'catalog'>) {}

  async launch(plan: GamePlan): Promise<Map<string, GameTicket>> {
    this.launches += 1;
    if (this.failNext) {
      this.failNext = false;
      throw new Error('the room could not be made');
    }
    const { db, sessions, live, clock, catalog } = this.h;
    const roomId = `room-${this.launches}`;
    const { settings, map } = catalog.rules(plan.studyId, plan.conditionId);
    const specs = seatSpecs(plan);
    const letters = lettersBySeat(specs);
    const people = new Map(plan.people.map((p) => [p.seat, p.sessionId]));
    const players = specs.map((s) => ({ seat: s.seat, sessionId: people.get(s.seat) ?? null, isBot: Boolean(s.bot), policy: s.bot?.policy ?? null, bot: s.bot ?? null, letter: letters.get(s.seat)! }));
    const gameId = db.games.create({ studyId: plan.studyId, conditionId: plan.conditionId, roomId, settings, map, seed: 1, at: clock.now() }, players);
    for (const p of plan.people) sessions.seat(p.sessionId, { gameId, roomId, seat: p.seat });
    const game = new FakeGame(this.h, roomId, gameId, plan);
    this.games.set(roomId, game);
    live.setGame({
      gameId,
      roomId,
      studyId: plan.studyId,
      conditionId: plan.conditionId,
      startedAt: clock.now(),
      phase: 'playing',
      round: 1,
      rounds: 1,
      tick: 0,
      secondsLeft: null,
      seats: players.map((p) => ({ seat: p.seat, letter: p.letter, playerId: `${gameId}-p${p.seat}`, sessionId: p.sessionId, isBot: p.isBot, policy: p.policy, connected: p.isBot })),
      spectate: null,
      updatedAt: clock.now(),
    });
    return new Map(plan.people.map((p) => [p.sessionId, { roomId, gameId, seat: p.seat }]));
  }

  byRoomId(roomId: string): FakeGame | undefined {
    const game = this.games.get(roomId);
    return game && !game.over ? game : undefined;
  }

  /** The newest game. */
  last(): FakeGame {
    return [...this.games.values()].at(-1)!;
  }
}

/** A lobby connection that keeps what it was sent. */
export class FakeLink implements LobbyLink {
  readonly sent: Array<{ type: LobbyServerMessage; payload: unknown }> = [];
  closed: { notice?: { kind: 'taken_over' } } | null = null;

  constructor(readonly tab: string) {}

  send<K extends LobbyServerMessage>(type: K, payload: LobbyServerMessages[K]): void {
    this.sent.push({ type, payload });
  }

  close(notice?: { kind: 'taken_over' }): void {
    this.closed = notice ? { notice } : {};
  }

  all<K extends LobbyServerMessage>(type: K): LobbyServerMessages[K][] {
    return this.sent.filter((m) => m.type === type).map((m) => m.payload as LobbyServerMessages[K]);
  }

  last<K extends LobbyServerMessage>(type: K): LobbyServerMessages[K] | undefined {
    return this.all(type).at(-1);
  }
}

export interface PlayHarness {
  db: Db;
  catalog: Catalog;
  sessions: SessionService;
  live: LiveRegistry;
  clock: Clock;
  log: LogLine[];
  rooms: FakeRooms;
  readings: ReturnType<typeof fixedReadings>;
  tables: PlayTables;
  service: PlayService;
}

export interface HarnessOptions {
  play?: Record<string, unknown>;
  timing?: Partial<PlayTiming>;
  pick?: (max: number) => number;
  retiredCodesMax?: number;
}

export function playHarness(options: HarnessOptions = {}): PlayHarness {
  const configDir = playConfigDir(options.play ?? withLongRule());
  const loaded = loadPlay(configDir);
  const catalog = Catalog.forPlay(configDir, loaded);
  const db = Db.open(':memory:', PLAY_SITE_MIGRATIONS);
  const clock = new Clock();
  const log = memoryLogger();
  syncCatalog(db, catalog, clock.now());
  const sessions = new SessionService({ db, catalog, log, now: clock.now });
  const live = new LiveRegistry();
  const partial = { db, catalog, sessions, live, clock };
  const rooms = new FakeRooms(partial);
  const readings = fixedReadings();
  const tables = new PlayTables(db.sqlite);
  const deps = { log, now: clock.now, db, catalog, sessions, live } as unknown as ServerDeps;
  const service = new PlayService({
    deps,
    play: loaded.play,
    conditions: loaded.conditions,
    launcher: rooms,
    games: rooms,
    tables,
    readings,
    ...(options.pick ? { pick: options.pick } : {}),
    ...(options.timing ? { timing: options.timing } : {}),
    ...(options.retiredCodesMax ? { retiredCodesMax: options.retiredCodesMax } : {}),
  });
  return { ...partial, log: log.lines, rooms, readings, tables, service };
}

/** A browser tab for the harness: its tokens, tab, address and lobby connection. */
export class Tab {
  token: string | null = null;
  tab = newTab();
  link: FakeLink | null = null;
  auth: LobbyAuth | null = null;

  constructor(
    readonly h: PlayHarness,
    readonly address = '203.0.113.7',
    readonly device = DESKTOP,
  ) {}

  request(): PlayRequest {
    return { token: this.token, tab: this.tab, address: this.address };
  }

  visit(takeOver?: boolean) {
    const reply = this.h.service.visit(this.request(), { tab: this.tab, device: this.device, ...(takeOver ? { takeOver } : {}) });
    this.token = reply.token;
    return reply;
  }

  /** Runs an action; keeps the token; returns the place, or the error code thrown. */
  async act(run: (request: PlayRequest) => unknown): Promise<any> {
    const request = this.request();
    try {
      const answer = (await run(request)) as { token: string; place: unknown };
      this.token = answer.token;
      return answer.place;
    } catch (error) {
      if (error instanceof SessionError) return { error: error.code, message: error.message, busy: error.body.busy, why: error.body.why };
      throw error;
    }
  }

  solo(preset = 'people_like', rules = 'points') {
    return this.act((r) => this.h.service.solo(r, { preset, rules }));
  }

  create(size = 4, rules = 'points', fill: string | null = null) {
    return this.act((r) => this.h.service.createLobby(r, { size, rules, fill }));
  }

  join(code: string, name?: string) {
    return this.act((r) => this.h.service.join(r, { code, ...(name === undefined ? {} : { name }) }));
  }

  leave() {
    return this.act((r) => this.h.service.leave(r));
  }

  leaveGame() {
    return this.act((r) => this.h.service.leaveGame(r));
  }

  again() {
    return this.act((r) => this.h.service.again(r));
  }

  place() {
    return this.act((r) => this.h.service.place(r));
  }

  /** Opens the lobby connection (as the lobby room's onAuth and onJoin). */
  connect(): FakeLink {
    this.auth = this.h.service.forLobby(this.token, this.tab);
    this.link = new FakeLink(this.tab);
    this.h.service.attach(this.auth, this.link);
    return this.link;
  }

  /** The lobby connection drops (the room's onDrop or onLeave). */
  disconnect(): void {
    if (this.link && this.auth) this.h.service.detach(this.auth, this.link);
    this.link = null;
  }

  send(type: 'name' | 'ready' | 'options' | 'start' | 'remove' | 'allow', payload: unknown): void {
    this.h.service.message(this.auth!, this.link!, type, payload);
  }

  view() {
    return this.link!.last('lobby')!;
  }

  /** Another tab of the same browser. */
  sibling(): Tab {
    const other = new Tab(this.h, this.address, this.device);
    other.token = this.token;
    return other;
  }
}

/** Lets promise callbacks (a game's settle) run. */
export async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
}
