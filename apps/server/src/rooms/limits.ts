// A token bucket: up to `perSecond` events in a burst, refilled at `perSecond` a second. The rooms
// use it to drop messages that come too fast (SPEC 9: inputs are rate-limited).

export class TokenBucket {
  private tokens: number;
  private at: number;

  constructor(
    private readonly perSecond: number,
    now: number,
  ) {
    this.tokens = perSecond;
    this.at = now;
  }

  /** Takes one token if there is one. `now` is in milliseconds. */
  take(now: number): boolean {
    this.tokens = Math.min(this.perSecond, this.tokens + ((now - this.at) / 1000) * this.perSecond);
    this.at = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}
