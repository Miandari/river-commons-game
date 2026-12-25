// An export reads the database on a connection of its own, read-only, inside one read transaction:
// it sees the data as it was when it began, whatever the server writes meanwhile, and never holds
// up the server's own connection.
import Database from 'better-sqlite3';
import type { Sqlite } from '../db/index.js';
import { BUSY_TIMEOUT_MS } from '../db/sqlite.js';

export async function onSnapshot<T>(file: string, read: (sqlite: Sqlite) => Promise<T>): Promise<T> {
  const sqlite = new Database(file, { readonly: true, fileMustExist: true, timeout: BUSY_TIMEOUT_MS });
  try {
    sqlite.exec('BEGIN');
    try {
      return await read(sqlite);
    } finally {
      sqlite.exec('COMMIT');
    }
  } finally {
    sqlite.close();
  }
}
