// The core tables (SPEC 12). Ids 1 to 99. Times are milliseconds since 1970 (server clock) unless
// a column says otherwise; JSON columns hold text; booleans are 0 or 1.
import type { Migration } from '../migrate.js';
import { studyVersionHash } from '../repos/studies.js';
import type { Sqlite } from '../sqlite.js';

const STEPS = `'consent', 'pre', 'instructions', 'quiz', 'practice', 'waiting', 'game', 'post', 'done'`;
const OUTCOMES = `'completed', 'no_group', 'dropped', 'failed_quiz', 'declined', 'device', 'interrupted'`;

const SCHEMA = `
CREATE TABLE studies (
  id              TEXT PRIMARY KEY,
  title           TEXT NOT NULL,
  platform        TEXT NOT NULL,
  config_json     TEXT NOT NULL,
  config_hash     TEXT NOT NULL,
  paused          INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
  first_loaded_at INTEGER NOT NULL,
  loaded_at       INTEGER NOT NULL
) STRICT;

CREATE TABLE conditions (
  id              TEXT PRIMARY KEY,
  label           TEXT NOT NULL,
  map_id          TEXT NOT NULL,
  settings_json   TEXT NOT NULL,
  settings_hash   TEXT NOT NULL,
  map_json        TEXT NOT NULL,
  first_loaded_at INTEGER NOT NULL,
  loaded_at       INTEGER NOT NULL
) STRICT;

CREATE TABLE games (
  id            TEXT PRIMARY KEY,
  study_id      TEXT NOT NULL REFERENCES studies (id),
  condition_id  TEXT NOT NULL REFERENCES conditions (id),
  room_id       TEXT,
  settings_json TEXT NOT NULL,
  settings_hash TEXT NOT NULL,
  map_json      TEXT NOT NULL,
  seed          INTEGER NOT NULL,
  code_version  TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('running', 'ended', 'interrupted')),
  created_at    INTEGER NOT NULL,
  ended_at      INTEGER,
  end_reason    TEXT,
  humans        INTEGER NOT NULL,
  bots          INTEGER NOT NULL,
  summary_json  TEXT
) STRICT;
CREATE INDEX games_study ON games (study_id, created_at);
CREATE INDEX games_status ON games (status);

-- Platform ids (participant_id, platform_ids_json) are kept in this table only.
CREATE TABLE sessions (
  id                   TEXT PRIMARY KEY,
  study_id             TEXT NOT NULL REFERENCES studies (id),
  platform             TEXT NOT NULL,
  participant_id       TEXT NOT NULL,
  platform_ids_json    TEXT NOT NULL,
  condition_id         TEXT NOT NULL REFERENCES conditions (id),
  step                 TEXT NOT NULL CHECK (step IN (${STEPS})),
  step_at              INTEGER NOT NULL,
  outcome              TEXT CHECK (outcome IS NULL OR outcome IN (${OUTCOMES})),
  ended_at             INTEGER,
  tab                  TEXT NOT NULL,
  device_json          TEXT NOT NULL,
  device_problems_json TEXT NOT NULL,
  quiz_attempts        INTEGER NOT NULL DEFAULT 0,
  quiz_feedback_json   TEXT,
  queue_arrived_at     INTEGER,
  game_id              TEXT REFERENCES games (id),
  game_room_id         TEXT,
  seat                 INTEGER,
  player_id            TEXT,
  opens                INTEGER NOT NULL DEFAULT 1,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL,
  UNIQUE (study_id, platform, participant_id),
  CHECK ((step = 'done') = (outcome IS NOT NULL))
) STRICT;
CREATE INDEX sessions_condition ON sessions (study_id, condition_id);
CREATE INDEX sessions_step ON sessions (step);
CREATE INDEX sessions_game ON sessions (game_id);

-- Session tokens, as SHA-256 hashes. A session gets one per browser that opened it.
CREATE TABLE session_tokens (
  token_hash TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions (id),
  issued_at  INTEGER NOT NULL
) STRICT;
CREATE INDEX session_tokens_session ON session_tokens (session_id);

-- One row each time a step ends (and each quiz attempt). shown_at and done_at are the browser's clock.
CREATE TABLE steps (
  id         INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions (id),
  step       TEXT NOT NULL CHECK (step IN (${STEPS})),
  result     TEXT,
  shown_at   REAL,
  done_at    REAL,
  server_at  INTEGER NOT NULL,
  data_json  TEXT
) STRICT;
CREATE INDEX steps_session ON steps (session_id, id);

CREATE TABLE answers (
  id               INTEGER PRIMARY KEY,
  session_id       TEXT NOT NULL REFERENCES sessions (id),
  part             TEXT NOT NULL CHECK (part IN ('pre', 'post')),
  question_id      TEXT NOT NULL,
  value_json       TEXT,
  attention_passed INTEGER CHECK (attention_passed IS NULL OR attention_passed IN (0, 1)),
  answered_at      INTEGER NOT NULL,
  UNIQUE (session_id, part, question_id)
) STRICT;

CREATE TABLE players (
  game_id           TEXT NOT NULL REFERENCES games (id),
  seat              INTEGER NOT NULL,
  player_id         TEXT NOT NULL UNIQUE,
  session_id        TEXT REFERENCES sessions (id),
  is_bot            INTEGER NOT NULL CHECK (is_bot IN (0, 1)),
  policy            TEXT,
  letter            TEXT NOT NULL,
  score             REAL,
  total             REAL,
  rounds_json       TEXT,
  eaten             INTEGER,
  cleaned           INTEGER,
  alive_at_end      INTEGER CHECK (alive_at_end IS NULL OR alive_at_end IN (0, 1)),
  out_round         INTEGER,
  out_t             REAL,
  PRIMARY KEY (game_id, seat)
) STRICT;
CREATE INDEX players_session ON players (session_id);

-- SPEC 5, plus seat. value keeps its type (a direction, a health number, a player id).
CREATE TABLE events (
  id        INTEGER PRIMARY KEY,
  game_id   TEXT NOT NULL REFERENCES games (id),
  round     INTEGER NOT NULL,
  tick      INTEGER NOT NULL,
  t         REAL NOT NULL,
  player_id TEXT NOT NULL,
  seat      INTEGER,
  event     TEXT NOT NULL,
  x         REAL,
  y         REAL,
  value     ANY,
  extra     TEXT
) STRICT;
CREATE INDEX events_game ON events (game_id, id);

CREATE TABLE positions (
  id        INTEGER PRIMARY KEY,
  game_id   TEXT NOT NULL REFERENCES games (id),
  round     INTEGER NOT NULL,
  tick      INTEGER NOT NULL,
  t         REAL NOT NULL,
  player_id TEXT NOT NULL,
  seat      INTEGER NOT NULL,
  x         REAL NOT NULL,
  y         REAL NOT NULL,
  dir       TEXT NOT NULL,
  alive     INTEGER NOT NULL,
  connected INTEGER NOT NULL,
  health    REAL
) STRICT;
CREATE INDEX positions_game ON positions (game_id, id);

-- Connection changes and other moments outside the game's events: page opens, tab takeovers,
-- queue and game connections, pings. place is http, queue or game.
CREATE TABLE connections (
  id          INTEGER PRIMARY KEY,
  session_id  TEXT REFERENCES sessions (id),
  game_id     TEXT REFERENCES games (id),
  place       TEXT NOT NULL CHECK (place IN ('http', 'queue', 'game')),
  kind        TEXT NOT NULL,
  at          INTEGER NOT NULL,
  detail_json TEXT
) STRICT;
CREATE INDEX connections_session ON connections (session_id, id);
CREATE INDEX connections_game ON connections (game_id, id);
`;

