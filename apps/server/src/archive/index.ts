// The data part's background work (SPEC 12): a bundle in DATA_DIR/archive/<game_id>/ for every
// game that ends, uploads of bundles and backups to GCS_BUCKET (kept in the uploads table until
// they are there), and a database backup every BACKUP_MINUTES.
import { existsSync } from 'node:fs';
import type { CoreDeps } from '../deps.js';
import { Backups, KEEP_BACKUPS } from './backups.js';
import { writeBundle } from './bundle.js';
import { BUNDLE_FILES, bundleDir, objectName, safeGameId } from './paths.js';
import { gcsStore, type ObjectStore } from './store.js';
import { ArchiveTables, type NewUpload, type UploadKind } from './tables.js';
import { DEFAULT_RETRY, UploadQueue, type RetryPolicy } from './uploads.js';

export interface Archive {
  /** Called once for each game that ended or was interrupted, after its rows are flushed. */
  gameEnded(gameId: string): Promise<void>;
  /** Starts the backup timer (after the server is listening). */
  start(): void;
  /** Stops the timer and waits for work in progress (at shutdown, before the database closes). */
  stop(): Promise<void>;
}

export interface ArchiveOptions {
  /** Where uploads go. Default: Cloud Storage when GCS_BUCKET is set, else none. Tests pass a fake. */
  store?: ObjectStore | null;
  retry?: RetryPolicy;
  /** Backups kept in DATA_DIR/backups. Default BACKUP_KEEP (48). */
  keepBackups?: number;
  /** Free bytes on the data disk; tests replace it. */
  freeSpace?: (dir: string) => Promise<number | null>;
  /** At shutdown, how long due uploads may still go out. Default 30 s. */
  stopUploadMs?: number;
}

const STOP_UPLOAD_MS = 30_000;

export function createArchive(deps: CoreDeps, options: ArchiveOptions = {}): Archive {
  const { env, log, now, db } = deps;
  const tables = new ArchiveTables(db.sqlite);
  const store = options.store !== undefined ? options.store : env.gcsBucket ? gcsStore(env.gcsBucket) : null;
  const queue = store ? new UploadQueue(store, tables, env.dataDir, options.retry ?? DEFAULT_RETRY, now, log) : null;
  const backups = new Backups(db.sqlite, tables, env.dataDir, options.keepBackups ?? env.backupKeep ?? KEEP_BACKUPS, now, { log, freeSpace: options.freeSpace });
  // A new game never takes an id whose bundle folder is on disk: after a restore from a backup
  // (or with a fresh database) the games table no longer knows every id that was used.
  db.games.skipIdsWhere((id) => safeGameId(id) && existsSync(bundleDir(env.dataDir, id)));

  /** Bundles being written, by game, so that a second call for the same game waits for the first. */
  const writing = new Map<string, Promise<void>>();
  /** One bundle at a time, so that many games ending together do not all read at once. */
  let chain: Promise<void> = Promise.resolve();
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;

  const upload = (kind: UploadKind, file: string, gameId: string | null): NewUpload | null =>
    store && { bucket: store.bucket, object: objectName(env.gcsPrefix, file), file, kind, gameId };

  const archiveGame = async (gameId: string) => {
    if (tables.archive(gameId)) return;
    const bundle = await writeBundle(db.sqlite, env.dataDir, gameId, now());
    if (bundle.superseded) log.error(`Archiving game ${gameId}: ${bundle.superseded.why}. Check both before using them.`);
    const uploads = bundle.files.map((file) => upload('archive', file, gameId)).filter((u) => u !== null);
    tables.addArchive({ gameId, dir: bundle.dir, events: bundle.events, positions: bundle.positions, bytes: bundle.bytes, writtenAt: now() }, uploads, now());
    log.info(`Archived game ${gameId}: ${bundle.events} events, ${bundle.positions} positions`);
    queue?.kick();
  };

  const gameEnded = (gameId: string): Promise<void> => {
    const existing = writing.get(gameId);
    if (existing) return existing;
    if (stopped) return Promise.reject(new Error(`The archive is stopped; game ${gameId} is archived at the next start.`));
    const done = chain.then(() => archiveGame(gameId));
    chain = done.catch(() => {});
    writing.set(gameId, done);
    void done.finally(() => writing.delete(gameId)).catch(() => {});
    return done;
  };

  const backup = async () => {
    try {
      const taken = await backups.take();
      const request = taken && upload('backup', taken.file, null);
      if (request) {
        tables.addUpload(request, now());
        queue?.kick();
      }
    } catch (error) {
      log.error('The database backup failed; the next one is tried at the usual time', error);
    }
  };

  return {
    gameEnded,

    start() {
      if (stopped) return;
      // Games that ended while the last run was stopping, or whose bundle could not be written.
      for (const gameId of tables.unarchivedGames()) {
        gameEnded(gameId).catch((error: unknown) => log.error(`Archiving game ${gameId} failed`, error));
      }
      // Bundles written before this bucket was set, or while the last run had none.
      if (store) {
        for (const gameId of tables.archivedGames()) {
          const dir = tables.archive(gameId)!.dir;
          for (const name of Object.values(BUNDLE_FILES)) tables.addUpload(upload('archive', `${dir}/${name}`, gameId)!, now());
        }
      }
      queue?.start();
      if (env.backupMinutes > 0) timer = setInterval(() => void backup(), env.backupMinutes * 60_000).unref();
    },

    async stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      await Promise.allSettled(writing.values());
      await backups.settled();
      // A last backup, so the bucket has the data as it was at shutdown.
      if (env.backupMinutes > 0) await backup();
      await queue?.stop(options.stopUploadMs ?? STOP_UPLOAD_MS);
    },
  };
}

export type { ObjectStore } from './store.js';
