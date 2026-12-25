// Loading a chunk that may not come the first time (a moment offline, a server restart).

/** Pauses before trying again (a moment offline, a server restart). Then the page offers a reload. */
export const RETRY_MS: readonly number[] = [1000, 3000];

/**
 * Calls `load` until it works, waiting waits[i] ms after the i-th failure. After the last wait
 * the next failure is thrown.
 */
export async function withRetries<T>(load: () => Promise<T>, waits: readonly number[]): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await load();
    } catch (error) {
      if (attempt >= waits.length) throw error;
      await new Promise((resolve) => setTimeout(resolve, waits[attempt]));
    }
  }
}
