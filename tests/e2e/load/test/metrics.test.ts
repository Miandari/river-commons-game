// The server's opt-in metrics (apps/server/src/metrics.ts): off without RIVER_METRICS=1, and on, one
// line a second with what the rooms reported.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createMetrics, LoopTimeline, type Metrics } from '../../../../apps/server/src/metrics.js';

function metricsFile(): { file: string; metrics: Metrics; lines(): Array<Record<string, unknown>> } {
  const file = join(mkdtempSync(join(tmpdir(), 'river-metrics-')), 'm.jsonl');
  const metrics = createMetrics({ RIVER_METRICS: '1', RIVER_METRICS_FILE: file })!;
  return { file, metrics, lines: () => readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>) };
}

function secondOf(m: Metrics): void {
  (m as unknown as { second(): void }).second();
}

describe('server metrics', () => {
  it('are off unless RIVER_METRICS is 1', () => {
    expect(createMetrics({})).toBeNull();
    expect(createMetrics({ RIVER_METRICS: '0' })).toBeNull();
  });

  it('write a line a second with the ticks, their lateness and catch-ups', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'river-metrics-')), 'm.jsonl');
    const metrics = createMetrics({ RIVER_METRICS: '1', RIVER_METRICS_FILE: file })!;
    metrics.tickDue(2, 0, 30);
    metrics.tickStepped();
    metrics.tickEnd('room-a');
    // A tick due 40 ms ago ran in the same wake as the one before: late, and a catch-up.
    metrics.tickDue(40, 1, 30);
    metrics.tickStepped();
    metrics.tickEnd('room-b');
    (metrics as unknown as { second(): void }).second();
    const lines = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines[0]).toMatchObject({ kind: 'start' });
    const s = lines.find((l) => l.kind === 'second') as Record<string, unknown> & { tickUs: { n: number }; lateUs: { max: number } };
    expect(s).toMatchObject({ games: 2, ticks: 2, catchUp: 1, lateTicks: 1, burstMax: 2 });
    expect(s.tickUs.n).toBe(2);
    expect(s.lateUs.max).toBe(40_000);
    void (metrics satisfies Metrics);
  });

  it("tell a tick late from the server's own work from one late because the system did not run it", async () => {
    // The metrics load the WebSocket transport when they start; loaded now, it keeps the loop busy now.
    await import('@colyseus/ws-transport');
    const { metrics, lines } = metricsFile();
    await new Promise((resolve) => setTimeout(resolve, 10));
    // The loop waits in poll for 80 ms, as when the system does not wake the process on time.
    metrics.tickDue(0, 0, 30);
    await new Promise((resolve) => setTimeout(resolve, 80));
    metrics.tickDue(60, 0, 30);
    secondOf(metrics);
    // The loop runs something for 70 ms: the server's own work.
    metrics.tickDue(0, 0, 30);
    const until = performance.now() + 70;
    while (performance.now() < until);
    metrics.tickDue(50, 0, 30);
    secondOf(metrics);
    // The thread is held for 70 ms without the CPU, as when the system takes the CPU from it.
    metrics.tickDue(0, 0, 30);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 70);
    metrics.tickDue(50, 0, 30);
    secondOf(metrics);
    const seconds = lines().filter((l) => l.kind === 'second');
    expect(seconds.map((s) => [s.lateTicks, s.lateTicksBusy])).toEqual([
      [1, 0],
      [1, 1],
      [1, 0],
    ]);
  });

  it('do not charge the server for catching up after the system held the process', async () => {
    await import('@colyseus/ws-transport');
    const { metrics, lines } = metricsFile();
    await new Promise((resolve) => setTimeout(resolve, 10));
    metrics.tickDue(0, 0, 30);
    metrics.tickEnd('room-a');
    // The thread is held for 100 ms without the CPU, while 40 ticks fall due, one every 2.5 ms.
    const heldFrom = performance.now();
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    // Then it runs them back to back, each using 1.5 ms of CPU: 60 ms of catching up in all, so
    // the last ones start more than a period after the first catch-up began.
    for (let k = 0; k < 40; k++) {
      metrics.tickDue(performance.now() - (heldFrom + k * 2.5), k, 30);
      const until = performance.now() + 1.5;
      while (performance.now() < until);
      metrics.tickStepped();
      metrics.tickEnd(`room-${k}`);
    }
    secondOf(metrics);
    const second = lines().filter((l) => l.kind === 'second').at(-1)!;
    expect(second.lateTicks).toBe(40);
    expect(second.lateTicksBusy).toBe(0);
  });
});

