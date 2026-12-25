// Histograms for the load test, in the layout of the server's (apps/server/src/metrics.ts), so the
// clients' and the server's numbers merge and read the same way.
import { Histogram } from '../../../apps/server/src/metrics.js';

export { Histogram };

/** A histogram as the server writes it: count, sum and max in µs, and sparse [bucket, count] pairs. */
export interface SparseHist {
  n: number;
  sum: number;
  max: number;
  b: Array<[number, number]>;
}

export const EMPTY: SparseHist = { n: 0, sum: 0, max: 0, b: [] };

export function merge(hists: Iterable<SparseHist | null | undefined>): SparseHist {
  const counts = new Map<number, number>();
  let n = 0;
  let sum = 0;
  let max = 0;
  for (const h of hists) {
    if (!h) continue;
    n += h.n;
    sum += h.sum;
    if (h.max > max) max = h.max;
    for (const [bucket, count] of h.b) counts.set(bucket, (counts.get(bucket) ?? 0) + count);
  }
  return { n, sum, max, b: [...counts.entries()].sort((a, b) => a[0] - b[0]) };
}

/** The p-th percentile (0 to 100) in µs: the upper edge of its bucket, never above the max. */
export function percentile(h: SparseHist, p: number): number {
  if (h.n === 0) return 0;
  const rank = Math.max(1, Math.ceil((p / 100) * h.n));
  let seen = 0;
  for (const [bucket, count] of h.b) {
    seen += count;
    if (seen >= rank) return Math.min(Histogram.upperOf(bucket), h.max);
  }
  return h.max;
}

/**
 * How many values reached `us`, counting whole buckets: the threshold's own bucket counts, so a
 * value up to one bucket below it may count too (on the safe side for a limit).
 */
export function countAbove(h: SparseHist, us: number): number {
  const from = Histogram.bucketOf(us);
  let above = 0;
  for (const [bucket, count] of h.b) if (bucket >= from) above += count;
  return above;
}

export interface Summary {
  n: number;
  meanMs: number;
  p50Ms: number;
  p90Ms: number;
  p99Ms: number;
  p999Ms: number;
  maxMs: number;
}

export function summarize(h: SparseHist): Summary {
  const ms = (us: number) => Math.round(us) / 1000;
  return {
    n: h.n,
    meanMs: h.n ? ms(h.sum / h.n) : 0,
    p50Ms: ms(percentile(h, 50)),
    p90Ms: ms(percentile(h, 90)),
    p99Ms: ms(percentile(h, 99)),
    p999Ms: ms(percentile(h, 99.9)),
    maxMs: ms(h.max),
  };
}

/** Least-squares slope of y against x (per unit of x), or 0 with fewer than two points. */
export function slope(points: ReadonlyArray<readonly [number, number]>): number {
  if (points.length < 2) return 0;
  const mx = points.reduce((s, [x]) => s + x, 0) / points.length;
  const my = points.reduce((s, [, y]) => s + y, 0) / points.length;
  let num = 0;
  let den = 0;
  for (const [x, y] of points) {
    num += (x - mx) * (y - my);
    den += (x - mx) ** 2;
  }
  return den === 0 ? 0 : num / den;
}
