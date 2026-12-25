// Stretches when this process did not run on time. The chaos proxies run in the test's own
// process, so while it stalls (a busy machine that gives it no CPU for a while) nothing goes
// through them, as if the network had stalled. A timer that should fire every `everyMs` and fires
// `minStallMs` or more late marks such a stretch. The default, 100 ms, is about the shortest stall
// that can leave a page with no snapshot to draw (others are drawn 100 ms in the past).

/** Wall-clock ms (Date.now()), as the test's planned actions are stamped. */
export interface Stall {
  from: number;
  to: number;
}

export class StallWatch {
  readonly stalls: Stall[] = [];
  private timer: NodeJS.Timeout | null = null;
  private last = 0;

  constructor(
    private readonly everyMs = 10,
    private readonly minStallMs = 100,
    private readonly now: () => number = Date.now,
  ) {}

  start(): void {
    if (this.timer) return;
    this.last = this.now();
    this.timer = setInterval(() => this.check(), this.everyMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One turn of the timer (called by it; public for tests). */
  check(): void {
    const now = this.now();
    if (now - this.last - this.everyMs >= this.minStallMs) this.stalls.push({ from: this.last + this.everyMs, to: now });
    this.last = now;
  }
}
