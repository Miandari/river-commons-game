// The game's fixed-rate loop (SPEC 9): tick n runs once n / rate seconds have passed since the
// start, so a late timer is caught up with extra ticks and the loop never drifts from the wall
// clock. A long stall is caught up in bursts, letting I/O through between them.
import { performance } from 'node:perf_hooks';
import { metrics } from '../../metrics.js';

/** The most ticks run back to back before the loop yields to other work. */
const MAX_TICKS_PER_WAKE = 10;

export interface LoopClock {
  /** Monotonic milliseconds. */
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const REAL_CLOCK: LoopClock = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

export class FixedLoop {
  private origin = 0;
  private done = 0;
  private timer: unknown = null;
  private running = false;

  constructor(
    private readonly rate: number,
    private readonly onTick: () => void,
    private readonly clock: LoopClock = REAL_CLOCK,
  ) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.origin = this.clock.now();
    this.done = 0;
    this.schedule();
  }

  stop(): void {
    this.running = false;
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
  }

  /** Ticks run since start. */
  get ticks(): number {
    return this.done;
  }

  get isRunning(): boolean {
    return this.running;
  }

  private readonly wake = (): void => {
    this.timer = null;
    // The small margin keeps a wake at exactly a tick's time (33.33... ms) from rounding down.
    const due = Math.floor(((this.clock.now() - this.origin) * this.rate) / 1000 + 1e-9);
    for (let ran = 0; this.running && this.done < due && ran < MAX_TICKS_PER_WAKE; ran++) {
      this.done += 1;
      metrics?.tickDue(this.clock.now() - this.origin - (this.done * 1000) / this.rate, ran, this.rate);
      this.onTick();
    }
    if (this.running) this.schedule();
  };

  private schedule(): void {
    const next = this.origin + ((this.done + 1) * 1000) / this.rate;
    this.timer = this.clock.setTimeout(this.wake, Math.max(0, next - this.clock.now()));
  }
}
