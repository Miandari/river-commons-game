// Free space on the data folder's disk. A backup first writes a full copy of the database and
// then its gzip, so a full disk would fail every write the games make (docs/DATA.md).
import { statfs, stat } from 'node:fs/promises';

/** A backup is skipped when the free space is under this many times the database's size (the copy, the gzip and a margin). */
export const BACKUP_SPACE_FACTOR = 2.5;
/** The admin pages warn when the free space is under this many times the database's size. */
export const LOW_SPACE_FACTOR = 2;

/** Bytes free for this process on the file system that holds `dir`, or null where it cannot be read. */
export async function freeBytes(dir: string): Promise<number | null> {
  try {
    const fs = await statfs(dir);
    return Number(fs.bavail) * Number(fs.bsize);
  } catch {
    return null;
  }
}

/** The database file and its write-ahead log, in bytes (0 for a database in memory or a file not there). */
export async function databaseBytes(file: string): Promise<number> {
  let bytes = 0;
  for (const name of [file, `${file}-wal`]) bytes += await stat(name).then((s) => s.size, () => 0);
  return bytes;
}

export interface DiskFacts {
  freeBytes: number | null;
  databaseBytes: number;
  /** Free space is under LOW_SPACE_FACTOR times the database. */
  low: boolean;
}

export async function diskFacts(dataDir: string, databaseFile: string): Promise<DiskFacts> {
  const [free, database] = await Promise.all([freeBytes(dataDir), databaseBytes(databaseFile)]);
  return { freeBytes: free, databaseBytes: database, low: free !== null && free < LOW_SPACE_FACTOR * database };
}
