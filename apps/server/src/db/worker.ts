// A thread with a connection of its own to the database file, for the work that must never hold
// up the game loop: WAL checkpoints (each copies the log into the database and syncs both files)
// and database backups (a copy of every page, gzipped). The main thread only sends a message and
// waits for the answer.
//
// The thread runs plain CommonJS given as text (`eval`), so it needs no file of its own next to
// the bundle; it loads better-sqlite3 from the path this module resolves.
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import { BUSY_TIMEOUT_MS } from './sqlite.js';

export interface CheckpointResult {
  /** 1 when the checkpoint could not get its lock (another checkpoint, or a restore, held it). */
  busy: number;
  /** Frames in the write-ahead log, and how many of them are now in the database. */
  log: number;
  checkpointed: number;
  ms: number;
}

export interface BackupResult {
  /** Size of the gzipped copy. */
  bytes: number;
  ms: number;
}

const SOURCE = String.raw`
const { parentPort, workerData } = require('node:worker_threads');
const { createReadStream, createWriteStream, rmSync, statSync } = require('node:fs');
const { pipeline } = require('node:stream/promises');
const { createGzip } = require('node:zlib');
const { performance } = require('node:perf_hooks');
const Database = require(workerData.sqlite);

const db = new Database(workerData.file, { fileMustExist: true, timeout: workerData.busyMs });
db.pragma('busy_timeout = ' + workerData.busyMs);

const work = {
  // PASSIVE: copies what it can without waiting for anyone; the game's writes go on meanwhile.
  checkpoint() {
    const started = performance.now();
    const [row] = db.pragma('wal_checkpoint(PASSIVE)');
    return { busy: row.busy, log: row.log, checkpointed: row.checkpointed, ms: performance.now() - started };
  },
  // Every page in one step, inside one read transaction: a consistent copy that the server's
  // writes on its own connection meanwhile neither block nor restart.
  async backup({ copy, packed }) {
    const started = performance.now();
    try {
      await db.backup(copy, { progress: () => 0x7fffffff });
      await pipeline(createReadStream(copy), createGzip(), createWriteStream(packed));
    } finally {
      rmSync(copy, { force: true });
    }
    return { bytes: statSync(packed).size, ms: performance.now() - started };
  },
};

// One request at a time, in the order they came.
let chain = Promise.resolve();
parentPort.on('message', (message) => {
  if (message.kind === 'close') {
    chain = chain.then(() => {
      db.close();
      parentPort.close();
    });
    return;
  }
  chain = chain.then(async () => {
    try {
      parentPort.postMessage({ id: message.id, ok: true, value: await work[message.kind](message.args) });
    } catch (error) {
      parentPort.postMessage({ id: message.id, ok: false, message: error && error.message ? error.message : String(error), code: error && error.code });
    }
  });
});
`;

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void };

export class DbWorker {
  private readonly worker: Worker;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private closing = false;
  private exitedWith: Error | null = null;
  readonly exited: Promise<void>;

  /** Starts the thread on the database file (which must exist: the server has opened it). */
  constructor(file: string) {
    const sqlite = createRequire(import.meta.url).resolve('better-sqlite3');
    this.worker = new Worker(SOURCE, { eval: true, workerData: { file, sqlite, busyMs: BUSY_TIMEOUT_MS } });
    // An idle thread does not keep the process alive; one with work under way does (see track).
    this.worker.unref();
    this.worker.on('message', (message: { id: number; ok: boolean; value?: unknown; message?: string; code?: string }) => {
      const waiting = this.pending.get(message.id);
      if (!waiting) return;
      this.pending.delete(message.id);
      this.track();
      if (message.ok) waiting.resolve(message.value);
      else waiting.reject(Object.assign(new Error(message.message), message.code ? { code: message.code } : {}));
    });
    this.exited = new Promise((resolve) => {
      this.worker.on('error', (error) => (this.exitedWith = error));
      this.worker.on('exit', (code) => {
        this.exitedWith ??= new Error(`The database thread stopped (exit code ${code}).`);
        for (const waiting of this.pending.values()) waiting.reject(this.exitedWith);
        this.pending.clear();
        resolve();
      });
    });
  }

  /** A PASSIVE checkpoint of the write-ahead log. */
  checkpoint(): Promise<CheckpointResult> {
    return this.request('checkpoint', null) as Promise<CheckpointResult>;
  }

  /** Copies the database to `copy`, gzips it to `packed`, and removes `copy`. */
  backup(copy: string, packed: string): Promise<BackupResult> {
    return this.request('backup', { copy, packed }) as Promise<BackupResult>;
  }

  /** Lets requests already sent finish, then closes the thread's connection and ends the thread. */
  async close(): Promise<void> {
    if (!this.exitedWith) {
      this.closing = true;
      this.track();
      this.worker.postMessage({ kind: 'close' });
    }
    await this.exited;
  }

  /** Whether the thread is still there (false after a close or a failure). */
  get running(): boolean {
    return this.exitedWith === null;
  }

  private request(kind: string, args: unknown): Promise<unknown> {
    if (this.exitedWith) return Promise.reject(this.exitedWith);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.track();
      this.worker.postMessage({ id, kind, args });
    });
  }

  /** Keeps the process alive while a request or the close is under way, and only then. */
  private track(): void {
    if (this.closing || this.pending.size > 0) this.worker.ref();
    else this.worker.unref();
  }
}
