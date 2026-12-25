// Waiting between attempts to reach the server: growing pauses, cut short when the browser says it
// is back online or the participant asks to try now.

const STEPS_MS = [1_000, 2_000, 4_000, 8_000];
const LONGEST_MS = 15_000;

/** The pause before attempt `attempt + 1` (attempt counts from 1). */
export function backoff(attempt: number): number {
  return STEPS_MS[attempt - 1] ?? LONGEST_MS;
}

/** A sleep that can be woken early. Several sleepers may wait at once; wake() wakes them all. */
export class Waker {
  private sleepers = new Set<() => void>();

  sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.sleepers.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.sleepers.add(done);
    });
  }

  wake(): void {
    for (const done of [...this.sleepers]) done();
  }
}
