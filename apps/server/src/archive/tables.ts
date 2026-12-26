// The archives and uploads tables (migration 200). Every change made here is counted, so the
// backups can tell whether anything but this bookkeeping changed since the last backup.
import { hasTable, type Sqlite } from '../db/index.js';

export type UploadKind = 'archive' | 'backup';
/** conflict: the bucket already held an object of that name that this server did not write (migration 201). */
export type UploadStatus = 'pending' | 'done' | 'missing' | 'conflict';

export interface ArchiveRecord {
  gameId: string;
  /** Relative to DATA_DIR. */
  dir: string;
  events: number;
  positions: number;
  bytes: number;
  writtenAt: number;
}

export interface NewUpload {
  bucket: string;
  object: string;
  /** Relative to DATA_DIR. */
  file: string;
  kind: UploadKind;
  gameId: string | null;
}

export interface UploadRecord extends NewUpload {
  id: number;
  status: UploadStatus;
  attempts: number;
  nextAt: number;
  lastError: string | null;
  createdAt: number;
  doneAt: number | null;
}

export interface UploadCounts {
  pending: number;
  failing: number;
  done: number;
  missing: number;
  /** Files the bucket already held another object for: they have no off-site copy. */
  conflicts: number;
  lastError: string | null;
}

interface UploadRow {
  id: number;
  bucket: string;
  object: string;
  file: string;
  kind: UploadKind;
  game_id: string | null;
  status: UploadStatus;
  attempts: number;
  next_at: number;
  last_error: string | null;
  created_at: number;
  done_at: number | null;
}

interface ArchiveRow {
  game_id: string;
  dir: string;
  events: number;
  positions: number;
  bytes: number;
  written_at: number;
}

export class ArchiveTables {
  /** Rows this class has changed since the connection was opened. */
  private own = 0;
  private readonly sqlite: Sqlite;
  private readonly archiveStmt;
  private readonly addArchiveStmt;
  private readonly unarchivedStmt;
  private readonly archivedIdsStmt;
  private readonly addUploadStmt;
  private readonly dueStmt;
  private readonly nextAtStmt;
  private readonly doneStmt;
  private readonly retryStmt;
  private readonly missingStmt;
  private readonly conflictStmt;
  private readonly forGameStmt;
  private readonly countsStmt;
  private readonly lastErrorStmt;
  private readonly archivedCountStmt;
  private readonly changesStmt;

  constructor(sqlite: Sqlite) {
    this.sqlite = sqlite;
    this.archiveStmt = sqlite.prepare<[string], ArchiveRow>('SELECT * FROM archives WHERE game_id = ?');
    this.addArchiveStmt = sqlite.prepare(`
      INSERT INTO archives (game_id, dir, events, positions, bytes, written_at) VALUES (@gameId, @dir, @events, @positions, @bytes, @writtenAt)
      ON CONFLICT (game_id) DO UPDATE SET dir = excluded.dir, events = excluded.events, positions = excluded.positions,
        bytes = excluded.bytes, written_at = excluded.written_at`);
    // On the play site, a pruned game has no rows and no bundle on purpose: it is never archived again.
    const pruned = hasTable(sqlite, 'play_games') ? ' AND id NOT IN (SELECT game_id FROM play_games WHERE pruned_at IS NOT NULL)' : '';
    this.unarchivedStmt = sqlite
      .prepare<[], string>(`SELECT id FROM games WHERE status != 'running' AND id NOT IN (SELECT game_id FROM archives)${pruned} ORDER BY created_at, id`)
      .pluck();
    this.archivedIdsStmt = sqlite.prepare<[], string>('SELECT game_id FROM archives ORDER BY written_at, game_id').pluck();
    // Asking again for an object that is already done changes nothing; one that went missing is tried again.
    this.addUploadStmt = sqlite.prepare(`
      INSERT INTO uploads (bucket, object, file, kind, game_id, status, next_at, created_at)
      VALUES (@bucket, @object, @file, @kind, @gameId, 'pending', @at, @at)
      ON CONFLICT (bucket, object) DO UPDATE SET file = excluded.file, status = 'pending', attempts = 0, next_at = excluded.next_at, last_error = NULL
      WHERE uploads.status = 'missing'`);
    this.dueStmt = sqlite.prepare<[string, number], UploadRow>(
      `SELECT * FROM uploads WHERE status = 'pending' AND bucket = ? AND next_at <= ? ORDER BY next_at, id LIMIT 1`,
    );
    this.nextAtStmt = sqlite.prepare<[string], number | null>(`SELECT MIN(next_at) FROM uploads WHERE status = 'pending' AND bucket = ?`).pluck();
    this.doneStmt = sqlite.prepare<[number, number]>(`UPDATE uploads SET status = 'done', attempts = attempts + 1, done_at = ?, last_error = NULL WHERE id = ?`);
    this.retryStmt = sqlite.prepare<[number, string, number]>('UPDATE uploads SET attempts = attempts + 1, next_at = ?, last_error = ? WHERE id = ?');
    this.missingStmt = sqlite.prepare<[number, number]>(`UPDATE uploads SET status = 'missing', done_at = ?, last_error = 'the file was gone' WHERE id = ?`);
    this.conflictStmt = sqlite.prepare<[number, number]>(
      `UPDATE uploads SET status = 'conflict', attempts = attempts + 1, done_at = ?, last_error = 'the bucket already held another object of this name' WHERE id = ?`,
    );
    this.forGameStmt = sqlite.prepare<[string], UploadRow>('SELECT * FROM uploads WHERE game_id = ? ORDER BY id');
    this.countsStmt = sqlite.prepare<[string], { pending: number; failing: number; done: number; missing: number; conflicts: number }>(`
      SELECT COALESCE(SUM(status = 'pending'), 0) AS pending, COALESCE(SUM(status = 'pending' AND attempts > 0), 0) AS failing,
        COALESCE(SUM(status = 'done'), 0) AS done, COALESCE(SUM(status = 'missing'), 0) AS missing,
        COALESCE(SUM(status = 'conflict'), 0) AS conflicts
      FROM uploads WHERE bucket = ?`);
    this.lastErrorStmt = sqlite
      .prepare<[string], string>(`SELECT last_error FROM uploads WHERE status = 'pending' AND bucket = ? AND last_error IS NOT NULL ORDER BY next_at DESC LIMIT 1`)
      .pluck();
    this.archivedCountStmt = sqlite.prepare<[], number>('SELECT COUNT(*) FROM archives').pluck();
    this.changesStmt = sqlite.prepare<[], number>('SELECT total_changes()').pluck();
  }

