// Where the data part keeps its files in DATA_DIR, and what they are called in the bucket.
import { join } from 'node:path';

/** DATA_DIR/archive/<game_id>/ holds each game's bundle. */
export const ARCHIVE_FOLDER = 'archive';
/** archive/.superseded/ holds bundles that were in the way of another game's, never deleted. */
export const SUPERSEDED_FOLDER = '.superseded';
/** DATA_DIR/backups/ holds the gzipped database backups. */
export const BACKUP_FOLDER = 'backups';

export const BUNDLE_FILES = { events: 'events.csv.gz', positions: 'positions.csv.gz', game: 'game.json' } as const;

/** Backups are named by the time they were taken, so that names sort by time. */
const BACKUP_NAME = /^river-(\d{8}T\d{6}\d{3}Z)\.sqlite\.gz$/;

export function backupName(at: number): string {
  const stamp = new Date(at).toISOString().replace(/[-:]/g, '').replace('.', '');
  return `river-${stamp}.sqlite.gz`;
}

export function isBackupName(name: string): boolean {
  return BACKUP_NAME.test(name);
}

/** When a backup was taken, from its name. */
export function backupTime(name: string): number {
  const stamp = BACKUP_NAME.exec(name)?.[1];
  if (!stamp) throw new Error(`${name} is not a backup file name.`);
  const iso = `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}.${stamp.slice(15, 18)}Z`;
  return Date.parse(iso);
}

/** Game ids become folder names, so only plain ones are taken. */
export function safeGameId(gameId: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(gameId) && !gameId.includes('..');
}

export function bundleDir(dataDir: string, gameId: string): string {
  return join(dataDir, ARCHIVE_FOLDER, gameId);
}

/** The bucket object for a path relative to DATA_DIR (always with /), under GCS_PREFIX. */
export function objectName(prefix: string, relativePath: string): string {
  const clean = prefix.replace(/^\/+|\/+$/g, '');
  return clean ? `${clean}/${relativePath}` : relativePath;
}
