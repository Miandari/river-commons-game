// A pretend game server for the field harness and the tests: it runs the engine at the tick rate
// and talks to the browser through a simulated network with delay, jitter and connection cuts,
// using the same messages and the same RoomLike interface as the real Colyseus room. Nothing here
// ships: it lets prediction, interpolation and reconnection be judged without the real server.
import {
  botInputs,
  createGame,
  eventsVisibleTo,
  privateView,
  publicView,
  step,
  type GameState,
  type Input,
  type MapDef,
  type SeatSpec,
  type Settings,
} from '@river/engine';
import { fxEvents, type GameEnd, type GameSnapshot } from '@river/shared';
import type { RoomLike } from '../src/game/room.js';

export interface NetworkProfile {
  /** One-way delay, ms, give or take `jitterMs` (uniform). Order is kept, as on a TCP connection (DelayQueue). */
  delayMs: number;
  jitterMs: number;
  /** Mean seconds between connection cuts; 0 for none. */
  cutEverySeconds: number;
  /** How long a cut lasts, seconds. */
  cutSeconds: [number, number];
  /** Share of cuts that outlast the SDK's own reconnection, so the browser has to join again. */
  longCutShare: number;
}

export const GOOD_NETWORK: NetworkProfile = { delayMs: 20, jitterMs: 5, cutEverySeconds: 0, cutSeconds: [1, 2], longCutShare: 0 };
export const POOR_NETWORK: NetworkProfile = { delayMs: 150, jitterMs: 50, cutEverySeconds: 35, cutSeconds: [1, 4], longCutShare: 0.3 };

export interface Scheduler {
  now(): number;
  after(ms: number, fn: () => void): void;
}

export const REAL_TIME: Scheduler = {
  now: () => performance.now(),
  after: (ms, fn) => void setTimeout(fn, Math.max(0, ms)),
};

export interface SimOptions {
  settings: Settings;
  map: MapDef;
  seats: SeatSpec[];
  seed: number;
  /** The browser's seat. */
  seat: number;
  network: NetworkProfile;
  scheduler?: Scheduler;
  /** A seeded random source for the network (delays, cuts). */
  random?: () => number;
  /** Told about cuts and rejoins, for the harness's log. */
  onLog?(line: string): void;
  /** After every server tick (tests keep the server's own history). */
  onTick?(state: GameState): void;
}

/** The SDK gives up reconnecting after this long in a long cut (the real one takes about a minute). */
const GIVE_UP_MS = 6000;
/** The SDK buffers this many messages while the connection is down (Reconnection.maxEnqueuedMessages). */
const BUFFERED = 10;
/** The simulated server clock runs this far from the browser's, as a real one would. */
const CLOCK_OFFSET = 1_700_000_000_000;

type Handler = (payload: never) => void;

export class SimServer {
  readonly state: GameState;
  private readonly scheduler: Scheduler;
  private readonly random: () => number;
  private readonly tickMs: number;
  private readonly inbox: Input[] = [];
  private link: SimLink | null = null;
  private running = false;
  /** Counts starts, so a loop or cut plan from before a stop ends instead of running twice. */
  private runs = 0;
  private nextTickAt = 0;
  private cutUntil = 0;
  private ended = false;
  private readonly spectators: SimLink[] = [];
  private joins = 0;

  constructor(private readonly options: SimOptions) {
    this.scheduler = options.scheduler ?? REAL_TIME;
    this.random = options.random ?? Math.random;
    this.state = createGame(options.settings, options.map, options.seats, options.seed, { gameId: 'sim' });
    this.tickMs = 1000 / options.settings.tickRate;
  }

  /** The browser's join: resolves to a room once the network is up. The latest join wins. */
  join = (): Promise<RoomLike> =>
    new Promise((resolve, reject) => {
      const s = this.scheduler;
      const request = ++this.joins;
      const trip = this.delay() * 2;
      s.after(trip, () => {
        if (s.now() < this.cutUntil) {
          reject(new Error('The network is down.'));
          return;
        }
        if (request !== this.joins) {
          reject(new Error('A newer join took this seat.'));
          return;
        }
        this.link?.close();
        const link = new SimLink(this, s, () => this.delay());
        this.link = link;
        this.inbox.push({ seat: this.options.seat, kind: 'control', control: 'join' });
        link.toClient('welcome', { gameId: this.state.gameId, seat: this.options.seat, letter: letterOf(this.state, this.options.seat), tickRate: this.state.settings.tickRate, settingsHash: 'sim' });
        resolve(link.room);
      });
    });

  /** A spectator's view of the room (state and fx for everyone, no self). */
  spectate(): RoomLike {
    const link = new SimLink(this, this.scheduler, () => this.delay(), true);
    this.spectators.push(link);
    return link.room;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    const run = ++this.runs;
    this.nextTickAt = this.scheduler.now();
    this.loop(run);
    this.planCut(run);
  }

