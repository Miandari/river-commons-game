// The own player's prediction against the engine running as the server, through a network with
// 150 ms +- 50 ms of delay each way: it must never drift from the server and must settle on
// exactly the server's position.
import { expandSettings, type Direction, type GameState, type SeatSpec, type SettingsInput } from '@river/engine';
import { loadMap } from '@river/engine/node';
import { describe, expect, it } from 'vitest';
import { SimServer, type NetworkProfile, type Scheduler } from '../../dev/field-sim-server.js';
import { emptyFrame } from '../../src/field/frame.js';
import { GameConnection, type ConnectionStatus } from '../../src/game/connection.js';
import { NetGame } from '../../src/game/net-game.js';
import { ManualClock, seededRandom } from './helpers.js';

const DIRS: Direction[] = ['up', 'down', 'left', 'right'];
const FRAME_MS = 1000 / 60;
const LAGGY: NetworkProfile = { delayMs: 150, jitterMs: 50, cutEverySeconds: 0, cutSeconds: [1, 2], longCutShare: 0 };

interface Run {
  clock: ManualClock;
  server: SimServer;
  game: NetGame;
  connection: GameConnection;
  /** The server's own player per tick of round 1. */
  history: Map<number, { x: number; y: number }>;
  statuses: ConnectionStatus[];
  sentSeqs: number[];
  joins: number;
  /** The me.tick of every 'self' as the browser received it. */
  selfTicks: number[];
  /** While true nothing the browser sends gets through (a link gone quiet before it drops). */
  quiet: boolean;
}

interface SetUpOptions {
  mapId?: string;
  settings?: SettingsInput;
  /** How the server's timers run (default: exactly on time). */
  scheduler?: (clock: ManualClock) => Scheduler;
}

function setUp(seats: SeatSpec[], network: NetworkProfile, seed: number, options: SetUpOptions = {}): Run {
  const settings = expandSettings(options.settings ?? { rounds: { durationSeconds: 120, countdownSeconds: 2 }, starvation: { enabled: false } });
  const map = loadMap(options.mapId ?? 'inner-walls');
  const clock = new ManualClock();
  const history = new Map<number, { x: number; y: number }>();
  const record = (state: GameState) => {
    const me = state.players.find((p) => p.seat === 1)!;
    if (state.round === 1) history.set(state.tick, { x: me.x, y: me.y });
  };
  const scheduler = options.scheduler?.(clock) ?? clock;
  const server = new SimServer({ settings, map, seats, seed, seat: 1, network, scheduler, random: seededRandom(seed), onTick: record });
  const game = new NetGame({ settings, map, seat: 1 });
  const statuses: ConnectionStatus[] = [];
  const sentSeqs: number[] = [];
  const join = async () => {
    run.joins++;
    const room = await server.join();
    room.onMessage('self', ((view: { me: { tick: number } }) => run.selfTicks.push(view.me.tick)) as (payload: never) => void);
    const send = room.send.bind(room);
    room.send = (type, payload) => {
      if (type === 'dir') sentSeqs.push((payload as { seq: number }).seq);
      if (!run.quiet) send(type, payload);
    };
    return room;
  };
  const connection = new GameConnection(join, game, { onStatus: (s) => statuses.push(s), onEnd: () => {}, onOut: () => {}, onNotice: () => {} }, clock);
  const run: Run = { clock, server, game, connection, history, statuses, sentSeqs, joins: 0, selfTicks: [], quiet: false };
  server.start();
  connection.start();
  return run;
}

/**
 * Plays `ticks` server ticks of 60 Hz frames, pressing a random key every so often while
 * `pressing`. Returns, for each frame, how far the prediction was from where the server put the
 * own player at the predicted tick (worked out once the server has played that tick).
 */
