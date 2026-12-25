import { describe, expect, it } from 'vitest';
import { random, randomInt, seedStream, uniform } from '../src/rng.js';

describe('seeded streams', () => {
  it('give the same numbers for the same seed and name', () => {
    const a = seedStream(42, 'spawn:trash');
    const b = seedStream(42, 'spawn:trash');
    const xs = Array.from({ length: 5 }, () => random(a));
    expect(Array.from({ length: 5 }, () => random(b))).toEqual(xs);
  });

  it('stay the same across versions and machines', () => {
    const s = seedStream(1, 'starts');
    expect(Array.from({ length: 3 }, () => Math.round(random(s) * 1e9))).toMatchInlineSnapshot(`
      [
        438300258,
        785627258,
        785165690,
      ]
    `);
  });

  it('are independent across names and seeds', () => {
    const first = (seed: number, name: string) => random(seedStream(seed, name));
    expect(first(1, 'bot:1')).not.toBe(first(1, 'bot:2'));
    expect(first(1, 'bot:1')).not.toBe(first(2, 'bot:1'));
    expect(first(2 ** 40, 'x')).not.toBe(first(2 ** 40 + 2 ** 32, 'x'));
  });

  it('are uniform enough', () => {
    const s = seedStream(7, 'test');
    const n = 20_000;
    const counts = new Array(10).fill(0);
    for (let i = 0; i < n; i++) counts[randomInt(s, 10)]++;
    for (const c of counts) expect(Math.abs(c - n / 10)).toBeLessThan(n / 10 * 0.08);
    for (let i = 0; i < 1000; i++) {
      const u = uniform(s, 1, 2);
      expect(u >= 1 && u <= 2).toBe(true);
    }
  });
});