export const CORE_MIGRATIONS: readonly Migration[] = [
  { id: 1, name: 'core tables', up: SCHEMA },
  // Why a session ended, where its outcome alone does not say: for no_group, left, timed_out or
  // released (NO_GROUP_REASONS in @river/shared). Null for every other outcome and for older rows.
  { id: 2, name: 'session outcome reason', up: 'ALTER TABLE sessions ADD COLUMN outcome_reason TEXT' },
  // A computer player's full settings (the engine's BotConfig: policy, hungerBelow, params), so a
  // game with a player the queue added (waiting.fillBot) replays from the database alone. Null for
  // people and for rows saved before.
  { id: 3, name: 'player bot settings', up: 'ALTER TABLE players ADD COLUMN bot_json TEXT' },
  // Why the server stopped a game it could not finish: crash (found running at the next start),
  // drain (a shutdown's wait ran out), tick_error (an error in the game loop) or room_closed (the
  // room closed before the end). Null for games that ended and for games stopped before.
  {
    id: 4,
    name: 'game interrupt reason',
    up: "ALTER TABLE games ADD COLUMN interrupt_reason TEXT CHECK (interrupt_reason IN ('crash', 'drain', 'tick_error', 'room_closed'))",
  },
  // Every version of a study file the server ran, with its consent text, and the version each
  // session started on (sessions.study_hash), so that its bonus rate, codes, questions and
  // consent are read as the participant saw them, after the file changes too.
  { id: 5, name: 'study versions', up: studyVersions },
];

function studyVersions(sqlite: Sqlite): void {
  sqlite.exec(`
    CREATE TABLE study_versions (
      study_id      TEXT NOT NULL REFERENCES studies (id),
      hash          TEXT NOT NULL,
      config_json   TEXT NOT NULL,
      config_hash   TEXT NOT NULL,
      consent_hash  TEXT,
      consent_text  TEXT,
      first_seen_at INTEGER NOT NULL,
      PRIMARY KEY (study_id, hash)
    ) STRICT;
    ALTER TABLE sessions ADD COLUMN study_hash TEXT;
  `);
  // Sessions saved before versions were kept get the study as it was last saved, with its consent
  // text unknown. That is a best guess: the file may have changed during those sessions, and
  // nothing kept the earlier versions.
  const studies = sqlite.prepare<[], { id: string; config_json: string; config_hash: string; loaded_at: number }>('SELECT id, config_json, config_hash, loaded_at FROM studies').all();
  const addVersion = sqlite.prepare(
    'INSERT INTO study_versions (study_id, hash, config_json, config_hash, consent_hash, consent_text, first_seen_at) VALUES (?, ?, ?, ?, NULL, NULL, ?)',
  );
  const backfill = sqlite.prepare('UPDATE sessions SET study_hash = ? WHERE study_id = ? AND study_hash IS NULL');
  for (const study of studies) {
    const hash = studyVersionHash(study.config_hash, null);
    if (backfill.run(hash, study.id).changes > 0) addVersion.run(study.id, hash, study.config_json, study.config_hash, study.loaded_at);
  }
}