async function play(run: Run, ticks: number, random: () => number, pressing = true): Promise<{ errors: number[] }> {
  const frame = emptyFrame();
  const samples: { tick: number; x: number; y: number }[] = [];
  const end = run.clock.now() + ticks * (1000 / 30);
  let nextPress = run.clock.now() + 500;
  while (run.clock.now() < end) {
    const t = run.clock.now() + FRAME_MS;
    run.clock.runTo(t);
    await settle();
    run.game.fill(t, frame);
    if (pressing && t >= nextPress) {
      run.connection.press({ kind: 'dir', dir: DIRS[Math.floor(random() * 4)]! });
      nextPress = t + 300 + random() * 1000;
    }
    const p = predictor(run.game);
    samples.push({ tick: p.tick, x: p.current.x, y: p.current.y });
  }
  // Let the server reach the last predicted ticks.
  run.clock.runTo(run.clock.now() + 1000);
  await settle();
  const errors: number[] = [];
  for (const s of samples) {
    const truth = run.history.get(s.tick);
    if (truth) errors.push(Math.hypot(s.x - truth.x, s.y - truth.y));
  }
  return { errors };
}

interface Drawn {
  x: number;
  y: number;
  tick: number;
  live: boolean;
}

/** Plays frames for `ms`, pressing `presses[i]` at the i-th frame if given, and records the own player as drawn. */
async function watch(run: Run, ms: number, presses: Map<number, Direction> = new Map()): Promise<Drawn[]> {
  const frame = emptyFrame();
  const drawn: Drawn[] = [];
  const end = run.clock.now() + ms;
  for (let i = 0; run.clock.now() < end; i++) {
    const t = run.clock.now() + FRAME_MS;
    run.clock.runTo(t);
    await settle();
    run.game.fill(t, frame);
    const press = presses.get(i);
    if (press) run.connection.press({ kind: 'dir', dir: press });
    const own = frame.players.slice(0, frame.playerCount).find((p) => p.seat === 1);
    if (own) drawn.push({ x: own.x, y: own.y, tick: predictor(run.game).tick, live: run.connection.current === 'live' });
  }
  return drawn;
}

/** A key that turns the own player away from its way, toward the middle of the field. */
function turnKey(run: Run): Direction {
  const { x, y, dir } = predictor(run.game).current;
  if (dir === 'left' || dir === 'right') return y < 0 ? 'up' : 'down';
  return x < 0 ? 'right' : 'left';
}

/** The server's own player at a tick of round 1 (after the run has let the server get there). */
function truth(run: Run, tick: number): { x: number; y: number } {
  const t = run.history.get(tick);
  if (!t) throw new Error(`The server has not played tick ${tick}.`);
  return t;
}

/** Lets promise callbacks (joins) run between frames, as the browser would. */
async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

/** The NetGame's predictor, for looking at what it predicted. */
function predictor(game: NetGame) {
  return (game as unknown as { predictor: { current: { x: number; y: number; dir: Direction | null }; tick: number } }).predictor;
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
}

