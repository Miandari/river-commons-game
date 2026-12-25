// Reads the server's database (DATA_DIR/river.sqlite) read-only, so tests can check the rows the
// server wrote. Each call opens and closes its own connection, so it works across restarts.
import Database from 'better-sqlite3';
import { join } from 'node:path';

export interface SessionRow {
  id: string;
  study_id: string;
  platform: string;
  participant_id: string;
  platform_ids_json: string;
  condition_id: string;
  step: string;
  outcome: string | null;
  outcome_reason: string | null;
  ended_at: number | null;
  tab: string | null;
  device_json: string | null;
  device_problems_json: string | null;
  quiz_attempts: number;
  queue_arrived_at: number | null;
  game_id: string | null;
  game_room_id: string | null;
  seat: number | null;
  player_id: string | null;
  opens: number;
}

export interface StepRow {
  session_id: string;
  step: string;
  result: string;
  data_json: string | null;
  server_at: number;
}

export interface ConnectionRow {
  session_id: string;
  game_id: string | null;
  place: string;
  kind: string;
  at: number;
  detail_json: string | null;
}

export interface GameRow {
  id: string;
  study_id: string;
  condition_id: string;
  status: string;
  end_reason: string | null;
  humans: number;
  bots: number;
  seed: number;
  settings_hash: string;
}

export interface PlayerRow {
  game_id: string;
  seat: number;
  player_id: string;
  session_id: string | null;
  is_bot: number;
  policy: string | null;
  letter: string;
  score: number | null;
  total: number | null;
}

export interface AnswerRow {
  session_id: string;
  part: string;
  question_id: string;
  value_json: string | null;
}

/** Runs `read` on a read-only connection to the database in `dataDir`. */
export function readDb<T>(dataDir: string, read: (db: Database.Database) => T): T {
  const db = new Database(join(dataDir, 'river.sqlite'), { readonly: true, fileMustExist: true });
  try {
    db.pragma('busy_timeout = 5000');
    return read(db);
  } finally {
    db.close();
  }
}

export function sessionOf(dataDir: string, studyId: string, participantId: string): SessionRow | undefined {
  return readDb(dataDir, (db) => db.prepare('SELECT * FROM sessions WHERE study_id = ? AND participant_id = ?').get(studyId, participantId) as SessionRow | undefined);
}

export function sessionsOf(dataDir: string, studyId: string): SessionRow[] {
  return readDb(dataDir, (db) => db.prepare('SELECT * FROM sessions WHERE study_id = ? ORDER BY created_at').all(studyId) as SessionRow[]);
}

export function stepsOf(dataDir: string, sessionId: string): StepRow[] {
  return readDb(dataDir, (db) => db.prepare('SELECT * FROM steps WHERE session_id = ? ORDER BY id').all(sessionId) as StepRow[]);
}

export function connectionsOf(dataDir: string, sessionId: string): ConnectionRow[] {
  return readDb(dataDir, (db) => db.prepare('SELECT * FROM connections WHERE session_id = ? ORDER BY id').all(sessionId) as ConnectionRow[]);
}

export function answersOf(dataDir: string, sessionId: string): AnswerRow[] {
  return readDb(dataDir, (db) => db.prepare('SELECT * FROM answers WHERE session_id = ? ORDER BY part, question_id').all(sessionId) as AnswerRow[]);
}

export function gameOf(dataDir: string, gameId: string): GameRow | undefined {
  return readDb(dataDir, (db) => db.prepare('SELECT * FROM games WHERE id = ?').get(gameId) as GameRow | undefined);
}

export function gamesOf(dataDir: string, studyId: string): GameRow[] {
  return readDb(dataDir, (db) => db.prepare('SELECT * FROM games WHERE study_id = ? ORDER BY created_at').all(studyId) as GameRow[]);
}

export function playersOf(dataDir: string, gameId: string): PlayerRow[] {
  return readDb(dataDir, (db) => db.prepare('SELECT * FROM players WHERE game_id = ? ORDER BY seat').all(gameId) as PlayerRow[]);
}

/** Events of one player in a game, by kind (join, disconnect, reconnect...). */
export function eventKindsOf(dataDir: string, gameId: string, playerId: string): string[] {
  return readDb(dataDir, (db) =>
    (db.prepare('SELECT event FROM events WHERE game_id = ? AND player_id = ? ORDER BY rowid').all(gameId, playerId) as Array<{ event: string }>).map((r) => r.event),
  );
}

export interface EventRow {
  round: number;
  tick: number;
  player_id: string;
  event: string;
}

/** Every event of a game, in order. */
export function eventsOf(dataDir: string, gameId: string): EventRow[] {
  return readDb(dataDir, (db) => db.prepare('SELECT round, tick, player_id, event FROM events WHERE game_id = ? ORDER BY id').all(gameId) as EventRow[]);
}

/** Counts of events and positions saved for a game. */
export function rowCounts(dataDir: string, gameId: string): { events: number; positions: number } {
  return readDb(dataDir, (db) => ({
    events: (db.prepare('SELECT COUNT(*) AS n FROM events WHERE game_id = ?').get(gameId) as { n: number }).n,
    positions: (db.prepare('SELECT COUNT(*) AS n FROM positions WHERE game_id = ?').get(gameId) as { n: number }).n,
  }));
}

/** Polls `read` until it returns something other than undefined, null or false. */
export async function eventually<T>(what: string, read: () => T | undefined | null | false, timeoutMs = 30_000): Promise<T> {
  const until = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < until) {
    try {
      const value = read();
      if (value !== undefined && value !== null && value !== false) return value;
    } catch (error) {
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Gave up after ${timeoutMs / 1000} s waiting for ${what}${last ? ` (last error: ${String(last)})` : ''}`);
}
