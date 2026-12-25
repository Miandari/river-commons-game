// Reading a study's data for an export or an archive bundle. Works on the server's own connection
// and on a read-only one (the export CLI, while the server runs): events and positions are read a
// page at a time, each page one short query, so a long export never holds the database up.
import { setImmediate as nextTurn } from 'node:timers/promises';
import type { BotConfig, Direction, GameEvent, GameSummary, MapDef, PositionRow, Settings } from '@river/engine';
import { isNoGroupReason, type AnswerValue, type DeviceInfo, type DeviceProblem, type NoGroupReason, type Outcome, type StepName, type Study } from '@river/shared';
import type { Statement } from 'better-sqlite3';
import type { Sqlite } from '../db/index.js';

/** Rows per page: small enough that a page never delays a game tick much. */
export const PAGE = 1000;
/**
 * Rows a page of an archive bundle reads. A bundle is written on the game thread while other
 * games run, and a page read from a cold page cache (memory pressure, a slow disk) can take tens
 * of milliseconds at 1000 rows; smaller pages keep each slice short.
 */
export const BUNDLE_PAGE = 250;

export interface StudyRow {
  id: string;
  title: string;
  platform: string;
  study: Study;
}

export interface GameRow {
  id: string;
  studyId: string;
  conditionId: string;
  roomId: string | null;
  settings: Settings;
  settingsHash: string;
  map: MapDef;
  seed: number;
  codeVersion: string;
  status: 'running' | 'ended' | 'interrupted';
  createdAt: number;
  endedAt: number | null;
  endReason: string | null;
  /** Why the server stopped an interrupted game (crash, drain, tick_error, room_closed); null otherwise and before migration 4. */
  interruptReason: string | null;
  humans: number;
  bots: number;
  summary: GameSummary | null;
}

export interface PlayerRow {
  gameId: string;
  seat: number;
  playerId: string;
  sessionId: string | null;
  isBot: boolean;
  policy: string | null;
  /** A computer player's full settings (null for people, and in games saved before they were kept). */
  bot: BotConfig | null;
  letter: string;
  score: number | null;
  total: number | null;
  aliveAtEnd: boolean | null;
}

/** How the game ended for a person: the result of the session's game step. */
export type GameResult = 'completed' | 'dropped' | 'interrupted';

/** A session with its platform ids: only the private files may use participantId and platformIds. */
export interface SessionRow {
  id: string;
  studyId: string;
  platform: string;
  participantId: string;
  platformIds: Record<string, string>;
  conditionId: string;
  step: StepName;
  outcome: Outcome | null;
  /** Why a no_group session ended (left, timed_out, released), when it was recorded. */
  outcomeReason: NoGroupReason | null;
  createdAt: number;
  endedAt: number | null;
  device: DeviceInfo;
  deviceProblems: DeviceProblem[];
  quizAttempts: number;
  queueArrivedAt: number | null;
  gameId: string | null;
  seat: number | null;
  playerId: string | null;
  opens: number;
  /** When the session reached its current step: its last activity. */
  stepAt: number;
  /** The study version it started on; null in databases from before migration 5. */
  studyHash: string | null;
}

/** One version of a study file with its consent text (study_versions, migration 5). */
export interface StudyVersionRow {
  hash: string;
  study: Study;
  configHash: string;
  consentHash: string | null;
  consent: string | null;
  firstSeenAt: number;
}

export interface ConnectionRow {
  sessionId: string | null;
  gameId: string | null;
  place: string;
  kind: string;
  at: number;
  detail: unknown;
}

export interface StepEntry {
  sessionId: string;
  step: StepName;
  result: string | null;
  shownAt: number | null;
  doneAt: number | null;
  data: unknown;
}

export interface AnswerRow {
  sessionId: string;
  part: 'pre' | 'post';
  questionId: string;
  value: AnswerValue | null;
  attentionPassed: boolean | null;
  answeredAt: number;
}

export interface ConditionRow {
  id: string;
  settingsHash: string;
  settings: Settings;
  map: MapDef;
}

const json = <T>(text: string | null): T | null => (text === null ? null : (JSON.parse(text) as T));
const flag = (value: number | null): boolean | null => (value === null ? null : value === 1);

