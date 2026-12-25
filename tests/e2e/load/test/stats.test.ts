import { describe, expect, it } from 'vitest';
import { countAbove, Histogram, merge, percentile, slope, summarize } from '../stats.js';

describe('histograms', () => {
  it('puts every value in a bucket whose upper edge is above it, in order', () => {
    let previous = -1;
    for (const us of [0, 0.5, 1, 999, 1000, 1009, 1010, 9999, 10_000, 10_099, 99_999, 100_000, 5_000_000, 1e9]) {
      const bucket = Histogram.bucketOf(us);
      expect(bucket).toBeGreaterThanOrEqual(previous);
      expect(bucket).toBeLessThan(Histogram.BUCKETS);
      if (us < 9_999_000) expect(Histogram.upperOf(bucket)).toBeGreaterThan(us);
      previous = bucket;
    }
  });

  it('gives percentiles within a bucket of the true value, and merges exactly', () => {
    const a = new Histogram();
    const b = new Histogram();
    for (let us = 1; us <= 5000; us++) (us % 2 ? a : b).add(us);
    const both = merge([a.toJSON(), b.toJSON(), null]);
    expect(both.n).toBe(5000);
    expect(both.max).toBe(5000);
    // The upper edge of the value's 10 µs bucket.
    expect(percentile(both, 50)).toBe(2510);
    expect(percentile(both, 99)).toBeGreaterThanOrEqual(4950);
    expect(percentile(both, 99)).toBeLessThanOrEqual(4960);
    expect(percentile(both, 100)).toBe(5000);
    // 4000 to 5000, the whole bucket of 4000 included.
    expect(countAbove(both, 4000)).toBe(1001);
    expect(summarize(both).meanMs).toBeCloseTo(2.5, 2);
  });

  it('fits a straight line', () => {
    expect(slope([[0, 1], [1, 3], [2, 5]])).toBeCloseTo(2);
    expect(slope([[0, 1]])).toBe(0);
  });
});
