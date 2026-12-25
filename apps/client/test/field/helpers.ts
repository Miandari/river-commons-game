// A clock the field tests drive by hand: timers run in time order as the test moves time on.
import type { Scheduler } from '../../dev/field-sim-server.js';
import type { Timers } from '../../src/game/connection.js';

interface Job {
  at: number;
  order: number;
  fn: () => void;
  interval: number | null;
  cancelled: boolean;
}

export class ManualClock implements Scheduler, Timers {
  private time = 0;
  private order = 0;
  private jobs: Job[] = [];

  now = (): number => this.time;

  after = (ms: number, fn: () => void): void => {
    this.add(ms, fn, null);
  };

  setTimeout = (fn: () => void, ms: number): unknown => this.add(ms, fn, null);
  clearTimeout = (handle: unknown): void => {
    if (handle) (handle as Job).cancelled = true;
  };
  setInterval = (fn: () => void, ms: number): unknown => this.add(ms, fn, ms);
  clearInterval = (handle: unknown): void => this.clearTimeout(handle);

  /** Runs every job due up to `time`, in order, then sets the clock there. */
  runTo(time: number): void {
    for (;;) {
      let next: Job | null = null;
      for (const job of this.jobs) if (!job.cancelled && job.at <= time && (!next || job.at < next.at || (job.at === next.at && job.order < next.order))) next = job;
      if (!next) break;
      this.time = Math.max(this.time, next.at);
      if (next.interval !== null) {
        next.at += next.interval;
        next.order = this.order++;
      } else next.cancelled = true;
      next.fn();
      this.jobs = this.jobs.filter((j) => !j.cancelled);
    }
    this.time = Math.max(this.time, time);
  }

  private add(ms: number, fn: () => void, interval: number | null): Job {
    const job: Job = { at: this.time + Math.max(0, ms), order: this.order++, fn, interval, cancelled: false };
    this.jobs.push(job);
    return job;
  }
}

/** A seeded random source for the tests (mulberry32). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