describe('the loop timeline', () => {
  it("gives the most of a stretch the server's own work explains, from the samples before it", () => {
    let idle = 0;
    let cpu = 0;
    const timeline = new LoopTimeline(
      () => idle,
      () => cpu,
    );
    timeline.sample(100);
    idle = 4;
    cpu = 6;
    timeline.sample(110);
    // From 110 to 160: 30 ms waiting in poll and 20 ms of CPU.
    idle = 34;
    cpu = 26;
    // The 40 ms since 120: at least 30 - 10 of them waiting, so at most 20 of own work.
    expect(timeline.ownWork(160, 40)).toBe(20);
    // The 50 ms since 110: 30 waiting, and the CPU (20) caps the other 20.
    expect(timeline.ownWork(160, 50)).toBe(20);
    // Busy but mostly off the CPU: the CPU is what counts.
    cpu = 10;
    expect(timeline.ownWork(160, 50)).toBe(4);
    // From before every sample: the 40 ms before the oldest one may all be the server's, and the
    // CPU caps the 60 ms after it (10).
    expect(timeline.ownWork(160, 100)).toBe(50);
    expect(new LoopTimeline(() => 0, () => 0).ownWork(160, 100)).toBe(100);
    // Samples less than a millisecond apart are one.
    timeline.sample(110.5);
    expect(timeline.ownWork(160, 49.8)).toBeCloseTo(4);
  });
});

/**
 * A server loop on a clock the test moves: `rooms` games ticking at 30 Hz (their ticks spread over
 * the period), each tick using `tickMs` of CPU, and `background` work that is not a tick (messages,
 * the writers' rows), all run in the order they fall due, with the times the loop timeline reads.
 * While `slow` lasts, the system runs the process only `share` of the time (a machine paging: the
 * loop is busy, its CPU low); `stall` holds it for `ms` right after a wake; `block` is `ms` of the
 * server's own work in one piece.
 */
function simulate(options: {
  rooms: number;
  tickMs: number;
  seconds: number;
  background?: { everyMs: number; ms: number };
  slow?: { from: number; to: number; share: number };
  stall?: { at: number; ms: number };
  block?: { at: number; ms: number };
  /** Count the CPU of catching up as the server's own work, as the rule before did. */
  countCatchUp?: boolean;
}) {
  const period = 1000 / 30;
  let now = 0;
  let idle = 0;
  let cpu = 0;
  const timeline = new LoopTimeline(
    () => idle,
    () => cpu,
  );
  const share = () => (options.slow && now >= options.slow.from && now < options.slow.to ? options.slow.share : 1);
  const work = (ms: number) => {
    cpu += ms;
    now += ms / share();
  };
  const due = Array.from({ length: options.rooms }, (_, room) => period + (room * period) / options.rooms);
  let backgroundDue = options.background?.everyMs ?? Infinity;
  let stalled = false;
  let blocked = false;
  const counts = { ticks: 0, late: 0, server: 0, latenessMaxMs: 0 };
  for (;;) {
    let room = 0;
    for (let r = 1; r < due.length; r++) if (due[r]! < due[room]!) room = r;
    const at = Math.min(due[room]!, backgroundDue);
    if (at > options.seconds * 1000) break;
    if (at > now) {
      idle += at - now;
      now = at;
    }
    if (options.stall && !stalled && now >= options.stall.at) {
      stalled = true;
      now += options.stall.ms;
    }
    if (options.block && !blocked && now >= options.block.at) {
      blocked = true;
      work(options.block.ms);
    }
    if (at === backgroundDue) {
      work(options.background!.ms);
      backgroundDue += options.background!.everyMs;
      continue;
    }
    const start = timeline.tickStarted(now, now - at, period);
    counts.ticks += 1;
    counts.latenessMaxMs = Math.max(counts.latenessMaxMs, now - at);
    if (start !== 'on-time') counts.late += 1;
    if (start === 'late-server') counts.server += 1;
    work(options.tickMs);
    if (!options.countCatchUp) timeline.tickEnded();
    due[room] = at + period;
  }
  return counts;
}

