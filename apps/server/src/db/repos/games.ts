// The games and players tables. A game row is made when a game room starts, with the frozen
// settings, the map, the seed and the code version; it is finished with the engine's summary.
import { settingsHash, type BotConfig, type EndReason, type GameSummary, type MapDef, type RoundStats, type Settings } from '@river/engine';
import { codeVersion } from '../../version.js';
import { bit, fromJson } from '../json.js';
import type { Sqlite } from '../sqlite.js';

export type GameStatus = 'running' | 'ended' | 'interrupted';

/** Why the server stopped a game it could not finish (games.interrupt_reason). */
export type InterruptReason = 'crash' | 'drain' | 'tick_error' | 'room_closed';

/** Why a game ended: the engine's reason, or `interrupted` when the server stopped it. */
export type GameEndReason = EndReason | 'interrupted';

export interface NewGame {
  /** Default: `<studyId>-<NNNN>`, the study's next number (pilot-prolific-0007). */
  id?: string;
  studyId: string;
  conditionId: string;
  roomId: string | null;
  settings: Settings;
  map: MapDef;
  seed: number;
  at: number;
}

export interface NewPlayer {
  seat: number;
  /** null for a computer player. */
  sessionId: string | null;
  isBot: boolean;
  policy: string | null;
  /** A computer player's full settings, as the engine played it; null (or left out) for a person. */
  bot?: BotConfig | null;
  letter: string;
}

export interface GameRecord {
  id: string;
  studyId: string;
  conditionId: string;
  roomId: string | null;
  settings: Settings;
  settingsHash: string;
  map: MapDef;
  seed: number;
  codeVersion: string;
  status: GameStatus;
  createdAt: number;
  endedAt: number | null;
  endReason: GameEndReason | null;
  /** For an interrupted game, why the server stopped it (null for games stopped before migration 4). */
  interruptReason: InterruptReason | null;
  humans: number;
  bots: number;
  summary: GameSummary | null;
}

export interface PlayerRecord {
  gameId: string;
  seat: number;
  playerId: string;
  sessionId: string | null;
  isBot: boolean;
  policy: string | null;
  /** A computer player's full settings; null for a person and for games saved before they were kept. */
  bot: BotConfig | null;
  letter: string;
  /** The rest is filled in when the game ends or is interrupted with a summary (null before, and after a crash). */
  score: number | null;
  total: number | null;
  rounds: RoundStats[] | null;
  eaten: number | null;
  cleaned: number | null;
  aliveAtEnd: boolean | null;
  /** The first time the player went out, if they did. */
  outRound: number | null;
  outT: number | null;
}

interface GameRow {
  id: string;
  study_id: string;
  condition_id: string;
  room_id: string | null;
  settings_json: string;
  settings_hash: string;
  map_json: string;
  seed: number;
  code_version: string;
  status: GameStatus;
  created_at: number;
  ended_at: number | null;
  end_reason: GameEndReason | null;
  interrupt_reason: InterruptReason | null;
  humans: number;
  bots: number;
  summary_json: string | null;
}

interface PlayerRow {
  game_id: string;
  seat: number;
  player_id: string;
  session_id: string | null;
  is_bot: number;
  policy: string | null;
  bot_json: string | null;
  letter: string;
  score: number | null;
  total: number | null;
  rounds_json: string | null;
  eaten: number | null;
  cleaned: number | null;
  alive_at_end: number | null;
  out_round: number | null;
  out_t: number | null;
}

/** The engine's player id for a seat: `<game_id>-p<seat>`. */
export function playerIdFor(gameId: string, seat: number): string {
  return `${gameId}-p${seat}`;
}

export class GameRepo {
  private readonly db: Sqlite;
  private readonly insertGameStmt;
  private readonly insertPlayerStmt;
  private readonly countStmt;
  private readonly existsStmt;
  private readonly getStmt;
  private readonly statusStmt;
  private readonly roomStmt;
  private readonly endStmt;
  private readonly interruptStmt;
  private readonly resultStmt;
  private readonly playersStmt;
  private taken: (id: string) => boolean = () => false;

