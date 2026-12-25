import { describe, expect, it } from 'vitest';
import { analyze, steadyWindow, windowNumbers, type Inputs, type ServerSecond } from '../analyze.js';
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