  /** False once the database is closed (at shutdown). */
  get open(): boolean {
    return this.sqlite.open;
  }

  archive(gameId: string): ArchiveRecord | undefined {
    const row = this.archiveStmt.get(gameId);
    return row && { gameId: row.game_id, dir: row.dir, events: row.events, positions: row.positions, bytes: row.bytes, writtenAt: row.written_at };
  }

  /** Records a written bundle and asks for its files to be uploaded, in one transaction. */
  addArchive(record: ArchiveRecord, uploads: readonly NewUpload[], at: number): void {
    this.sqlite.transaction(() => {
      this.count(this.addArchiveStmt.run(record));
      for (const upload of uploads) this.addUpload(upload, at);
    })();
  }

  /** Games that are over but have no bundle yet, oldest first. */
  unarchivedGames(): string[] {
    return this.unarchivedStmt.all();
  }

  archivedGames(): string[] {
    return this.archivedIdsStmt.all();
  }

  archivedCount(): number {
    return this.archivedCountStmt.get()!;
  }

  addUpload(upload: NewUpload, at: number): void {
    this.count(this.addUploadStmt.run({ ...upload, at }));
  }

  /** The pending upload for `bucket` that is due first, if one is due by `now`. */
  nextDue(bucket: string, now: number): UploadRecord | undefined {
    const row = this.dueStmt.get(bucket, now);
    return row && toUpload(row);
  }

  /** When the next pending upload for `bucket` is due, or null when none is pending. */
  nextAt(bucket: string): number | null {
    return this.nextAtStmt.get(bucket) ?? null;
  }

  uploaded(id: number, at: number): void {
    this.count(this.doneStmt.run(at, id));
  }

  failed(id: number, retryAt: number, error: string): void {
    this.count(this.retryStmt.run(retryAt, error, id));
  }

  missing(id: number, at: number): void {
    this.count(this.missingStmt.run(at, id));
  }

  conflict(id: number, at: number): void {
    this.count(this.conflictStmt.run(at, id));
  }

  uploadsFor(gameId: string): UploadRecord[] {
    return this.forGameStmt.all(gameId).map(toUpload);
  }

  counts(bucket: string): UploadCounts {
    return { ...this.countsStmt.get(bucket)!, lastError: this.lastErrorStmt.get(bucket) ?? null };
  }

  /** Changes made on this connection by everything but this class. */
  otherChanges(): number {
    return this.changesStmt.get()! - this.own;
  }

  private count(result: { changes: number }): void {
    this.own += result.changes;
  }
}

function toUpload(row: UploadRow): UploadRecord {
  return {
    id: row.id,
    bucket: row.bucket,
    object: row.object,
    file: row.file,
    kind: row.kind,
    gameId: row.game_id,
    status: row.status,
    attempts: row.attempts,
    nextAt: row.next_at,
    lastError: row.last_error,
    createdAt: row.created_at,
    doneAt: row.done_at,
  };
}
