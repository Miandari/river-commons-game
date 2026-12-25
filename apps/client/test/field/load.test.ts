// Loading with retries: the pauses between tries, and the error once they are used up.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { withRetries } from '../../src/field/load.js';

afterEach(() => {
  vi.useRealTimers();
});

describe('withRetries', () => {
  it('tries again after each pause until a try works', async () => {
    vi.useFakeTimers();
    let tries = 0;
    const result = withRetries(async () => {
      tries += 1;
      if (tries < 3) throw new Error('offline');
      return 'loaded';
    }, [1000, 3000]);
    await vi.advanceTimersByTimeAsync(999);
    expect(tries).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(tries).toBe(2);
    await vi.advanceTimersByTimeAsync(3000);
    await expect(result).resolves.toBe('loaded');
    expect(tries).toBe(3);
  });

  it('gives up with the last error once the pauses are used up', async () => {
    vi.useFakeTimers();
    let tries = 0;
    const result = withRetries(async () => {
      tries += 1;
      throw new Error(`try ${tries}`);
    }, [10, 20]);
    const settled = result.catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(30);
    expect(await settled).toBe('try 3');
  });
});
