import { describe, expect, it } from 'vitest';
import { analyze, playNumbers, steadyWindow, windowNumbers, type Inputs, type PlayInputs, type ServerSecond } from '../analyze.js';
import type { PlayClientResult } from '../play-client.js';
import { Histogram } from '../stats.js';

const MB = 1024 * 1024;

function hist(values: number[]) {
  const h = new Histogram();
  for (const v of values) h.add(v);
  return h.toJSON();
}

function second(i: number, games: number, options: { tickUs?: number; lateTicks?: number; lateTicksBusy?: number; heapMb?: number } = {}): ServerSecond {
  const ticks = games * 30;
  return {
    kind: 'second',
    at: 1_000_000 + i * 1000,
    up: i,
    seconds: 1,
    games,
    ticks,
    catchUp: options.lateTicks ?? 0,
    lateTicks: options.lateTicks ?? 0,
    ...(options.lateTicksBusy === undefined ? {} : { lateTicksBusy: options.lateTicksBusy }),
    burstMax: 1,
    tickUs: hist(Array.from({ length: ticks }, () => options.tickUs ?? 300)),
    stepUs: hist(Array.from({ length: ticks }, () => 100)),
    sendUs: hist(Array.from({ length: ticks }, () => 200)),
    lateUs: hist(Array.from({ length: ticks }, () => 1500)),
    loopDelayMs: { p50: 1, p99: 2, max: 3, mean: 1 },
    elu: 0.3,
    cpuMs: { user: 250, system: 50 },
    mem: { rss: 200 * MB, heapUsed: (options.heapMb ?? 60) * MB, heapTotal: 100 * MB, external: 5 * MB, arrayBuffers: MB },
    gc: { count: 2, ms: 1, max: 0.8 },
    out: { bytes: games * 4 * 25_000, frames: games * 4 * 62, sockets: games * 4, buffered: 0, bufferedMax: 0 },
    flush: { count: 1, ms: 4, max: 4, rows: games * 60 },
    write: { count: games, ms: 4, max: 0.2, rows: games * 60 },
  };
}

function inputs(server: ServerSecond[]): Inputs {
  return {
    run: { rooms: 3, clients: 12, rampSeconds: 3, drivers: 1, bundle: 'metrics', port: 2670, startedAt: 0, endedAt: 1, loadBefore: [], busyCoresBefore: 0, loadAfter: [], machine: 'test', gameSeconds: 305 },
    server,
    gc: [
      { kind: 'gc', at: 0, done: true, mem: { rss: 100 * MB, heapUsed: 30 * MB, heapTotal: 50 * MB, external: 0, arrayBuffers: 0 } },
      { kind: 'gc', at: 1, done: true, mem: { rss: 120 * MB, heapUsed: 34 * MB, heapTotal: 50 * MB, external: 0, arrayBuffers: 0 } },
    ],
    ps: [],
    driverSeconds: [],
    drivers: [],
    db: null,
    problems: [],
    warnings: [],
  };
}

const ramp = (options: Parameters<typeof second>[2] = {}) => [second(0, 1), second(1, 2), ...Array.from({ length: 20 }, (_, i) => second(i + 2, 3, options)), second(22, 2), second(23, 0)];

describe('the load report', () => {
  it('counts a late tick as missed only when the server was busy for it', () => {
    // Late because the system did not run the process: counted and shown, but no tick was missed.
    const waited = analyze(inputs(ramp({ lateTicks: 2, lateTicksBusy: 0 }))).targets.noMissedTicks;
    expect(waited).toMatchObject({ lateTicks: 40, lateTicksBusy: 0, pass: true });
    // A run measured before the busy ticks were told apart counts every late tick.
    expect(analyze(inputs(ramp({ lateTicks: 1 }))).targets.noMissedTicks).toMatchObject({ lateTicksBusy: 20, pass: false });
  });

  it('takes the seconds with every game running, less the first and last', () => {
    const window = steadyWindow(ramp(), 3);
    expect(window).toHaveLength(18);
    expect(window.every((l) => l.games === 3)).toBe(true);
    expect(windowNumbers(window).outbound.bytesPerSocketPerSecond).toBe(25_000);
    expect(windowNumbers(window).cpuPercent.mean).toBe(30);
  });

  it('passes the tick and memory targets on a calm run', () => {
    const report = analyze(inputs(ramp()));
    expect(report.targets.tickP99.pass).toBe(true);
    expect(report.targets.noMissedTicks.pass).toBe(true);
    expect(report.targets.memoryFlat.pass).toBe(true);
    expect(report.targets.memoryFlat.heapAfterGcGrowthMb).toBe(4);
    // No clients in these inputs, so the run as a whole does not pass.
    expect(report.targets.everyoneDone.pass).toBe(false);
  });

  it('fails a tick p99 of 6 ms, late ticks, and a growing heap', () => {
    expect(analyze(inputs(ramp({ tickUs: 6000 }))).targets.tickP99.pass).toBe(false);
    expect(analyze(inputs(ramp({ lateTicks: 1 }))).targets.noMissedTicks.pass).toBe(false);
    expect(analyze(inputs(ramp({ lateTicks: 1, lateTicksBusy: 1 }))).targets.noMissedTicks.pass).toBe(false);
    const growing = [second(0, 1), ...Array.from({ length: 120 }, (_, i) => second(i + 1, 3, { heapMb: 60 + i / 10 })), second(121, 0)];
    const report = analyze(inputs(growing));
    expect(report.targets.memoryFlat.heapSlopeMbPerMin).toBeCloseTo(6, 0);
    expect(report.targets.memoryFlat.pass).toBe(false);
  });
});