describe('late ticks, in a simulated loop', () => {
  it('are on time while the machine runs the server', () => {
    expect(simulate({ rooms: 50, tickMs: 0.15, seconds: 5 })).toMatchObject({ late: 0, server: 0 });
  });

  it("are the system's while it holds the process, and while the server catches up after", () => {
    const held = { rooms: 50, tickMs: 0.15, seconds: 5, stall: { at: 2000, ms: 600 } };
    const run = simulate(held);
    expect(run.late).toBeGreaterThan(500);
    expect(run.server).toBe(0);
    // Counting the 135 ms of catching up as the server's own work charged it with most of them.
    expect(simulate({ ...held, countCatchUp: true }).server).toBeGreaterThan(400);
  });

  it("are the system's while the server catches up on other work after a stall too (load run 2, 2026-12-24)", () => {
    // Load run 2 had 50 games and a stall of about 0.6 s; the rule that left out only the ticks
    // charged 31 ticks to the server, behind the messages and rows that had piled up. Here 8% of
    // the time goes to work that is not a tick, as on the server.
    const held = { rooms: 50, tickMs: 0.15, seconds: 5, background: { everyMs: 10, ms: 0.8 }, stall: { at: 2000, ms: 600 } };
    const run = simulate(held);
    expect(run.late).toBeGreaterThan(500);
    expect(run.server).toBe(0);
    expect(simulate({ ...held, countCatchUp: true }).server).toBeGreaterThan(400);
  });

  it("are the system's while it runs the process a small share of the time (load run A, 2026-12-24)", () => {
    // Load run A had 35 games while the machine paged: the loop busy 99% of the time on 12 to 22%
    // of a core, ticks up to 0.75 s late, and the rule before charged 473 of them to the server.
    // Here the system runs the process 7% of the time for 2 s.
    const paging = { rooms: 35, tickMs: 0.1, seconds: 6, slow: { from: 2000, to: 4000, share: 0.07 } };
    const run = simulate(paging);
    expect(run.latenessMaxMs).toBeGreaterThan(500);
    expect(run.late).toBeGreaterThan(1000);
    expect(run.server).toBe(0);
    expect(simulate({ ...paging, countCatchUp: true }).server).toBeGreaterThan(100);
  });

  it("are the server's when its ticks need more than the period", () => {
    const run = simulate({ rooms: 50, tickMs: 1, seconds: 3 });
    expect(run.late).toBeGreaterThan(1000);
    expect(run.server).toBe(run.late);
  });

  it("are the server's behind a long piece of its own work, also while the system holds it back", () => {
    const block = simulate({ rooms: 35, tickMs: 0.1, seconds: 3, block: { at: 1000, ms: 60 } });
    expect(block.server).toBeGreaterThan(20);
    expect(block.server).toBe(block.late);
    const paging = { from: 2000, to: 4000, share: 0.07 };
    const blockWhilePaging = simulate({ rooms: 35, tickMs: 0.1, seconds: 6, slow: paging, block: { at: 3000, ms: 60 } });
    expect(blockWhilePaging.server).toBeGreaterThan(20);
    // Right after a stall, and in the middle of catching up after it.
    const background = { everyMs: 10, ms: 0.8 };
    for (const at of [2000, 2650]) {
      const blockAfterStall = simulate({ rooms: 50, tickMs: 0.15, seconds: 5, background, stall: { at: 2000, ms: 600 }, block: { at, ms: 60 } });
      expect(blockAfterStall.server).toBeGreaterThan(20);
    }
  });
});
