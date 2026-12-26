// Reads a browser's server database (read only), to check what the server saw: which key presses
// reached the engine, when the tab was hidden, when the connection dropped and came back.
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { dataDir, playDataDir, type BrowserName } from './servers.js';

export interface SessionRow {
  id: string;
  step: string;
  outcome: string | null;
  outcome_reason: string | null;
  game_id: string | null;
  seat: number | null;
}

export interface EventRow {
  tick: number;
  round: number;
  event: string;
  value: unknown;
  extra: string | null;
}

export interface ConnectionRow {
  place: string;
  kind: string;
  at: number;
  detail_json: string | null;
}

/** The browser's research server, or its play site. */
export type Site = 'research' | 'play';

function open(browser: BrowserName, site: Site): Database.Database {
  return new Database(join(site === 'play' ? playDataDir(browser) : dataDir(browser), 'river.sqlite'), { readonly: true, fileMustExist: true });
}

function withDb<T>(browser: BrowserName, read: (db: Database.Database) => T, site: Site = 'research'): T {
  const db = open(browser, site);
  try {
    return read(db);
  } finally {
    db.close();
  }
}

export function sessionRow(browser: BrowserName, sessionId: string): SessionRow | undefined {
  return withDb(browser, (db) => db.prepare('SELECT id, step, outcome, outcome_reason, game_id, seat FROM sessions WHERE id = ?').get(sessionId) as SessionRow | undefined);
}

/** The game's events for one seat, in the order they were written. */
export function seatEvents(browser: BrowserName, gameId: string, seat: number, kinds: readonly string[], site: Site = 'research'): EventRow[] {
  return withDb(
    browser,
    (db) => {
      const marks = kinds.map(() => '?').join(', ');
      return db.prepare(`SELECT tick, round, event, value, extra FROM events WHERE game_id = ? AND seat = ? AND event IN (${marks}) ORDER BY rowid`).all(gameId, seat, ...kinds) as EventRow[];
    },
    site,
  );
}

/** The play site's newest game, or null before the first. */
export function latestPlayGame(browser: BrowserName): string | null {
  return withDb(browser, (db) => (db.prepare('SELECT id FROM games ORDER BY created_at DESC LIMIT 1').get() as { id: string } | undefined)?.id ?? null, 'play');
}

export function connections(browser: BrowserName, sessionId: string): ConnectionRow[] {
  return withDb(browser, (db) => db.prepare('SELECT place, kind, at, detail_json FROM connections WHERE session_id = ? ORDER BY rowid').all(sessionId) as ConnectionRow[]);
}