  constructor(db: Sqlite) {
    this.db = db;
    this.insertGameStmt = db.prepare(`
      INSERT INTO games (id, study_id, condition_id, room_id, settings_json, settings_hash, map_json, seed, code_version,
        status, created_at, humans, bots)
      VALUES (@id, @study_id, @condition_id, @room_id, @settings_json, @settings_hash, @map_json, @seed, @code_version,
        'running', @created_at, @humans, @bots)`);
    this.insertPlayerStmt = db.prepare(`
      INSERT INTO players (game_id, seat, player_id, session_id, is_bot, policy, bot_json, letter)
      VALUES (@game_id, @seat, @player_id, @session_id, @is_bot, @policy, @bot_json, @letter)`);
    this.countStmt = db.prepare<[string], number>('SELECT COUNT(*) FROM games WHERE study_id = ?').pluck();
    this.existsStmt = db.prepare<[string], number>('SELECT COUNT(*) FROM games WHERE id = ?').pluck();
    this.getStmt = db.prepare<[string], GameRow>('SELECT * FROM games WHERE id = ?');
    this.statusStmt = db.prepare<[GameStatus], GameRow>('SELECT * FROM games WHERE status = ? ORDER BY created_at');
    this.roomStmt = db.prepare<[string, string]>('UPDATE games SET room_id = ? WHERE id = ?');
    this.endStmt = db.prepare(`
      UPDATE games SET status = @status, ended_at = @ended_at, end_reason = @end_reason, summary_json = @summary_json
      WHERE id = @id AND status = 'running'`);
    this.interruptStmt = db.prepare(`
      UPDATE games SET status = 'interrupted', ended_at = @ended_at, end_reason = 'interrupted', summary_json = @summary_json,
        interrupt_reason = @interrupt_reason
      WHERE id = @id AND status = 'running'`);
    this.resultStmt = db.prepare(`
      UPDATE players SET score = @score, total = @total, rounds_json = @rounds_json, eaten = @eaten, cleaned = @cleaned,
        alive_at_end = @alive_at_end, out_round = @out_round, out_t = @out_t
      WHERE game_id = @game_id AND seat = @seat`);
    this.playersStmt = db.prepare<[string], PlayerRow>('SELECT * FROM players WHERE game_id = ? ORDER BY seat');
  }

  /** Saves a new running game and its seats in one transaction. Returns the game id. */
  create(game: NewGame, players: readonly NewPlayer[]): string {
    return this.db.transaction(() => {
      const id = game.id ?? this.nextId(game.studyId);
      this.insertGameStmt.run({
        id,
        study_id: game.studyId,
        condition_id: game.conditionId,
        room_id: game.roomId,
        settings_json: JSON.stringify(game.settings),
        settings_hash: settingsHash(game.settings),
        map_json: JSON.stringify(game.map),
        seed: game.seed,
        code_version: codeVersion(),
        created_at: game.at,
        humans: players.filter((p) => !p.isBot).length,
        bots: players.filter((p) => p.isBot).length,
      });
      for (const p of players) {
        this.insertPlayerStmt.run({
          game_id: id,
          seat: p.seat,
          player_id: playerIdFor(id, p.seat),
          session_id: p.sessionId,
          is_bot: bit(p.isBot),
          policy: p.policy,
          bot_json: p.bot ? JSON.stringify(p.bot) : null,
          letter: p.letter,
        });
      }
      return id;
    })();
  }

  setRoom(gameId: string, roomId: string): void {
    this.roomStmt.run(roomId, gameId);
  }

  get(id: string): GameRecord | undefined {
    const row = this.getStmt.get(id);
    return row && toGame(row);
  }

