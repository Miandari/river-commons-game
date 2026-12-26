// What one address (or one visitor) may do on the play site in a while, counted in memory only:
// addresses are never written down (docs/PLAY.md section 7). Plain logic on the clock it is given.
import type { PlayLimits } from '@river/shared';
import { addressKey, addressKey56 } from '../http/address.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Code tries and wrong codes are counted over this window. */
export const CODE_WINDOW_MS = 10 * MINUTE;
/** More wrong codes than this in a minute, from every address together, start the lockout. */
export const WRONG_CODES_PER_MINUTE = 100;
/** During a lockout, an address or visitor with this many wrong codes in the window is refused. */
export const LOCKOUT_WRONG_CODES = 3;

/** Times of events by key, within a window. */
export class WindowCounter {
  private readonly times = new Map<string, number[]>();
  private sweptAt = 0;

  constructor(private readonly windowMs: number) {}

  add(key: string, now: number): void {
    const list = this.recent(key, now);
    list.push(now);
    this.times.set(key, list);
  }

  count(key: string, now: number): number {
    return this.recent(key, now).length;
  }

  has(key: string, now: number): boolean {
    return this.count(key, now) > 0;
  }

  private recent(key: string, now: number): number[] {
    if (now - this.sweptAt > this.windowMs) this.sweep(now);
    const list = (this.times.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (list.length) this.times.set(key, list);
    else this.times.delete(key);
    return list;
  }

  /** Forgets keys with nothing in the window, so the map does not grow without end. */
  private sweep(now: number): void {
    this.sweptAt = now;
    for (const [key, list] of this.times) if (!list.some((t) => now - t < this.windowMs)) this.times.delete(key);
  }
}

export type CodeRefusal = 'tries' | 'wrong' | 'lockout';

export class AddressLimits {
  private readonly starts = new WindowCounter(HOUR);
  private readonly newVisitors = new WindowCounter(HOUR);
  private readonly lobbies = new WindowCounter(HOUR);
  /** Joins by code that were refused: malformed, or naming no open game. */
  private readonly refusedTries = new WindowCounter(CODE_WINDOW_MS);
  private readonly wrongByAddress = new WindowCounter(CODE_WINDOW_MS);
  private readonly wrongByBlock = new WindowCounter(CODE_WINDOW_MS);
  private readonly wrongByVisitor = new WindowCounter(CODE_WINDOW_MS);
  private readonly wrongAll = new WindowCounter(MINUTE);
  private lockedUntil = 0;

  constructor(
    private readonly limits: PlayLimits['perAddress'],
    private readonly onLockout: () => void = () => {},
  ) {}

  /** Whether the address may start another game this hour. */
  mayStart(address: string, now: number): boolean {
    return this.starts.count(addressKey(address), now) < this.limits.startsPerHour;
  }

  started(address: string, now: number): void {
    this.starts.add(addressKey(address), now);
  }

  mayMakeVisitor(address: string, now: number): boolean {
    return this.newVisitors.count(addressKey(address), now) < this.limits.newVisitorsPerHour;
  }

  madeVisitor(address: string, now: number): void {
    this.newVisitors.add(addressKey(address), now);
  }

  /** Whether the address may make another friends' game this hour (lobbies are cheap to make, so making them is counted too). */
  mayMakeLobby(address: string, now: number): boolean {
    return this.lobbies.count(addressKey(address), now) < this.limits.lobbiesPerHour;
  }

  madeLobby(address: string, now: number): void {
    this.lobbies.add(addressKey(address), now);
  }

  /**
   * Whether a join by code from this address and visitor may be looked at. Only refused tries
   * count, so a busy shared network joining with the right code is never refused: the address is
   * refused once it has sent too many wrong codes (IPv6 ones counted by /56 too) or too many
   * refused tries in 10 minutes, and, during a lockout, every address and visitor with 3 or more
   * wrong codes in the last 10 minutes.
   */
  tryCode(address: string, visitorId: string | null, now: number): CodeRefusal | null {
    const key = addressKey(address);
    if (now < this.lockedUntil) {
      const guessing = this.wrongByAddress.count(key, now) >= LOCKOUT_WRONG_CODES || (visitorId !== null && this.wrongByVisitor.count(visitorId, now) >= LOCKOUT_WRONG_CODES);
      if (guessing) return 'lockout';
    }
    if (this.wrongByAddress.count(key, now) >= this.limits.wrongCodes || this.wrongByBlock.count(addressKey56(address), now) >= this.limits.wrongCodes) return 'wrong';
    if (this.refusedTries.count(key, now) >= this.limits.codeTries) return 'tries';
    return null;
  }

  /** A malformed code: it can never match, but it counts as a refused try. */
  badCode(address: string, now: number): void {
    this.refusedTries.add(addressKey(address), now);
  }

  /** A code that names no open game. More than 100 a minute from everyone together starts a minute's lockout. */
  wrongCode(address: string, visitorId: string | null, now: number): void {
    this.refusedTries.add(addressKey(address), now);
    this.wrongByAddress.add(addressKey(address), now);
    const block = addressKey56(address);
    if (block !== addressKey(address)) this.wrongByBlock.add(block, now);
    if (visitorId !== null) this.wrongByVisitor.add(visitorId, now);
    this.wrongAll.add('all', now);
    if (this.wrongAll.count('all', now) > WRONG_CODES_PER_MINUTE) {
      if (now >= this.lockedUntil) this.onLockout();
      this.lockedUntil = now + MINUTE;
    }
  }
}
