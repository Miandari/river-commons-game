// WAL checkpoints off the game thread (SPEC 13: no missed ticks). By default SQLite checkpoints
// inside whichever commit takes the write-ahead log past 1000 pages, and that checkpoint copies
// the log into the database and syncs both files: 20 to 60 ms on the game thread, in the middle
// of a game writer's flush. Here the server's connection never checkpoints by itself
// (wal_autocheckpoint = 0); a thread with its own connection runs a PASSIVE checkpoint every
// second instead, which never blocks the server's writes. If that thread stops, the server's
// connection checkpoints by itself again, as before.
import type { Logger } from '../log.js';
import type { Sqlite } from './sqlite.js';
import { DbWorker, type CheckpointResult } from './worker.js';

/** SQLite's default: a checkpoint once the log passes this many pages. */
const AUTO_CHECKPOINT_PAGES = 1000;

export interface CheckpointOptions {
  /** Time between checkpoints. Default 1000 ms. */
  everyMs?: number;
}

export class Checkpoints {
  private readonly worker: DbWorker;
  private readonly timer: NodeJS.Timeout;
  private running: Promise<unknown> | null = null;
  private stopped = false;
  private failing = false;
  /** Checkpoints done, and the last one's result (for tests and the log). */
  count = 0;
  last: CheckpointResult | null = null;

  private constructor(
    private readonly sqlite: Sqlite,
    private readonly log: Logger,
    everyMs: number,
  ) {
    this.worker = new DbWorker(sqlite.name);
    sqlite.pragma('wal_autocheckpoint = 0');
    this.timer = setInterval(() => this.run(), everyMs).unref();
    void this.worker.exited.then(() => {
      if (this.stopped) return;
      clearInterval(this.timer);
      this.sqlite.pragma(`wal_autocheckpoint = ${AUTO_CHECKPOINT_PAGES}`);
      this.log.error('The database thread stopped; the server checkpoints the database itself from now on');
    });
  }

  /** Starts the checkpoints for a database on disk; null for one in memory, which has no log. */
  static start(sqlite: Sqlite, log: Logger, options: CheckpointOptions = {}): Checkpoints | null {
    if (sqlite.memory || sqlite.name === '' || sqlite.name === ':memory:') return null;
    return new Checkpoints(sqlite, log, options.everyMs ?? 1000);
  }

  /** Stops the timer, waits for a checkpoint under way, and ends the thread. The server's connection checkpoints by itself again. */
  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    clearInterval(this.timer);
    await this.running?.catch(() => {});
    await this.worker.close();
    if (this.sqlite.open) this.sqlite.pragma(`wal_autocheckpoint = ${AUTO_CHECKPOINT_PAGES}`);
  }

  private run(): void {
    if (this.running || this.stopped) return;
    this.running = this.worker
      .checkpoint()
      .then((result) => {
        this.count += 1;
        this.last = result;
        if (this.failing) this.log.info('Database checkpoints work again');
        this.failing = false;
      })
      .catch((error: unknown) => {
        if (!this.failing && this.worker.running) this.log.warn(`A database checkpoint failed; one is tried every second: ${(error as Error).message}`);
        this.failing = true;
      })
      .finally(() => (this.running = null));
  }
}
