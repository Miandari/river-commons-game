// The admin API's door: the bearer token must be ADMIN_TOKEN (compared in constant time), and an
// address that sends too many wrong tokens is shut out for a while, even with the right one.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';
import { tokenFrom } from '@river/shared';
import { fail } from '../../sessions/errors.js';
import { addressKey } from '../address.js';

export interface GuardOptions {
  /** Wrong tokens an address may send in one window. */
  failures: number;
  windowMinutes: number;
  now?: () => number;
}

export const ADMIN_GUARD: GuardOptions = { failures: 10, windowMinutes: 15 };

interface Strikes {
  count: number;
  /** When the first wrong token of this window came. */
  since: number;
}

export function adminGuard(adminToken: string, { failures, windowMinutes, now = Date.now }: GuardOptions = ADMIN_GUARD): RequestHandler {
  const expected = digest(adminToken);
  const windowMs = windowMinutes * 60_000;
  const strikes = new Map<string, Strikes>();
  let lastSweep = now();

  return (req, res, next) => {
    const t = now();
    if (t - lastSweep > 60_000) {
      for (const [address, s] of strikes) if (t - s.since >= windowMs) strikes.delete(address);
      lastSweep = t;
    }
    const address = addressKey(req.ip);
    let entry = strikes.get(address);
    if (entry && t - entry.since >= windowMs) {
      strikes.delete(address);
      entry = undefined;
    }
    if (entry && entry.count >= failures) {
      const wait = Math.ceil((entry.since + windowMs - t) / 1000);
      res.setHeader('Retry-After', String(wait));
      const minutes = Math.ceil(wait / 60);
      const message = `Too many wrong admin tokens came from this address. Please wait ${minutes === 1 ? 'a minute' : `${minutes} minutes`} and try again.`;
      next(fail('too_many_requests', { message }));
      return;
    }
    const given = tokenFrom(req.get('authorization'));
    if (given !== null && timingSafeEqual(digest(given), expected)) {
      next();
      return;
    }
    if (entry) entry.count += 1;
    else strikes.set(address, { count: 1, since: t });
    next(fail('not_admin'));
  };
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}
