// What the play site reads before it starts a new game (docs/PLAY.md section 7): its event loop's
// delay (p99 over the last 10 seconds) and the free space on its data disk. Both are read in the
// background, so a request never waits for them; tests replace them with fixed readings.
import { monitorEventLoopDelay, type IntervalHistogram } from 'node:perf_hooks';
import { freeBytes } from '../archive/disk.js';
import type { Logger } from '../log.js';

export interface GuardReadings {
  /** The event loop's delay, p99 over the last 10 s, in ms; null before the first reading. */
  loopDelayMs(): number | null;
  /** Free megabytes on the data disk; null where it cannot be read. */
  freeMegabytes(): number | null;
  start(): void;
  stop(): void;
}

const LOOP_WINDOW_MS = 10_000;
const DISK_EVERY_MS = 30_000;

/** The readings of this process and its data folder. */
export function siteReadings(dataDir: string, log: Logger): GuardReadings {
  let histogram: IntervalHistogram | null = null;
  let p99: number | null = null;
  let free: number | null = null;
  const timers: NodeJS.Timeout[] = [];
  const readDisk = () =>
    freeBytes(dataDir).then(
      (bytes) => (free = bytes === null ? null : bytes / 1_000_000),
      (error: unknown) => log.error('Reading the free disk space failed', error),
    );
  return {
    loopDelayMs: () => p99 ?? (histogram && histogram.count > 0 ? histogram.percentile(99) / 1e6 : null),
    freeMegabytes: () => free,
    start() {
      histogram = monitorEventLoopDelay({ resolution: 10 });
      histogram.enable();
      timers.push(
        setInterval(() => {
          if (!histogram) return;
          p99 = histogram.count > 0 ? histogram.percentile(99) / 1e6 : 0;
          histogram.reset();
        }, LOOP_WINDOW_MS).unref(),
        setInterval(() => void readDisk(), DISK_EVERY_MS).unref(),
      );
      void readDisk();
    },
    stop() {
      for (const timer of timers) clearInterval(timer);
      histogram?.disable();
      histogram = null;
    },
  };
}

/** Fixed readings, for tests: change the values and the guards follow. */
export function fixedReadings(values: { loopDelayMs?: number | null; freeMegabytes?: number | null } = {}): GuardReadings & { set(values: { loopDelayMs?: number | null; freeMegabytes?: number | null }): void } {
  let loop = values.loopDelayMs ?? 0;
  let free = values.freeMegabytes === undefined ? 1_000_000 : values.freeMegabytes;
  return {
    loopDelayMs: () => loop,
    freeMegabytes: () => free,
    start() {},
    stop() {},
    set(next) {
      if (next.loopDelayMs !== undefined) loop = next.loopDelayMs ?? 0;
      if (next.freeMegabytes !== undefined) free = next.freeMegabytes;
    },
  };
}