  /** Stops the server's clock; connections stay as they are (React may start it again). */
  stop(): void {
    this.running = false;
  }

  // ---------------------------------------------------------------- called by the link

  /** A message from the browser reached the server. */
  receive(type: string, payload: Record<string, unknown>, link: SimLink): void {
    const seat = this.options.seat;
    if (type === 'dir') this.inbox.push({ seat, kind: 'dir', dir: payload['dir'] as 'up', seq: payload['seq'] as number });
    else if (type === 'punish') this.inbox.push({ seat, kind: 'punish', seq: payload['seq'] as number });
    else if (type === 'visibility') this.inbox.push({ seat, kind: 'control', control: payload['hidden'] ? 'tab_hidden' : 'tab_visible' });
    else if (type === 'ping') link.toClient('pong', { t: payload['t'], serverTime: this.serverTime(), tick: this.state.tick });
  }

  // ---------------------------------------------------------------- inside

  private serverTime(): number {
    return this.scheduler.now() + CLOCK_OFFSET;
  }

  private delay(): number {
    const { delayMs, jitterMs } = this.options.network;
    return Math.max(0, delayMs + (this.random() * 2 - 1) * jitterMs);
  }

  private loop(run: number): void {
    if (!this.running || run !== this.runs) return;
    const s = this.scheduler;
    // A fixed step with an accumulator: catches up if a tick runs late, never drifts.
    while (s.now() >= this.nextTickAt) {
      this.tick();
      this.nextTickAt += this.tickMs;
    }
    s.after(this.nextTickAt - s.now(), () => this.loop(run));
  }

  private tick(): void {
    const state = this.state;
    if (state.phase === 'ended') return;
    const inputs = this.inbox.splice(0);
    inputs.push(...botInputs(state));
    const { events } = step(state, inputs);
    this.options.onTick?.(state);
    const seat = this.options.seat;
    const snapshot: GameSnapshot = { ...publicView(state), serverTime: this.serverTime() };
    const link = this.link;
    if (link?.up) {
      link.toClient('state', snapshot);
      link.toClient('self', privateView(state, seat));
      const fx = fxEvents(eventsVisibleTo(state, events, seat));
      if (fx.length) link.toClient('fx', { events: fx });
    }
    for (const spectator of this.spectators) {
      spectator.toClient('state', snapshot);
      const fx = fxEvents(eventsVisibleTo(state, events, null));
      if (fx.length) spectator.toClient('fx', { events: fx });
    }
    if (!this.ended && isOver(state)) {
      this.ended = true;
      const end: GameEnd = { reason: state.endReason ?? 'time', next: 'post' };
      link?.toClient('end', end);
    }
  }

  /** Cuts the connection now and then, as the profile says. */
  private planCut(run: number): void {
    const { cutEverySeconds, cutSeconds, longCutShare } = this.options.network;
    if (!cutEverySeconds || !this.running) return;
    const s = this.scheduler;
    const wait = -Math.log(1 - this.random()) * cutEverySeconds * 1000;
    s.after(wait, () => {
      if (!this.running || this.ended || run !== this.runs) return;
      const long = this.random() < longCutShare;
      const seconds = long ? GIVE_UP_MS / 1000 + 2 + this.random() * 3 : cutSeconds[0] + this.random() * (cutSeconds[1] - cutSeconds[0]);
      this.cut(seconds * 1000, long);
      this.planCut(run);
    });
  }

  /** Cuts the connection now (the harness's scripted cuts); `long` outlasts the SDK's reconnection. */
  cut(ms: number, long: boolean): void {
    const link = this.link;
    if (!link?.up) return;
    const s = this.scheduler;
    this.cutUntil = s.now() + ms;
    this.options.onLog?.(`Connection cut for ${(ms / 1000).toFixed(1)} s${long ? ', longer than the SDK waits' : ''}.`);
    this.inbox.push({ seat: this.options.seat, kind: 'control', control: 'disconnect', extra: { code: 1006 } });
    link.drop();
    if (long) {
      s.after(GIVE_UP_MS, () => {
        if (link === this.link) this.link = null;
        link.giveUp();
        this.options.onLog?.('The SDK gave up; the browser joins again.');
      });
    } else {
      s.after(ms, () => {
        if (link !== this.link || !this.running) return;
        this.inbox.push({ seat: this.options.seat, kind: 'control', control: 'reconnect' });
        link.restore();
        this.options.onLog?.('Reconnected.');
      });
    }
  }
}

/** Read after step(), which may have ended the game (a plain check would be narrowed away). */
function isOver(state: GameState): boolean {
  return state.phase === 'ended';
}

function letterOf(state: GameState, seat: number): string {
  return state.players.find((p) => p.seat === seat)?.letter ?? '?';
}