  withStatus(status: GameStatus): GameRecord[] {
    return this.statusStmt.all(status).map(toGame);
  }

  players(gameId: string): PlayerRecord[] {
    return this.playersStmt.all(gameId).map(toPlayer);
  }

  /**
   * Saves how a game ended and each player's results from the engine's summary, in one
   * transaction. Only a running game can end; returns false if it was not running.
   */
  finish(gameId: string, summary: GameSummary, at: number): boolean {
    return this.db.transaction(() => {
      const changed = this.endStmt.run({
        id: gameId,
        status: 'ended',
        ended_at: at,
        end_reason: summary.endReason,
        summary_json: JSON.stringify(summary),
      }).changes;
      if (!changed) return false;
      this.saveResults(gameId, summary);
      return true;
    })();
  }

  /**
   * Marks a running game as stopped by the server, and why. With a summary of what was played (a
   * drain that ran out, an error in a tick, or after a crash the replay of the stored inputs),
   * each player's results so far are saved as at the end.
   */
  interrupt(gameId: string, at: number, summary: GameSummary | null, reason: InterruptReason): boolean {
    return this.db.transaction(() => {
      const row = { id: gameId, ended_at: at, summary_json: summary && JSON.stringify(summary), interrupt_reason: reason };
      const changed = this.interruptStmt.run(row).changes > 0;
      if (changed && summary) this.saveResults(gameId, summary);
      return changed;
    })();
  }

  private saveResults(gameId: string, summary: GameSummary): void {
    for (const p of summary.players) {
      const out = p.rounds.findIndex((r) => r.out !== null);
      this.resultStmt.run({
        game_id: gameId,
        seat: p.seat,
        score: p.score,
        total: p.total,
        rounds_json: JSON.stringify(p.rounds),
        eaten: p.eaten,
        cleaned: p.cleaned,
        alive_at_end: bit(p.alive),
        out_round: out < 0 ? null : out + 1,
        out_t: out < 0 ? null : p.rounds[out]!.out!.t,
      });
    }
  }

  /**
   * Ids that `create` must not hand out although the table does not hold them: the archive's
   * folders on disk, which outlive a database restored from a backup.
   */
  skipIdsWhere(taken: (id: string) => boolean): void {
    this.taken = taken;
  }

  private nextId(studyId: string): string {
    for (let n = this.countStmt.get(studyId)! + 1; ; n++) {
      const id = `${studyId}-${String(n).padStart(4, '0')}`;
      if (this.existsStmt.get(id) === 0 && !this.taken(id)) return id;
    }
  }
}

function toGame(row: GameRow): GameRecord {
  return {
    id: row.id,
    studyId: row.study_id,
    conditionId: row.condition_id,
    roomId: row.room_id,
    settings: JSON.parse(row.settings_json) as Settings,
    settingsHash: row.settings_hash,
    map: JSON.parse(row.map_json) as MapDef,
    seed: row.seed,
    codeVersion: row.code_version,
    status: row.status,
    createdAt: row.created_at,
    endedAt: row.ended_at,
    endReason: row.end_reason,
    interruptReason: row.interrupt_reason ?? null,
    humans: row.humans,
    bots: row.bots,
    summary: fromJson<GameSummary>(row.summary_json),
  };
}

function toPlayer(row: PlayerRow): PlayerRecord {
  return {
    gameId: row.game_id,
    seat: row.seat,
    playerId: row.player_id,
    sessionId: row.session_id,
    isBot: row.is_bot === 1,
    policy: row.policy,
    bot: fromJson<BotConfig>(row.bot_json),
    letter: row.letter,
    score: row.score,
    total: row.total,
    rounds: fromJson<RoundStats[]>(row.rounds_json),
    eaten: row.eaten,
    cleaned: row.cleaned,
    aliveAtEnd: row.alive_at_end === null ? null : row.alive_at_end === 1,
    outRound: row.out_round,
    outT: row.out_t,
  };
}
