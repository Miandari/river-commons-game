// Migrations owned by the play site (docs/PLAY.md section 6). Ids 300 to 399, applied only by a
// server started with SITE=play: the research database never gets these tables.
import type { Migration } from '../migrate.js';

const PLAY_TABLES = `
-- An anonymous visitor: the browser keeps the token; only its SHA-256 is here.
CREATE TABLE play_visitors (
  id         TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  seen_at    INTEGER NOT NULL
) STRICT;
CREATE INDEX play_visitors_seen ON play_visitors (seen_at);

-- What a play game was: solo or with friends, its rules, the group, and how it ended early.
-- lobby_id is the lobby's random id, never its code. pruned_at: when its full record was removed.
CREATE TABLE play_games (
  game_id     TEXT PRIMARY KEY REFERENCES games (id),
  mode        TEXT NOT NULL CHECK (mode IN ('solo', 'friends')),
  rules       TEXT NOT NULL,
  preset      TEXT,
  fill        TEXT,
  lobby_id    TEXT NOT NULL,
  people      INTEGER NOT NULL,
  computers   INTEGER NOT NULL,
  ended_early TEXT CHECK (ended_early IS NULL OR ended_early IN ('abandoned', 'left')),
  pruned_at   INTEGER
) STRICT;

-- Who sat where: a person's visitor (null once the visitor row is gone) or a computer player's kind.
CREATE TABLE play_seats (
  game_id    TEXT NOT NULL REFERENCES games (id),
  seat       INTEGER NOT NULL,
  visitor_id TEXT REFERENCES play_visitors (id) ON DELETE SET NULL,
  kind       TEXT,
  PRIMARY KEY (game_id, seat)
) STRICT;
CREATE INDEX play_seats_visitor ON play_seats (visitor_id);

-- Games by UTC day, kept for good, so the counts outlive pruning.
CREATE TABLE play_daily (
  day       TEXT PRIMARY KEY,
  games     INTEGER NOT NULL DEFAULT 0,
  solo      INTEGER NOT NULL DEFAULT 0,
  friends   INTEGER NOT NULL DEFAULT 0,
  people    INTEGER NOT NULL DEFAULT 0,
  computers INTEGER NOT NULL DEFAULT 0,
  abandoned INTEGER NOT NULL DEFAULT 0,
  "left"    INTEGER NOT NULL DEFAULT 0
) STRICT;
`;

export const PLAY_MIGRATIONS: readonly Migration[] = [{ id: 300, name: 'play site tables', up: PLAY_TABLES }];