/** One connection between the browser and the server, with a delay each way. */
class SimLink {
  readonly room: RoomLike;
  up = true;
  private readonly toClientQueue: DelayQueue;
  private readonly toServerQueue: DelayQueue;
  private readonly handlers = new Map<string, Set<Handler>>();
  private readonly leave = new Set<(code: number, reason?: string) => void>();
  private readonly dropped = new Set<(code: number, reason?: string) => void>();
  private readonly reconnected = new Set<() => void>();
  private readonly buffered: [string, unknown][] = [];
  private closed = false;

  constructor(
    private readonly server: SimServer,
    scheduler: Scheduler,
    private readonly delay: () => number,
    readonly spectator = false,
  ) {
    this.toClientQueue = new DelayQueue(scheduler);
    this.toServerQueue = new DelayQueue(scheduler);
    const link = this;
    this.room = {
      roomId: 'sim-room',
      onMessage(type, callback) {
        let set = link.handlers.get(type);
        if (!set) link.handlers.set(type, (set = new Set()));
        set.add(callback);
        return () => set.delete(callback);
      },
      send(type, payload) {
        link.toServer(type, payload);
      },
      leave() {
        link.close();
        for (const cb of link.leave) cb(4000);
        return Promise.resolve(4000);
      },
      onLeave(callback) {
        link.leave.add(callback);
      },
      onDrop(callback) {
        link.dropped.add(callback);
      },
      onReconnect(callback) {
        link.reconnected.add(callback);
      },
      removeAllListeners() {
        link.handlers.clear();
        link.leave.clear();
        link.dropped.clear();
        link.reconnected.clear();
      },
      // The page found the link silent: as the SDK does, the drop at once and a reconnection soon after.
      dropConnection() {
        link.server.cut(300, false);
      },
      reconnection: { minUptime: 5000, maxRetries: 15, maxDelay: 5000 },
    };
  }

  toClient(type: string, payload: unknown): void {
    if (!this.up || this.closed) return;
    this.toClientQueue.push(this.delay(), () => {
      const set = this.handlers.get(type);
      if (set) for (const cb of set) (cb as (p: unknown) => void)(payload);
    });
  }

  toServer(type: string, payload: unknown): void {
    if (this.closed || this.spectator) return;
    if (!this.up) {
      this.buffered.push([type, payload]);
      if (this.buffered.length > BUFFERED) this.buffered.shift();
      return;
    }
    this.toServerQueue.push(this.delay(), () => this.server.receive(type, payload as Record<string, unknown>, this));
  }

  /** The connection drops: everything in flight is lost. */
  drop(): void {
    this.up = false;
    this.toClientQueue.clear();
    this.toServerQueue.clear();
    for (const cb of this.dropped) cb(1006);
  }

  /** The SDK got it back: buffered messages go out. */
  restore(): void {
    if (this.closed) return;
    this.up = true;
    for (const cb of this.reconnected) cb();
    for (const [type, payload] of this.buffered.splice(0)) this.toServer(type, payload);
  }

  /** The SDK stopped trying. */
  giveUp(): void {
    if (this.closed) return;
    this.closed = true;
    for (const cb of this.leave) cb(4003, 'No more retries. Reconnection failed.');
  }

  close(): void {
    this.closed = true;
    this.up = false;
    this.toClientQueue.clear();
    this.toServerQueue.clear();
  }
}

/**
 * One direction of a connection: messages arrive after their delay and in the order they were
 * sent, as on a TCP connection. One timer drains the queue, so timer rounding can never let a
 * later message overtake an earlier one.
 */
export class DelayQueue {
  private readonly queue: { at: number; deliver: () => void }[] = [];
  private lastAt = 0;
  /** When the earliest pending timer fires, or Infinity when none is pending. */
  private wakeAt = Infinity;

  constructor(private readonly scheduler: Scheduler) {}

  /** Delivers `deliver` after `delayMs`, but never before anything pushed earlier. */
  push(delayMs: number, deliver: () => void): void {
    const at = Math.max(this.lastAt, this.scheduler.now() + delayMs);
    this.lastAt = at;
    this.queue.push({ at, deliver });
    if (at < this.wakeAt) this.wake(at);
  }

  /** Everything in flight is lost. */
  clear(): void {
    this.queue.length = 0;
    this.lastAt = 0;
  }

  private wake(at: number): void {
    this.wakeAt = at;
    this.scheduler.after(at - this.scheduler.now(), () => this.drain());
  }

  private drain(): void {
    this.wakeAt = Infinity;
    const now = this.scheduler.now();
    while (this.queue.length && this.queue[0]!.at <= now) this.queue.shift()!.deliver();
    if (this.queue.length) this.wake(this.queue[0]!.at);
  }
}
