// The server's clock as the browser can know it, from when its messages arrive. Pure: every
// method takes the local time (performance.now() ms) as an argument, so tests can drive it.

/** How long arrivals are remembered. */
const WINDOW_MS = 2500;
const MAX_SAMPLES = 128;
/** A render clock this far off its target jumps instead of drifting there. */
const JUMP_MS = 500;
/** The render clock runs at most this much faster or slower than real time while catching up. */
const MAX_RATE_CHANGE = 0.1;
/** ...closing the gap with this time constant. */
const CATCH_UP_MS = 1000;

export class ServerClock {
  /** serverTime - arrival for recent messages; the largest is the least delayed one. */
  private readonly offsets: number[] = [];
  private readonly arrivals: number[] = [];
  private readonly sorted: number[] = [];
  private best = 0;
  private late = 0;
  private renderAt: number | null = null;
  private renderLocal = 0;

  /** A message stamped `serverTime` arrived at local time `localNow`. */
  observe(serverTime: number, localNow: number): void {
    // After a gap (a dropped connection) the old arrivals say nothing about the new connection.
    const last = this.arrivals[this.arrivals.length - 1];
    if (last !== undefined && localNow - last > WINDOW_MS) {
      this.offsets.length = 0;
      this.arrivals.length = 0;
    }
    this.offsets.push(serverTime - localNow);
    this.arrivals.push(localNow);
    while (this.arrivals.length > MAX_SAMPLES || (this.arrivals.length > 2 && localNow - this.arrivals[0]! > WINDOW_MS)) {
      this.offsets.shift();
      this.arrivals.shift();
    }
    this.best = -Infinity;
    for (const o of this.offsets) if (o > this.best) this.best = o;
    const n = this.offsets.length;
    this.sorted.length = n;
    for (let i = 0; i < n; i++) this.sorted[i] = this.best - this.offsets[i]!;
    this.sorted.sort((a, b) => a - b);
    this.late = n < 2 ? 0 : this.sorted[Math.min(n - 1, Math.floor(n * 0.9))]!;
  }

  get ready(): boolean {
    return this.offsets.length > 0;
  }

  /** Server time as the freshest message would show it now. */
  serverNow(localNow: number): number {
    return localNow + this.offset;
  }

  /** serverNow minus local time: the server clock less the shortest delay seen, ms. */
  get offset(): number {
    return this.offsets.length ? this.best : 0;
  }

  /** How much later than the freshest messages arrive, ms: the 90th percentile over the window. */
  jitter(): number {
    return this.late;
  }

  /**
   * The server time to draw at: `delayMs` behind the freshest messages. It only moves forward, at
   * the local clock's pace give or take 10%, so a change in the network is taken up smoothly; when
   * it is more than half a second off (a long gap, a reconnection) it jumps.
   */
  renderTime(localNow: number, delayMs: number): number {
    const target = this.serverNow(localNow) - delayMs;
    if (this.renderAt === null || Math.abs(target - this.renderAt) > JUMP_MS) {
      this.renderAt = target;
      this.renderLocal = localNow;
      return target;
    }
    const elapsed = Math.max(0, localNow - this.renderLocal);
    const ahead = this.renderAt + elapsed;
    const rate = Math.max(-MAX_RATE_CHANGE, Math.min(MAX_RATE_CHANGE, (target - ahead) / CATCH_UP_MS));
    this.renderAt = ahead + rate * elapsed;
    this.renderLocal = localNow;
    return this.renderAt;
  }

}

/** How far behind the freshest snapshot others are drawn: about 100 ms, more on a jittery network. */
export function interpolationDelay(jitterMs: number, snapshotGapMs: number): number {
  return Math.min(300, Math.max(100, jitterMs + snapshotGapMs + 10));
}