export class DataSource {
  private readonly studyStmt;
  private readonly studyIdsStmt;
  private readonly gamesStmt;
  private readonly gameStmt;
  private readonly playersStmt;
  private readonly sessionsStmt;
  private readonly gameSessionsStmt;
  private readonly stepsStmt;
  private readonly answersStmt;
  private readonly conditionStmt;
  private readonly eventsStmt;
  private readonly positionsStmt;

  constructor(readonly sqlite: Sqlite) {
    this.studyStmt = sqlite.prepare<[string], { id: string; title: string; platform: string; config_json: string }>(
      'SELECT id, title, platform, config_json FROM studies WHERE id = ?',
    );
    this.studyIdsStmt = sqlite.prepare<[], string>('SELECT id FROM studies ORDER BY id').pluck();
    this.gamesStmt = sqlite.prepare<[string], RawGame>(`SELECT * FROM games WHERE study_id = ? AND status != 'running' ORDER BY created_at, id`);
    this.gameStmt = sqlite.prepare<[string], RawGame>('SELECT * FROM games WHERE id = ?');
    this.playersStmt = sqlite.prepare<[string], RawPlayer>('SELECT * FROM players WHERE game_id = ? ORDER BY seat');
    this.sessionsStmt = sqlite.prepare<[string], RawSession>('SELECT * FROM sessions WHERE study_id = ? ORDER BY created_at, id');
    this.gameSessionsStmt = sqlite.prepare<[string], { id: string; outcome: Outcome | null; game_result: string | null }>(`
      SELECT s.id, s.outcome,
        (SELECT st.result FROM steps st WHERE st.session_id = s.id AND st.step = 'game' ORDER BY st.id DESC LIMIT 1) AS game_result
      FROM sessions s WHERE s.game_id = ?`);
    this.stepsStmt = sqlite.prepare<[string], RawStep>(`
      SELECT st.session_id, st.step, st.result, st.shown_at, st.done_at, st.data_json FROM steps st
      JOIN sessions s ON s.id = st.session_id WHERE s.study_id = ? ORDER BY st.id`);
    this.answersStmt = sqlite.prepare<[string], RawAnswer>(`
      SELECT a.session_id, a.part, a.question_id, a.value_json, a.attention_passed, a.answered_at FROM answers a
      JOIN sessions s ON s.id = a.session_id WHERE s.study_id = ? ORDER BY s.created_at, s.id, a.id`);
    this.conditionStmt = sqlite.prepare<[string], RawCondition>('SELECT id, settings_hash, settings_json, map_json FROM conditions WHERE id = ?');
    this.eventsStmt = sqlite.prepare<[string, number, number], RawEvent>(`
      SELECT id, game_id, round, tick, t, player_id, seat, event, x, y, value, extra FROM events
      WHERE game_id = ? AND id > ? ORDER BY id LIMIT ?`);
    this.positionsStmt = sqlite.prepare<[string, number, number], RawPosition>(`
      SELECT id, game_id, round, tick, t, player_id, seat, x, y, dir, alive, connected, health FROM positions
      WHERE game_id = ? AND id > ? ORDER BY id LIMIT ?`);
  }

  study(id: string): StudyRow | undefined {
    const row = this.studyStmt.get(id);
    return row && { id: row.id, title: row.title, platform: row.platform, study: JSON.parse(row.config_json) as Study };
  }

  studyIds(): string[] {
    return this.studyIdsStmt.all();
  }

  /** The study's games that are over (ended or interrupted), oldest first. */
  finishedGames(studyId: string): GameRow[] {
    return this.gamesStmt.all(studyId).map(toGame);
  }

  game(id: string): GameRow | undefined {
    const row = this.gameStmt.get(id);
    return row && toGame(row);
  }

  players(gameId: string): PlayerRow[] {
    return this.playersStmt.all(gameId).map((r) => ({
      gameId: r.game_id,
      seat: r.seat,
      playerId: r.player_id,
      sessionId: r.session_id,
      isBot: r.is_bot === 1,
      policy: r.policy,
      bot: json<BotConfig>(r.bot_json ?? null),
      letter: r.letter,
      score: r.score,
      total: r.total,
      aliveAtEnd: flag(r.alive_at_end),
    }));
  }