describe('own-player prediction through a laggy network', () => {
  it('does not drift over 1,500 ticks and settles on the server position', async () => {
    const random = seededRandom(11);
    const run = setUp([{ seat: 1 }], LAGGY, 3);
    const { errors } = await play(run, 1500, random);
    // Once every press is acknowledged, the prediction agrees with the server, tick for tick.
    await play(run, 90, random, false);
    const quiet = (await play(run, 60, random, false)).errors;
    expect(quiet.length).toBeGreaterThan(100);
    expect(Math.max(...quiet)).toBeLessThan(1e-9);
    expect(run.game.stats(run.clock.now()).unacknowledged).toBe(0);
    // While playing: mostly exact; off only around presses the network delayed more than expected.
    expect(errors.length).toBeGreaterThan(2500);
    expect(percentile(errors, 0.8)).toBeLessThan(1e-6);
    expect(percentile(errors, 0.9)).toBeLessThan(0.5);
    expect(percentile(errors, 0.98)).toBeLessThan(1);
    expect(Math.max(...errors)).toBeLessThan(1.5);
    // The lead the prediction learned is about the round trip (300 ms is 9 ticks) plus one.
    const lead = run.game.stats(run.clock.now()).leadTicks;
    expect(lead).toBeGreaterThan(6);
    expect(lead).toBeLessThan(13);
  });

  it('stays close when others walk around and block the way', async () => {
    const random = seededRandom(5);
    const bots: SeatSpec[] = [
      { seat: 2, bot: { policy: 'greedy' } },
      { seat: 3, bot: { policy: 'cleaner' } },
      { seat: 4, bot: { policy: 'random' } },
    ];
    const run = setUp([{ seat: 1 }, ...bots], LAGGY, 8, { mapId: 'open-field' });
    const { errors } = await play(run, 1500, random);
    expect(percentile(errors, 0.9)).toBeLessThan(0.5);
    expect(run.game.stats(run.clock.now()).correction).toBeLessThan(1.6);
  });

  it('never draws the own player at a stale spot when the connection comes back', async () => {
    const random = seededRandom(31);
    const run = setUp([{ seat: 1 }], LAGGY, 6, { mapId: 'open-field' });
    await play(run, 90, random);
    const step = run.server.state.settings.movement.speed / run.server.state.settings.tickRate;
    for (const cutMs of [2000, 3600, 1200]) {
      // A turn, and the connection cut after the server got it (100 to 200 ms) but before its
      // answer comes back (at least a tick and 100 ms later).
      const before = await watch(run, 210, new Map([[0, turnKey(run)]]));
      run.server.cut(cutMs, false);
      const drawn = [...before, ...(await watch(run, cutMs + 1500))];
      run.clock.runTo(run.clock.now() + 1000);
      await settle();
      expect(drawn.at(-1)!.live).toBe(true);
      for (let i = 1; i < drawn.length; i++) {
        const d = drawn[i]!;
        const jump = Math.hypot(d.x - drawn[i - 1]!.x, d.y - drawn[i - 1]!.y);
        // A correction may jump, but only onto the server's word: never anywhere else.
        if (jump > 2 * step) {
          const at = truth(run, d.tick);
          expect(Math.hypot(d.x - at.x, d.y - at.y)).toBeLessThan(step + 1e-6);
        }
      }
      // A second after the connection is back, the prediction is on the server's word.
      for (const d of drawn.slice(-60)) {
        const at = truth(run, d.tick);
        expect(Math.hypot(d.x - at.x, d.y - at.y)).toBeLessThan(step + 1e-6);
      }
    }
  });

  it('stops steering by a press the server never got once the connection drops', async () => {
    const random = seededRandom(41);
    const run = setUp([{ seat: 1 }], LAGGY, 7, { mapId: 'open-field' });
    await play(run, 120, random);
    await watch(run, 1500);
    const step = run.server.state.settings.movement.speed / run.server.state.settings.tickRate;
    for (let attempt = 0; attempt < 3; attempt++) {
      // The link goes quiet: a turn is pressed but never reaches the server; 400 ms later it drops.
      run.quiet = true;
      const before = await watch(run, 400, new Map([[0, turnKey(run)]]));
      run.quiet = false;
      run.server.cut(2500, false);
      const after = await watch(run, 4000);
      run.clock.runTo(run.clock.now() + 1000);
      await settle();
      expect(before.length).toBeGreaterThan(10);
      // From the drop on, the own player is where the server has it (the turn never happened
      // there), also through the outage, and when the connection is back there is no jump.
      for (const d of after.slice(1)) {
        const at = truth(run, d.tick);
        expect(Math.hypot(d.x - at.x, d.y - at.y)).toBeLessThan(step + 1e-6);
      }
      expect(after.at(-1)!.live).toBe(true);
      await watch(run, 1500);
    }
  });

  it('keeps messages in order when timers are coarse', async () => {
    const random = seededRandom(13);
    // Timers that fire only on 4 ms steps, a little early or late, as coarse browser timers do.
    const coarse = (clock: ManualClock): Scheduler => ({
      now: clock.now,
      after: (ms, fn) => clock.after(Math.max(ms > 0 ? 1 : 0, Math.round(ms / 4) * 4), fn),
    });
    const run = setUp([{ seat: 1 }], LAGGY, 5, { scheduler: coarse });
    const { errors } = await play(run, 900, random);
    expect(run.selfTicks.length).toBeGreaterThan(800);
    for (let i = 1; i < run.selfTicks.length; i++) expect(run.selfTicks[i]!).toBeGreaterThan(run.selfTicks[i - 1]!);
    expect(percentile(errors, 0.9)).toBeLessThan(0.5);
  });

  it('stops the own player where the server does when it runs out of health', async () => {
    const run = setUp([{ seat: 1 }], LAGGY, 9, {
      mapId: 'open-field',
      settings: { rounds: { durationSeconds: 60, countdownSeconds: 1 }, starvation: { startHealth: 2, maxHealth: 30 } },
    });
    const state = run.server.state;
    const step = state.settings.movement.speed / state.settings.tickRate;
    // Walk toward the farther side, so the player is still walking when health runs out.
    const start = { ...state.players[0]! };
    const drawn = await watch(run, 4500, new Map([[30, start.x < 0 ? 'right' : 'left']]));
    run.clock.runTo(run.clock.now() + 1000);
    await settle();
    const outAt = state.timing.countdown + 2 * state.timing.second;
    const last = truth(run, outAt);
    expect(state.players[0]!.alive).toBe(false);
    expect(Math.abs(last.x - start.x)).toBeGreaterThan(10);
    // Once the press is known to the server, every frame is where the server put the player then,
    // up to the out tick and after it (the game ends there, everyone being out): no walking on, no
    // jumping back.
    const settled = drawn.filter((d) => d.tick > state.timing.countdown + 30);
    expect(settled.length).toBeGreaterThan(100);
    for (const d of settled) {
      const at = truth(run, Math.min(d.tick, outAt));
      expect(Math.hypot(d.x - at.x, d.y - at.y)).toBeLessThan(step + 1e-6);
    }
    expect(drawn.at(-1)!.x).toBeCloseTo(last.x, 6);
  });

  it('lands the first press where the server applies it, from the pongs alone', async () => {
    const offs: number[] = [];
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const run = setUp([{ seat: 1 }], LAGGY, seed, { mapId: 'open-field' });
      // The countdown (2 s) passes with the pings of joining and of 2 s; then the first key.
      await watch(run, 2300);
      const drawn = await watch(run, 1200, new Map([[0, turnKey(run)]]));
      run.clock.runTo(run.clock.now() + 1000);
      await settle();
      const errors = drawn.map((d) => {
        const at = truth(run, d.tick);
        return Math.hypot(d.x - at.x, d.y - at.y);
      });
      offs.push(Math.max(...errors));
    }
    // What is left is the press's own delay, give or take 50 ms (1.5 ticks). With the lead from the
    // round trip (rtt / tick + 1), the median here was about twice as large.
    expect(percentile(offs, 0.5)).toBeLessThan(0.75);
    expect(Math.max(...offs)).toBeLessThan(1.5);
  });

  it('keeps its seq rising across dropped connections and joins again after a long cut', async () => {
    const random = seededRandom(21);
    const cutting: NetworkProfile = { delayMs: 150, jitterMs: 50, cutEverySeconds: 8, cutSeconds: [1, 3], longCutShare: 0.5 };
    const run = setUp([{ seat: 1 }, { seat: 2, bot: { policy: 'greedy' } }], cutting, 4);
    await play(run, 900, random);
    run.server.cut(9000, true);
    await play(run, 900, random);
    expect(run.statuses).toContain('reconnecting');
    // At least one cut outlasted the SDK's reconnection, so the browser joined again.
    expect(run.joins).toBeGreaterThan(1);
    expect(run.statuses.filter((s) => s === 'live').length).toBeGreaterThan(2);
    for (let i = 1; i < run.sentSeqs.length; i++) expect(run.sentSeqs[i]!).toBeGreaterThan(run.sentSeqs[i - 1]!);
    // After all that, once the network is quiet, the prediction is back on the server's word exactly.
    cutting.cutEverySeconds = 0;
    await play(run, 600, random, false);
    const quiet = (await play(run, 60, random, false)).errors;
    expect(quiet.length).toBeGreaterThan(100);
    expect(Math.max(...quiet)).toBeLessThan(1e-9);
    expect(run.connection.current).toBe('live');
  });
});
