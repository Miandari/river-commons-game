// Database backups (SPEC 12): a consistent copy made with SQLite's online backup, gzipped into
// DATA_DIR/backups/river-<time>.sqlite.gz, both on a thread with its own connection (db/worker.ts)
// so that games never wait for them. The most recent ones are kept. A backup is skipped when
// nothing but the archive's own bookkeeping changed since the last one.
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Sqlite } from '../db/index.js';
import { DbWorker } from '../db/worker.js';
import type { Logger } from '../log.js';
import { BACKUP_SPACE_FACTOR, databaseBytes, freeBytes } from './disk.js';
import { BACKUP_FOLDER, backupName, backupTime, isBackupName } from './paths.js';
import type { ArchiveTables } from './tables.js';

/** How many backups stay in DATA_DIR/backups unless BACKUP_KEEP says otherwise. */
export const KEEP_BACKUPS = 48;

export interface BackupOptions {
  log?: Logger;
  /** Free bytes on the data folder's disk (tests replace it). */
  freeSpace?: (dir: string) => Promise<number | null>;
}

export interface BackupFile {
  name: string;
  /** Relative to DATA_DIR, with /. */
  file: string;
  at: number;
  bytes: number;
}

export class Backups {
  /** Changes counted when the last backup started; null before the first one in this run. */
  private lastChanges: number | null = null;
  private taking: Promise<BackupFile | null> | null = null;
  /** Backups skipped in a row for want of space (logged once a streak). */
  private skipped = 0;

  constructor(
    private readonly sqlite: Sqlite,
    private readonly tables: ArchiveTables,
    private readonly dataDir: string,
    private readonly keep: number,
    private readonly now: () => number,
    private readonly options: BackupOptions = {},
  ) {}

  private get dir(): string {
    return join(this.dataDir, BACKUP_FOLDER);
  }

  /** Takes a backup, unless one is being taken or nothing changed. Resolves to the new file or null. */
  take(): Promise<BackupFile | null> {
    this.taking ??= this.make().finally(() => (this.taking = null));
    return this.taking;
  }

  /** Waits for a backup in progress, if any. */
  async settled(): Promise<void> {
    await this.taking?.catch(() => {});
  }

  private async make(): Promise<BackupFile | null> {
    const changes = this.tables.otherChanges();
    if (changes === this.lastChanges) return null;
    if (this.sqlite.memory) throw new Error('A database in memory cannot be backed up.');
    if (!(await this.roomFor())) return null;
    const at = this.now();
    const name = backupName(at);
    await mkdir(this.dir, { recursive: true });
    const copy = join(this.dir, `.taking-${name.replace(/\.gz$/, '')}`);
    const packed = join(this.dir, `.taking-${name}`);
    // On a thread with its own connection: the copy (a consistent snapshot, whatever the games
    // write meanwhile), its sync and the gzip never hold up the game loop.
    const worker = new DbWorker(this.sqlite.name);
    try {
      await worker.backup(copy, packed);
      await rename(packed, join(this.dir, name));
    } finally {
      await worker.close();
      await rm(copy, { force: true });
      await rm(packed, { force: true });
    }
    this.lastChanges = changes;
    await this.rotate();
    return { name, file: `${BACKUP_FOLDER}/${name}`, at, bytes: (await stat(join(this.dir, name))).size };
  }

  /**
   * Whether the disk has room for a backup: its uncompressed copy, the gzip and a margin. A full
   * disk would fail the games' own writes, so a backup that could fill it is skipped, with one
   * warning for each run of skipped backups.
   */
  private async roomFor(): Promise<boolean> {
    const [free, database] = await Promise.all([(this.options.freeSpace ?? freeBytes)(this.dataDir), databaseBytes(this.sqlite.name)]);
    const needed = Math.ceil(BACKUP_SPACE_FACTOR * database);
    if (free === null || free >= needed) {
      if (this.skipped > 0) this.options.log?.info(`There is room for backups again; ${this.skipped} were skipped`);
      this.skipped = 0;
      return true;
    }
    if (this.skipped === 0) {
      this.options.log?.warn(
        `Skipped the database backup: ${mb(free)} free on the data disk, and a backup of the ${mb(database)} database needs about ${mb(needed)}. ` +
          'Free some space (old backups in DATA_DIR/backups can go once they are in the bucket)',
      );
    }
    this.skipped += 1;
    return false;
  }

  /** Removes all but the newest `keep` backups. */
  private async rotate(): Promise<void> {
    const old = (await listBackups(this.dataDir)).slice(this.keep);
    for (const backup of old) await rm(join(this.dir, backup.name), { force: true });
  }
}

/** The backups in DATA_DIR/backups, newest first. */
export async function listBackups(dataDir: string): Promise<BackupFile[]> {
  const dir = join(dataDir, BACKUP_FOLDER);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const files = await Promise.all(
    names.filter(isBackupName).map(async (name) => ({ name, file: `${BACKUP_FOLDER}/${name}`, at: backupTime(name), bytes: (await stat(join(dir, name))).size })),
  );
  return files.sort((a, b) => b.at - a.at);
}

function mb(bytes: number): string {
  return `${Math.round(bytes / 1e6)} MB`;
}
