// A per-address limit on API requests: a bucket of `burst` requests per address that refills at
// `perMinute`. The server's comes from API_RATE_PER_MINUTE (burst and rate the same), generous
// enough for a lab where many computers share one public address.
import type { RequestHandler } from 'express';
import { fail } from '../sessions/errors.js';
import { addressKey } from './address.js';

export interface RateLimitOptions {
  burst: number;
  perMinute: number;
  now?: () => number;
}

interface Bucket {
  tokens: number;
  at: number;
}

/** The API's limit for API_RATE_PER_MINUTE: that many requests at once, refilled at that many a minute. */
export function apiRateLimit(perMinute: number): RateLimitOptions {
  return { burst: perMinute, perMinute };
}

/** One bucket per address (by addressKey), refilled as time goes by. */
export class RateBuckets {
  private readonly buckets = new Map<string, Bucket>();
  private readonly burst: number;
  private readonly perMs: number;
  private readonly now: () => number;
  private lastSweep: number;

  constructor({ burst, perMinute, now = Date.now }: RateLimitOptions) {
    this.burst = burst;
    this.perMs = perMinute / 60_000;
    this.now = now;
    this.lastSweep = now();
  }

  /** Takes a request from the address's bucket: null if it may go on, else the seconds to wait. */
  take(address: string | undefined): number | null {
    const t = this.now();
    if (t - this.lastSweep > 60_000) {
      // Forget addresses whose bucket is full again, so the map does not grow without end.
      for (const [key, bucket] of this.buckets) {
        this.refill(bucket, t);
        if (bucket.tokens >= this.burst) this.buckets.delete(key);
      }
      this.lastSweep = t;
    }
    const key = addressKey(address);
    let bucket = this.buckets.get(key);
    if (!bucket) this.buckets.set(key, (bucket = { tokens: this.burst, at: t }));
    this.refill(bucket, t);
    if (bucket.tokens < 1) return Math.ceil((1 - bucket.tokens) / this.perMs / 1000);
    bucket.tokens -= 1;
    return null;
  }

  private refill(bucket: Bucket, t: number): void {
    bucket.tokens = Math.min(this.burst, bucket.tokens + (t - bucket.at) * this.perMs);
    bucket.at = t;
  }
}

export function rateLimit(options: RateLimitOptions): RequestHandler {
  const buckets = new RateBuckets(options);
  return (req, res, next) => {
    const wait = buckets.take(req.ip);
    if (wait !== null) {
      res.setHeader('Retry-After', String(wait));
      next(fail('too_many_requests'));
      return;
    }
    next();
  };
}
