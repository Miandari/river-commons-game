// Who may watch a game: a researcher with the ADMIN_TOKEN. The admin HTTP routes shut out an
// address after 10 wrong tokens, but a spectator join is a WebSocket join whose address
// (Colyseus's context.ip, the first X-Forwarded-For hop as sent) cannot be trusted, and any
// seated participant knows a live game's room id. So wrong spectator tokens are counted for the
// whole server: past the limit, every spectator join is refused, the right token too, until the
// window ends. The HTTP admin pages are not affected, so the researcher can still pause and export.
import type { Logger } from '../../log.js';
import { sameSecret } from '../errors.js';

/** Wrong spectator tokens the whole server takes in one window. */
export const SPECTATOR_WRONG_LIMIT = 5;
export const SPECTATOR_WINDOW_MS = 60_000;

export type SpectatorCheck = 'ok' | 'wrong' | 'locked';

/** What a spectator is told while joins are refused. */
export const SPECTATORS_LOCKED = 'Too many wrong admin tokens came for watching games. Please wait a minute and try again.';

export class SpectatorGate {
  private windowStart = -Infinity;
  private wrong = 0;
  private warned = false;

  constructor(
    private readonly adminToken: string,
    private readonly log: Logger,
    private readonly now: () => number,
  ) {}

  /** Checks a spectator's token, counting a wrong one. Locked means no spectator may join for now. */
  check(token: string): SpectatorCheck {
    const now = this.now();
    if (now - this.windowStart >= SPECTATOR_WINDOW_MS) {
      this.windowStart = now;
      this.wrong = 0;
      this.warned = false;
    }
    if (this.wrong >= SPECTATOR_WRONG_LIMIT) return 'locked';
    if (sameSecret(token, this.adminToken)) return 'ok';
    this.wrong += 1;
    if (this.wrong >= SPECTATOR_WRONG_LIMIT && !this.warned) {
      this.warned = true;
      this.log.warn(`${this.wrong} wrong admin tokens came with spectator joins within a minute; nobody can watch a game until the minute is over`);
    }
    return 'wrong';
  }
}