  sessions(studyId: string): SessionRow[] {
    return this.sessionsStmt.all(studyId).map((r) => ({
      id: r.id,
      studyId: r.study_id,
      platform: r.platform,
      participantId: r.participant_id,
      platformIds: JSON.parse(r.platform_ids_json) as Record<string, string>,
      conditionId: r.condition_id,
      step: r.step,
      outcome: r.outcome,
      outcomeReason: isNoGroupReason(r.outcome_reason) ? r.outcome_reason : null,
      createdAt: r.created_at,
      endedAt: r.ended_at,
      device: JSON.parse(r.device_json) as DeviceInfo,
      deviceProblems: JSON.parse(r.device_problems_json) as DeviceProblem[],
      quizAttempts: r.quiz_attempts,
      queueArrivedAt: r.queue_arrived_at,
      gameId: r.game_id,
      seat: r.seat,
      playerId: r.player_id,
      opens: r.opens,
      stepAt: r.step_at,
      studyHash: r.study_hash ?? null,
    }));
  }

  /** Every version of the study the database keeps, oldest first (none before migration 5). */
  studyVersions(studyId: string): StudyVersionRow[] {
    if (!this.hasTable('study_versions')) return [];
    return this.sqlite
      .prepare<[string], { hash: string; config_json: string; config_hash: string; consent_hash: string | null; consent_text: string | null; first_seen_at: number }>(
        'SELECT * FROM study_versions WHERE study_id = ? ORDER BY first_seen_at, hash',
      )
      .all(studyId)
      .map((r) => ({
        hash: r.hash,
        study: JSON.parse(r.config_json) as Study,
        configHash: r.config_hash,
        consentHash: r.consent_hash,
        consent: r.consent_text,
        firstSeenAt: r.first_seen_at,
      }));
  }

  /** The connections rows of the study's sessions, in time order. */
  connections(studyId: string): ConnectionRow[] {
    return this.sqlite
      .prepare<[string], { session_id: string | null; game_id: string | null; place: string; kind: string; at: number; detail_json: string | null }>(`
        SELECT c.session_id, c.game_id, c.place, c.kind, c.at, c.detail_json FROM connections c
        JOIN sessions s ON s.id = c.session_id WHERE s.study_id = ? ORDER BY c.at, c.id`)
      .all(studyId)
      .map((r) => ({ sessionId: r.session_id, gameId: r.game_id, place: r.place, kind: r.kind, at: r.at, detail: json(r.detail_json) }));
  }

  private hasTable(name: string): boolean {
    return this.sqlite.prepare<[string], number>("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?").pluck().get(name) === 1;
  }

  /**
   * The sessions seated in a game, with how each ended (null while under way) and how the game
   * ended for each (the game step's result: completed, dropped or interrupted; null while playing).
   */
  sessionsOfGame(gameId: string): Array<{ id: string; outcome: Outcome | null; gameResult: GameResult | null }> {
    return this.gameSessionsStmt.all(gameId).map((r) => ({ id: r.id, outcome: r.outcome, gameResult: (r.game_result as GameResult | null) ?? null }));
  }

  steps(studyId: string): StepEntry[] {
    return this.stepsStmt.all(studyId).map((r) => ({
      sessionId: r.session_id,
      step: r.step,
      result: r.result,
      shownAt: r.shown_at,
      doneAt: r.done_at,
      data: json(r.data_json),
    }));
  }

  answers(studyId: string): AnswerRow[] {
    return this.answersStmt.all(studyId).map((r) => ({
      sessionId: r.session_id,
      part: r.part,
      questionId: r.question_id,
      value: json<AnswerValue>(r.value_json),
      attentionPassed: flag(r.attention_passed),
      answeredAt: r.answered_at,
    }));
  }

  condition(id: string): ConditionRow | undefined {
    const row = this.conditionStmt.get(id);
    return (
      row && {
        id: row.id,
        settingsHash: row.settings_hash,
        settings: JSON.parse(row.settings_json) as Settings,
        map: JSON.parse(row.map_json) as MapDef,
      }
    );
  }

  /** A game's events in the order they happened, a page at a time. */
  async *eventPages(gameId: string, size = PAGE): AsyncGenerator<GameEvent[]> {
    for await (const page of pages(this.eventsStmt, gameId, size)) {
      yield page.map((r) => ({
        game_id: r.game_id,
        round: r.round,
        tick: r.tick,
        t: r.t,
        player_id: r.player_id,
        seat: r.seat,
        event: r.event as GameEvent['event'],
        x: r.x,
        y: r.y,
        value: r.value,
        extra: json<Record<string, unknown>>(r.extra),
      }));
    }
  }

