// Migrations owned by the data part of the server (archive, backups, export, admin). Ids 200 to 299.
import type { Migration } from '../migrate.js';

const ARCHIVE_TABLES = `
-- One row per game whose bundle (events.csv.gz, positions.csv.gz, game.json) is written in
-- DATA_DIR/archive/<game_id>/. dir is relative to DATA_DIR.
CREATE TABLE archives (
  game_id    TEXT PRIMARY KEY REFERENCES games (id),
  dir        TEXT NOT NULL,
  events     INTEGER NOT NULL,
  positions  INTEGER NOT NULL,
  bytes      INTEGER NOT NULL,
  written_at INTEGER NOT NULL
) STRICT;

-- Files to copy to the bucket, kept until they are there, so a restart or a network failure loses
-- nothing. file is relative to DATA_DIR; object is the name in the bucket (GCS_PREFIX included).
-- missing: the local file was gone before it could be sent (an old backup removed by rotation).
CREATE TABLE uploads (
  id         INTEGER PRIMARY KEY,
  bucket     TEXT NOT NULL,
  object     TEXT NOT NULL,
  file       TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('archive', 'backup')),
  game_id    TEXT REFERENCES games (id),
  status     TEXT NOT NULL CHECK (status IN ('pending', 'done', 'missing')),
  attempts   INTEGER NOT NULL DEFAULT 0,
  next_at    INTEGER NOT NULL,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  done_at    INTEGER,
  UNIQUE (bucket, object)
) STRICT;
CREATE INDEX uploads_due ON uploads (status, bucket, next_at);
CREATE INDEX uploads_game ON uploads (game_id);
`;

// An upload whose object the bucket already held from another file (a game numbered again after a
// restore, another DATA_DIR on the same prefix) is marked conflict instead of done. SQLite cannot
// change a CHECK constraint, so the table is made again with the same rows.
const UPLOAD_CONFLICTS = `
CREATE TABLE uploads_new (
  id         INTEGER PRIMARY KEY,
  bucket     TEXT NOT NULL,
  object     TEXT NOT NULL,
  file       TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('archive', 'backup')),
  game_id    TEXT REFERENCES games (id),
  status     TEXT NOT NULL CHECK (status IN ('pending', 'done', 'missing', 'conflict')),
  attempts   INTEGER NOT NULL DEFAULT 0,
  next_at    INTEGER NOT NULL,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  done_at    INTEGER,
  UNIQUE (bucket, object)
) STRICT;
INSERT INTO uploads_new SELECT id, bucket, object, file, kind, game_id, status, attempts, next_at, last_error, created_at, done_at FROM uploads;
DROP TABLE uploads;
ALTER TABLE uploads_new RENAME TO uploads;
CREATE INDEX uploads_due ON uploads (status, bucket, next_at);
CREATE INDEX uploads_game ON uploads (game_id);
`;

export const DATA_MIGRATIONS: readonly Migration[] = [
  { id: 200, name: 'archives and uploads', up: ARCHIVE_TABLES },
  { id: 201, name: 'upload conflicts', up: UPLOAD_CONFLICTS },
];