describe('the play site in the load report', () => {
  const visitor = (index: number, change: Partial<PlayClientResult> = {}): PlayClientResult => ({
    index,
    role: 'eater',
    gameId: `play-${index}`,
    refused: null,
    endReason: 'time',
    resultEndReason: 'time',
    secondsPlayed: 180,
    states: 5400,
    missingTicks: 0,
    gapMaxMs: 40,
    presses: 200,
    http: { calls: 4, statuses: { '200': 4 } },
    errors: [],
    times: { open: 0, game: 1, firstState: 2, end: 3, result: 4 },
    ...change,
  });
  const play = (results: PlayClientResult[], server: ServerSecond[] = [], problems: string[] = []): PlayInputs => ({
    clients: 3,
    rules: 'points',
    preset: 'people_like',
    shipped: { games: 10, allGames: 15, loopDelayMs: 40 },
    gameSeconds: 185,
    results,
    stateGapUs: hist([33_000, 34_000, 120_000]),
    server,
    db: { games: results.length, byStatus: { 'ended/time': results.length } },
    problems,
    warnings: [],
  });

  it('passes when every visitor played a whole game and got its result, with a clean log', () => {
    const numbers = playNumbers(play([visitor(0), visitor(1), visitor(2)]));
    expect(numbers.target).toEqual({ clients: 3, withResult: 3, problems: 0, pass: true });
    expect(numbers.clientSide.statesOver100Ms).toBe(1);
    expect(numbers.server).toBeNull();
  });

  it('fails a refused visitor, a game that ended early, a missing visitor or a problem in the log', () => {
    expect(playNumbers(play([visitor(0), visitor(1), visitor(2, { refused: 'site', endReason: null, resultEndReason: null })])).target.pass).toBe(false);
    expect(playNumbers(play([visitor(0), visitor(1), visitor(2, { resultEndReason: 'abandoned' })])).target.pass).toBe(false);
    expect(playNumbers(play([visitor(0), visitor(1)])).target.pass).toBe(false);
    expect(playNumbers(play([visitor(0), visitor(1), visitor(2)], [], ['error  something'])).target.pass).toBe(false);
    expect(playNumbers(play([visitor(0), visitor(1), visitor(2, { refused: 'site' })])).games.refused).toEqual({ site: 1 });
  });

  it('counts the seconds whose event-loop delay would have tripped the guard', () => {
    const slow = (i: number, p99: number) => ({ ...second(i, 3), loopDelayMs: { p50: 1, p99, max: p99 + 5, mean: 2 } });
    const numbers = playNumbers(play([visitor(0), visitor(1), visitor(2)], [slow(0, 10), slow(1, 45), slow(2, 60), { ...second(3, 0) }]));
    expect(numbers.server).toMatchObject({ seconds: 3, secondsOverLoopGuard: 2 });
    expect(numbers.games.mostAtOnce).toBe(3);
  });

  it('adds the play target to the run only when the play site ran', () => {
    expect('playDone' in analyze(inputs(ramp())).targets).toBe(false);
    const withPlay = analyze({ ...inputs(ramp()), play: play([visitor(0), visitor(1), visitor(2)]) });
    expect(withPlay.targets).toMatchObject({ playDone: { pass: true } });
    expect(withPlay.play?.clients).toBe(3);
  });
});
