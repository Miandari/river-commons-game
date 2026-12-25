// Opening the SQLite file with the settings every connection needs.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';

export type Sqlite = Database.Database;

/** How long a statement waits for a lock held by another connection (a backup, an export) before failing. */
export const BUSY_TIMEOUT_MS = 5000;

/**
 * Opens (or creates) the database file: write-ahead log, so readers never block the game's
 * writes; synchronous NORMAL, which in WAL mode loses nothing when the process crashes; foreign
 * keys on. ':memory:' opens a database that lives only in memory.
 */
export function openSqlite(file: string): Sqlite {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file, { timeout: BUSY_TIMEOUT_MS });
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma(`busy_timeout = ${BUSY_TIMEOUT_MS}`);
  return db;
}
