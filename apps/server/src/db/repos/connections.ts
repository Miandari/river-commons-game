// The connections table: page opens, tab takeovers, queue and game connections, pings.
import { toJson } from '../json.js';
import type { Sqlite } from '../sqlite.js';

export type ConnectionPlace = 'http' | 'queue' | 'game';

/**
 * Kinds used so far: open, takeover, device (http); connect, disconnect, reconnect, leave,
 * tab_hidden, tab_visible, ping (queue and game). The rooms may add others.
 */
export interface NewConnection {
  sessionId: string | null;
  gameId: string | null;
  place: ConnectionPlace;
  kind: string;
  at: number;
  detail?: Record<string, unknown> | null;
}

export interface ConnectionRecord extends Required<NewConnection> {
  id: number;
}

interface ConnectionRow {
  id: number;
  session_id: string | null;
  game_id: string | null;
  place: ConnectionPlace;
  kind: string;
  at: number;
  detail_json: string | null;
}

/** The insert, shared with the game writer, which adds a game's connection rows in its own transaction. */
export const INSERT_CONNECTION = `
  INSERT INTO connections (session_id, game_id, place, kind, at, detail_json)
  VALUES (@session_id, @game_id, @place, @kind, @at, @detail_json)`;

export function connectionParams(c: NewConnection): Record<string, unknown> {
  return { session_id: c.sessionId, game_id: c.gameId, place: c.place, kind: c.kind, at: c.at, detail_json: toJson(c.detail) };
}

export class ConnectionRepo {
  private readonly addStmt;
  private readonly forSessionStmt;
  private readonly lastAtStmt;

  constructor(db: Sqlite) {
    this.addStmt = db.prepare(INSERT_CONNECTION);
    // In the order they happened: a game's rows are written with its events, up to a second later.
    this.forSessionStmt = db.prepare<[string], ConnectionRow>('SELECT * FROM connections WHERE session_id = ? ORDER BY at, id');
    this.lastAtStmt = db.prepare<[string], number | null>('SELECT MAX(at) FROM connections WHERE game_id = ?').pluck();
  }

  /** Writes one row now. A running game's rows go through its writer instead (GameWriter.addConnection). */
  add(c: NewConnection): void {
    this.addStmt.run(connectionParams(c));
  }

  /** The time of a game's newest row, or null when it has none. */
  lastAtForGame(gameId: string): number | null {
    return this.lastAtStmt.get(gameId) ?? null;
  }

  forSession(sessionId: string): ConnectionRecord[] {
    return this.forSessionStmt.all(sessionId).map((r) => ({
      id: r.id,
      sessionId: r.session_id,
      gameId: r.game_id,
      place: r.place,
      kind: r.kind,
      at: r.at,
      detail: r.detail_json === null ? null : (JSON.parse(r.detail_json) as Record<string, unknown>),
    }));
  }
}