  /** A game's position samples in order, a page at a time. */
  async *positionPages(gameId: string, size = PAGE): AsyncGenerator<PositionRow[]> {
    for await (const page of pages(this.positionsStmt, gameId, size)) {
      yield page.map((r) => ({
        game_id: r.game_id,
        round: r.round,
        tick: r.tick,
        t: r.t,
        player_id: r.player_id,
        seat: r.seat,
        x: r.x,
        y: r.y,
        dir: r.dir as Direction | '',
        alive: r.alive === 1,
        connected: r.connected === 1,
        health: r.health,
      }));
    }
  }
}

/** Pages of rows by id. Between pages the event loop gets a turn, so games keep their tick. */
async function* pages<R extends { id: number }>(stmt: Statement<[string, number, number], R>, gameId: string, size: number): AsyncGenerator<R[]> {
  let after = 0;
  for (;;) {
    const rows = stmt.all(gameId, after, size);
    if (rows.length) yield rows;
    if (rows.length < size) return;
    after = rows[rows.length - 1]!.id;
    await nextTurn();
  }
}

function toGame(r: RawGame): GameRow {
  return {
    id: r.id,
    studyId: r.study_id,
    conditionId: r.condition_id,
    roomId: r.room_id,
    settings: JSON.parse(r.settings_json) as Settings,
    settingsHash: r.settings_hash,
    map: JSON.parse(r.map_json) as MapDef,
    seed: r.seed,
    codeVersion: r.code_version,
    status: r.status,
    createdAt: r.created_at,
    endedAt: r.ended_at,
    endReason: r.end_reason,
    interruptReason: r.interrupt_reason ?? null,
    humans: r.humans,
    bots: r.bots,
    summary: json<GameSummary>(r.summary_json),
  };
}

interface RawGame {
  id: string;
  study_id: string;
  condition_id: string;
  room_id: string | null;
  settings_json: string;
  settings_hash: string;
  map_json: string;
  seed: number;
  code_version: string;
  status: GameRow['status'];
  created_at: number;
  ended_at: number | null;
  end_reason: string | null;
  interrupt_reason?: string | null;
  humans: number;
  bots: number;
  summary_json: string | null;
}

interface RawPlayer {
  game_id: string;
  seat: number;
  player_id: string;
  session_id: string | null;
  is_bot: number;
  policy: string | null;
  /** Absent in databases from before migration 3 (an export may read an old backup). */
  bot_json?: string | null;
  letter: string;
  score: number | null;
  total: number | null;
  alive_at_end: number | null;
}

interface RawSession {
  id: string;
  study_id: string;
  platform: string;
  participant_id: string;
  platform_ids_json: string;
  condition_id: string;
  step: StepName;
  outcome: Outcome | null;
  outcome_reason: string | null;
  created_at: number;
  ended_at: number | null;
  device_json: string;
  device_problems_json: string;
  quiz_attempts: number;
  queue_arrived_at: number | null;
  game_id: string | null;
  seat: number | null;
  player_id: string | null;
  opens: number;
  step_at: number;
  /** Absent in databases from before migration 5. */
  study_hash?: string | null;
}

interface RawStep {
  session_id: string;
  step: StepName;
  result: string | null;
  shown_at: number | null;
  done_at: number | null;
  data_json: string | null;
}

interface RawAnswer {
  session_id: string;
  part: 'pre' | 'post';
  question_id: string;
  value_json: string | null;
  attention_passed: number | null;
  answered_at: number;
}

interface RawCondition {
  id: string;
  settings_hash: string;
  settings_json: string;
  map_json: string;
}

interface RawEvent {
  id: number;
  game_id: string;
  round: number;
  tick: number;
  t: number;
  player_id: string;
  seat: number | null;
  event: string;
  x: number | null;
  y: number | null;
  value: string | number | null;
  extra: string | null;
}

interface RawPosition {
  id: number;
  game_id: string;
  round: number;
  tick: number;
  t: number;
  player_id: string;
  seat: number;
  x: number;
  y: number;
  dir: string;
  alive: number;
  connected: number;
  health: number | null;
}
