// The game loop runs tick n once n / rate seconds have passed: late timers are caught up and the
// loop never drifts from the wall clock.
import { describe, expect, it } from 'vitest';
import { FixedLoop, type LoopClock } from '../../src/rooms/game/loop.js';

/** A clock whose time and timers the test moves by hand. */
class ManualClock implements LoopClock {
  t = 0;
  private timers: Array<{ at: number; fn: () => void; id: number }> = [];
  private ids = 0;
  /** How late each timer fires, in ms. */
  lateBy = 0;
  /** Timers fired so far. */
  fired = 0;

  now = () => this.t;
  setTimeout = (fn: () => void, ms: number) => {
    const id = ++this.ids;
    this.timers.push({ at: this.t + ms + this.lateBy, fn, id });
    return id;
  };
  clearTimeout = (handle: unknown) => {
    this.timers = this.timers.filter((t) => t.id !== handle);
  };

  /** Moves time on to `until`, firing every timer due on the way. */
  advance(until: number): void {
    for (;;) {
      this.timers.sort((a, b) => a.at - b.at);
      const next = this.timers[0];
      if (!next || next.at > until) break;
      this.timers.shift();
      this.t = Math.max(this.t, next.at);
      this.fired += 1;
      next.fn();
    }
    this.t = until;
  }
}

describe('the fixed loop', () => {
  it('runs 30 ticks a second on time', () => {
    const clock = new ManualClock();
    const loop = new FixedLoop(30, () => {}, clock);
    loop.start();
    clock.advance(1000);
    expect(loop.ticks).toBe(30);
    clock.advance(10_000);
    expect(loop.ticks).toBe(300);
  });

  it('catches up when its timers fire late, and does not drift', () => {
    const clock = new ManualClock();
    clock.lateBy = 7;
    const loop = new FixedLoop(30, () => {}, clock);
    loop.start();
    clock.advance(10_000);
    expect(loop.ticks).toBeGreaterThanOrEqual(299);
    expect(loop.ticks).toBeLessThanOrEqual(300);
  });

  it('catches up a long stall in bursts of at most ten ticks', () => {
    const clock = new ManualClock();
    const perWake = new Map<number, number>();
    const loop = new FixedLoop(
      30,
      () => {
        perWake.set(clock.fired, (perWake.get(clock.fired) ?? 0) + 1);
        // The tick at 1 s takes two seconds.
        if (loop.ticks === 30) clock.t += 2000;
      },
      clock,
    );
    loop.start();
    clock.advance(5000);
    expect(loop.ticks).toBe(150);
    expect(Math.max(...perWake.values())).toBe(10);
  });

  it('stops', () => {
    const clock = new ManualClock();
    const loop = new FixedLoop(30, () => {}, clock);
    loop.start();
    clock.advance(500);
    loop.stop();
    clock.advance(2000);
    expect(loop.ticks).toBe(15);
    expect(loop.isRunning).toBe(false);
  });

  it('keeps to 30 ticks a second of wall time, also when ticks stall', async () => {
    let stalls = 0;
    // Every second, one tick of the second loop blocks the process for 120 ms; both must catch up.
    const stall = (loop: FixedLoop) => {
      if (loop.ticks % 30 !== 0) return;
      stalls += 1;
      const until = performance.now() + 120;
      while (performance.now() < until);
    };
    const [smooth, stalling] = await Promise.all([tenSeconds(() => {}), tenSeconds(stall)]);
    expect(stalls).toBeGreaterThanOrEqual(9);
    for (const run of [smooth, stalling]) {
      // Caught up with the wall clock: tick n ran once n / 30 seconds had passed, and no later
      // than one tick after. A loop that drifts falls further behind and never gets here.
      expect(Math.abs(run.ticks - (run.elapsed * 30) / 1000)).toBeLessThanOrEqual(1);
      expect(run.elapsed).toBeLessThan(CATCH_UP_BY_MS);
    }
  }, 30_000);
});

/** A busy machine may hold the process back now and then; the loop must still have caught up by then. */
const CATCH_UP_BY_MS = 15_000;

/**
 * Runs a 30 Hz loop on the real clock for at least 10 s, until it has caught up with the wall
 * clock (on a busy machine a wake can come late, and the loop then catches up in bursts), and
 * reports its tick count and the time.
 */
function tenSeconds(work: (loop: FixedLoop) => void): Promise<{ ticks: number; elapsed: number }> {
  return new Promise((resolve) => {
    const started = performance.now();
    const loop = new FixedLoop(30, () => {
      work(loop);
      const elapsed = performance.now() - started;
      const caughtUp = loop.ticks >= Math.floor((elapsed * 30) / 1000);
      if (elapsed < 10_000 || (!caughtUp && elapsed < CATCH_UP_BY_MS)) return;
      loop.stop();
      resolve({ ticks: loop.ticks, elapsed });
    });
    loop.start();
  });
}
