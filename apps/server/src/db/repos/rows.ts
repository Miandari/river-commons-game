// The events and positions tables: the engine's rows, written in batches by GameWriter (with the
// game's rows of the connections table).
import type { GameEvent, PositionRow } from '@river/engine';
import type { Sqlite } from '../sqlite.js';
import { connectionParams, INSERT_CONNECTION, type NewConnection } from './connections.js';

interface EventRow {
  game_id: string;
  round: number;
  tick: number;
  t: number;
  player_id: string;
  seat: number | null;
  event: GameEvent['event'];
  x: number | null;
  y: number | null;
  value: string | number | null;
  extra: string | null;
}

interface PositionDbRow {
  game_id: string;
  round: number;
  tick: number;
  t: number;
  player_id: string;
  seat: number;
  x: number;
  y: number;
  dir: PositionRow['dir'];
  alive: number;
  connected: number;
  health: number | null;
}

export class RowRepo {
  /** Writes events, positions and connection rows in one transaction. */
  readonly write: (events: readonly GameEvent[], positions: readonly PositionRow[], connections?: readonly NewConnection[]) => void;
  private readonly eventsStmt;
  private readonly positionsStmt;
  private readonly countStmt;

  constructor(db: Sqlite) {
    const event = db.prepare<unknown[]>(
      'INSERT INTO events (game_id, round, tick, t, player_id, seat, event, x, y, value, extra) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const position = db.prepare<unknown[]>(
      'INSERT INTO positions (game_id, round, tick, t, player_id, seat, x, y, dir, alive, connected, health) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const connection = db.prepare(INSERT_CONNECTION);
    this.write = db.transaction((events: readonly GameEvent[], positions: readonly PositionRow[], connections: readonly NewConnection[] = []) => {
      for (const e of events) {
        event.run(e.game_id, e.round, e.tick, e.t, e.player_id, e.seat, e.event, e.x, e.y, e.value, e.extra === null ? null : JSON.stringify(e.extra));
      }
      for (const p of positions) {
        position.run(p.game_id, p.round, p.tick, p.t, p.player_id, p.seat, p.x, p.y, p.dir, p.alive ? 1 : 0, p.connected ? 1 : 0, p.health);
      }
      for (const c of connections) connection.run(connectionParams(c));
    });
    this.eventsStmt = db.prepare<[string], EventRow>('SELECT game_id, round, tick, t, player_id, seat, event, x, y, value, extra FROM events WHERE game_id = ? ORDER BY id');
    this.positionsStmt = db.prepare<[string], PositionDbRow>('SELECT game_id, round, tick, t, player_id, seat, x, y, dir, alive, connected, health FROM positions WHERE game_id = ? ORDER BY id');
    this.countStmt = db
      .prepare<[string, string], number>('SELECT (SELECT COUNT(*) FROM events WHERE game_id = ?) + (SELECT COUNT(*) FROM positions WHERE game_id = ?)')
      .pluck();
  }

  /** A game's events as the engine made them, in order. */
  events(gameId: string): GameEvent[] {
    return this.eventsStmt.all(gameId).map((r) => ({ ...r, extra: r.extra === null ? null : (JSON.parse(r.extra) as Record<string, unknown>) }));
  }

  positions(gameId: string): PositionRow[] {
    return this.positionsStmt.all(gameId).map((r) => ({ ...r, alive: r.alive === 1, connected: r.connected === 1 }));
  }

  /** Events plus positions stored for a game. */
  count(gameId: string): number {
    return this.countStmt.get(gameId, gameId)!;
  }
}
