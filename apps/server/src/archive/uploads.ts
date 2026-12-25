// Copies files to the bucket, one at a time, from the uploads table. A failed try is tried again
// later with a growing wait (up to an hour), forever: nothing is given up while the file exists.
// Because the queue lives in the database, a restart picks up where the last run stopped.
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import type { Logger } from '../log.js';
import { contentTypeOf, type ObjectStore, type PutResult } from './store.js';
import type { ArchiveTables, UploadRecord } from './tables.js';

export interface RetryPolicy {
  /** The wait after the first failed try; it doubles with each failure. */
  firstDelayMs: number;
  maxDelayMs: number;
}

export const DEFAULT_RETRY: RetryPolicy = { firstDelayMs: 15_000, maxDelayMs: 60 * 60_000 };

/** The longest a timer waits before looking at the queue again. */
const MAX_SLEEP_MS = 60 * 60_000;
/** At shutdown, how long a try in progress may take to finish before it is left behind. */
const STOP_GRACE_MS = 10_000;

export class UploadQueue {
  private timer: NodeJS.Timeout | null = null;
  private pumping: Promise<void> | null = null;
  private running = false;

  constructor(
    private readonly store: ObjectStore,
    private readonly tables: ArchiveTables,
    private readonly dataDir: string,
    private readonly retry: RetryPolicy,
    private readonly now: () => number,
    private readonly log: Logger,
  ) {}

  start(): void {
    this.running = true;
    this.kick();
  }

  /** Looks at the queue now (after new files were added). */
  kick(): void {
    if (!this.running || this.pumping) return;
    this.clearTimer();
    this.pumping = this.pump().finally(() => {
      this.pumping = null;
      this.schedule();
    });
  }

  /**
   * Stops taking new tries. With `untilMs`, first sends whatever is due for up to that long (real
   * time). A try in progress gets a short grace; whatever is left stays pending for the next run.
   */
  async stop(untilMs = 0): Promise<void> {
    const deadline = performance.now() + untilMs;
    if (untilMs > 0) this.kick();
    while (this.pumping && performance.now() < deadline) await Promise.race([this.pumping, sleep(100)]);
    this.running = false;
    this.clearTimer();
    if (this.pumping) await Promise.race([this.pumping, sleep(STOP_GRACE_MS)]);
  }

  private async pump(): Promise<void> {
    try {
      for (let next = this.due(); next && this.running; next = this.due()) await this.attempt(next);
    } catch (error) {
      if (this.tables.open) this.log.error('The upload queue stopped after an error; it starts again with the next file', error);
    }
  }

  private due(): UploadRecord | undefined {
    return this.tables.nextDue(this.store.bucket, this.now());
  }

  private async attempt(upload: UploadRecord): Promise<void> {
    const path = join(this.dataDir, upload.file);
    if (!(await exists(path))) {
      this.tables.missing(upload.id, this.now());
      this.log.warn(`${upload.file} was gone before it could be uploaded to ${this.store.bucket}`);
      return;
    }
    let result: PutResult;
    try {
      result = await this.store.put(path, upload.object, contentTypeOf(path));
    } catch (error) {
      // Left behind at shutdown: the upload stays pending and is tried again at the next start.
      if (!this.tables.open) return;
      const attempts = upload.attempts + 1;
      const wait = Math.min(this.retry.maxDelayMs, this.retry.firstDelayMs * 2 ** (attempts - 1));
      const message = error instanceof Error ? error.message : String(error);
      this.tables.failed(upload.id, this.now() + wait, message.slice(0, 500));
      this.log.warn(`Uploading ${upload.file} to ${this.store.bucket} failed (try ${attempts}); trying again in ${Math.round(wait / 1000)} s: ${message}`);
      return;
    }
    if (!this.tables.open) return;
    if (result === 'exists' && upload.attempts === 0) {
      // Nothing of this upload can have reached the bucket before its first try, so the object
      // there is another file of the same name: a game numbered again after a restore, or another
      // DATA_DIR with the same bucket and prefix. It is kept; this file has no off-site copy.
      this.tables.conflict(upload.id, this.now());
      const game = upload.gameId ? `game ${upload.gameId}'s ` : '';
      this.log.error(
        `Could not upload ${game}${upload.file}: ${this.store.bucket} already holds ${upload.object}, which this server did not write. ` +
          'The object in the bucket is kept and this file has no copy there; keep the local file',
      );
      return;
    }
    // After a failed try, an object that is there may be that try's: it counts as stored.
    this.tables.uploaded(upload.id, this.now());
    if (upload.attempts > 0) this.log.info(`Uploaded ${upload.file} to ${this.store.bucket} after ${upload.attempts + 1} tries`);
  }

  private schedule(): void {
    if (!this.running) return;
    const at = this.tables.nextAt(this.store.bucket);
    if (at === null) return;
    const wait = Math.min(MAX_SLEEP_MS, Math.max(0, at - this.now()));
    this.timer = setTimeout(() => this.kick(), wait).unref();
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref());
}
