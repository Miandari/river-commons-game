// The play site's tables (src/db/migrations/play.ts): its visitors, what each play game was, who
// sat where, and the games by day. Nothing personal: no names, no addresses.
import type { PlayMode } from '@river/shared';
import type { Sqlite } from '../db/index.js';

export interface PlayVisitorRecord {
  id: string;
  tokenHash: string;
  createdAt: number;
  seenAt: number;
}

export type EndedEarly = 'abandoned' | 'left';

export interface PlayGameRecord {
  gameId: string;
  mode: PlayMode;
  rules: string;
  preset: string | null;
  fill: string | null;
  lobbyId: string;
  people: number;
  computers: number;
  endedEarly: EndedEarly | null;
  prunedAt: number | null;
}

export interface PlaySeatRecord {
  gameId: string;
  seat: number;
  visitorId: string | null;
  kind: string | null;
}

interface GameRow {
  game_id: string;
  mode: PlayMode;
  rules: string;
  preset: string | null;
  fill: string | null;
  lobby_id: string;
  people: number;
  computers: number;
  ended_early: EndedEarly | null;
  pruned_at: number | null;
}

/** The UTC day of a time, as play_daily keys it: 2026-12-25. */
export function utcDay(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}

export class PlayTables {
  private readonly s;

  constructor(readonly sqlite: Sqlite) {
    this.s = {
      addVisitor: sqlite.prepare<[string, string, number, number]>('INSERT INTO play_visitors (id, token_hash, created_at, seen_at) VALUES (?, ?, ?, ?)'),
      visitorByHash: sqlite.prepare<[string], { id: string; token_hash: string; created_at: number; seen_at: number }>('SELECT * FROM play_visitors WHERE token_hash = ?'),
      seen: sqlite.prepare<[number, string]>('UPDATE play_visitors SET seen_at = ? WHERE id = ?'),
      forgetVisitors: sqlite.prepare<[number]>('DELETE FROM play_visitors WHERE seen_at < ?'),
      addGame: sqlite.prepare(`
        INSERT INTO play_games (game_id, mode, rules, preset, fill, lobby_id, people, computers)
        VALUES (@gameId, @mode, @rules, @preset, @fill, @lobbyId, @people, @computers)`),
      addSeat: sqlite.prepare<[string, number, string | null, string | null]>('INSERT INTO play_seats (game_id, seat, visitor_id, kind) VALUES (?, ?, ?, ?)'),
      endedEarly: sqlite.prepare<[EndedEarly, string]>('UPDATE play_games SET ended_early = ? WHERE game_id = ? AND ended_early IS NULL'),
      game: sqlite.prepare<[string], GameRow>('SELECT * FROM play_games WHERE game_id = ?'),
      growthSkips: sqlite
        .prepare<[string], number>("SELECT COUNT(DISTINCT round * 1000000 + tick) FROM events WHERE game_id = ? AND event = 'spawn_skipped' AND value = 'growth_rule'")
        .pluck(),
      seats: sqlite.prepare<[string], { game_id: string; seat: number; visitor_id: string | null; kind: string | null }>('SELECT * FROM play_seats WHERE game_id = ? ORDER BY seat'),
      daily: sqlite.prepare(`
        INSERT INTO play_daily (day, games, solo, friends, people, computers, abandoned, "left")
        VALUES (@day, 1, @solo, @friends, @people, @computers, @abandoned, @left)
        ON CONFLICT (day) DO UPDATE SET games = games + 1, solo = solo + excluded.solo, friends = friends + excluded.friends,
          people = people + excluded.people, computers = computers + excluded.computers,
          abandoned = abandoned + excluded.abandoned, "left" = "left" + excluded."left"`),
    };
  }

  addVisitor(id: string, tokenHash: string, at: number): void {
    this.s.addVisitor.run(id, tokenHash, at, at);
  }

  visitorByHash(tokenHash: string): PlayVisitorRecord | undefined {
    const row = this.s.visitorByHash.get(tokenHash);
    return row && { id: row.id, tokenHash: row.token_hash, createdAt: row.created_at, seenAt: row.seen_at };
  }

  seen(visitorId: string, at: number): void {
    this.s.seen.run(at, visitorId);
  }

  /** Deletes visitors not seen since `before`; their seats keep the game with visitor_id null. Returns how many. */
  forgetVisitors(before: number): number {
    return this.s.forgetVisitors.run(before).changes;
  }

  /** What a play game is and who sat where, in one transaction, right after its launch. */
  addGame(game: Omit<PlayGameRecord, 'endedEarly' | 'prunedAt'>, seats: readonly Omit<PlaySeatRecord, 'gameId'>[]): void {
    this.sqlite.transaction(() => {
      this.s.addGame.run(game);
      for (const seat of seats) this.s.addSeat.run(game.gameId, seat.seat, seat.visitorId, seat.kind);
    })();
  }

  setEndedEarly(gameId: string, why: EndedEarly): void {
    this.s.endedEarly.run(why, gameId);
  }

  game(gameId: string): PlayGameRecord | undefined {
    const row = this.s.game.get(gameId);
    return (
      row && {
        gameId: row.game_id,
        mode: row.mode,
        rules: row.rules,
        preset: row.preset,
        fill: row.fill,
        lobbyId: row.lobby_id,
        people: row.people,
        computers: row.computers,
        endedEarly: row.ended_early,
        prunedAt: row.pruned_at,
      }
    );
  }

  /** How many orange spawns of a game the growth rule skipped (each spawn counted once, whatever its perSpawn). */
  growthSkips(gameId: string): number {
    return this.s.growthSkips.get(gameId)!;
  }

  seats(gameId: string): PlaySeatRecord[] {
    return this.s.seats.all(gameId).map((r) => ({ gameId: r.game_id, seat: r.seat, visitorId: r.visitor_id, kind: r.kind }));
  }

  /** Counts a game that is over in its day. */
  countDay(at: number, game: Pick<PlayGameRecord, 'mode' | 'people' | 'computers' | 'endedEarly'>): void {
    this.s.daily.run({
      day: utcDay(at),
      solo: game.mode === 'solo' ? 1 : 0,
      friends: game.mode === 'friends' ? 1 : 0,
      people: game.people,
      computers: game.computers,
      abandoned: game.endedEarly === 'abandoned' ? 1 : 0,
      left: game.endedEarly === 'left' ? 1 : 0,
    });
  }
}
