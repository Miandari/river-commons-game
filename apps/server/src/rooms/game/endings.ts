// Games whose end could not be saved before their room closed (a full disk, a lock held for
// long): their results and the sessions' next steps are tried again here, once a second, so the
// sessions move on and the game is archived once writes work again, without a restart.
import type { Logger } from '../../log.js';

const RETRY_MS = 1000;

interface Pending {
  /** Tries the end steps still to do; true once all are done. */
  tryEnd: () => boolean;
  /** Runs once they are done (the archive bundle). */
  then: () => void;
}

export class PendingEndings {
  private readonly pending = new Map<string, Pending>();
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly log: Logger) {}

  keep(gameId: string, tryEnd: () => boolean, then: () => void): void {
    this.pending.set(gameId, { tryEnd, then });
    this.log.warn(`The end of game ${gameId} is not saved yet; it is tried again every second`);
    this.timer ??= setInterval(() => this.retry(), RETRY_MS).unref();
  }

  get size(): number {
    return this.pending.size;
  }

  /** At shutdown: stops trying. What is left is put right by the next start's recovery. */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private retry(): void {
    for (const [gameId, entry] of [...this.pending]) {
      let done = false;
      try {
        done = entry.tryEnd();
      } catch (error) {
        this.log.error(`Saving the end of game ${gameId} failed`, error);
      }
      if (!done) continue;
      this.pending.delete(gameId);
      this.log.info(`The end of game ${gameId} is saved`);
      entry.then();
    }
    if (this.pending.size === 0) this.stop();
  }
}
