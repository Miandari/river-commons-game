// The sessions table and its tokens. A session is one participant in one study, keyed by the
// study, the platform and the platform's participant id. Platform ids are kept here only.
import { isNoGroupReason, UNCOUNTED_FOR_BALANCE, type DeviceInfo, type DeviceProblem, type NoGroupReason, type Outcome, type QuizFeedback, type StepName } from '@river/shared';
import { fromJson, toJson } from '../json.js';
import type { Sqlite } from '../sqlite.js';

export interface SessionRecord {
  id: string;
  studyId: string;
  platform: string;
  participantId: string;
  /** The platform's other ids from the link (Prolific: STUDY_ID, SESSION_ID). */
  platformIds: Record<string, string>;
  conditionId: string;
  step: StepName;
  /** When the session reached its current step. */
  stepAt: number;
  /** Set exactly when step is done. */
  outcome: Outcome | null;
  /** Why a no_group session ended; null for other outcomes and for sessions saved before it was recorded. */
  outcomeReason: NoGroupReason | null;
  endedAt: number | null;
  /** The browser tab that holds the session now; requests from any other tab are taken over. */
  tab: string;
  /** The device the session was started on. */
  device: DeviceInfo;
  deviceProblems: DeviceProblem[];
  quizAttempts: number;
  quizFeedback: QuizFeedback | null;
  /** When the participant first reached the waiting step (the queue's arrival order). */
  queueArrivedAt: number | null;
  gameId: string | null;
  gameRoomId: string | null;
  seat: number | null;
  playerId: string | null;
  /** How many times the link was opened. */
  opens: number;
  /** The study version the session started on (study_versions.hash); null only for rows from before migration 5 that had no study. */
  studyHash: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface NewSession {
  id: string;
  studyId: string;
  platform: string;
  participantId: string;
  platformIds: Record<string, string>;
  conditionId: string;
  step: StepName;
  tab: string;
  device: DeviceInfo;
  deviceProblems: DeviceProblem[];
  /** The study version the session starts on. */
  studyHash: string;
  at: number;
}

export interface SeatRecord {
  gameId: string;
  roomId: string;
  seat: number;
  playerId: string;
}

interface SessionRow {
  id: string;
  study_id: string;
  platform: string;
  participant_id: string;
  platform_ids_json: string;
  condition_id: string;
  step: StepName;
  step_at: number;
  outcome: Outcome | null;
  outcome_reason: string | null;
  ended_at: number | null;
  tab: string;
  device_json: string;
  device_problems_json: string;
  quiz_attempts: number;
  quiz_feedback_json: string | null;
  queue_arrived_at: number | null;
  game_id: string | null;
  game_room_id: string | null;
  seat: number | null;
  player_id: string | null;
  opens: number;
  study_hash: string | null;
  created_at: number;
  updated_at: number;
}

const UNCOUNTED = UNCOUNTED_FOR_BALANCE.map((o) => `'${o}'`).join(', ');

export class SessionRepo {
  private readonly insertStmt;
  private readonly byIdStmt;
  private readonly byKeyStmt;
  private readonly atStepStmt;
  private readonly byGameStmt;
  private readonly countsStmt;
  private readonly openedStmt;
  private readonly moveStmt;
  private readonly finishStmt;
  private readonly quizStmt;
  private readonly arrivalStmt;
  private readonly seatStmt;
  private readonly idsStmt;
  private readonly tabStmt;

  constructor(db: Sqlite) {
    this.insertStmt = db.prepare(`
      INSERT INTO sessions (id, study_id, platform, participant_id, platform_ids_json, condition_id, step, step_at, tab,
        device_json, device_problems_json, queue_arrived_at, study_hash, created_at, updated_at)
      VALUES (@id, @study_id, @platform, @participant_id, @platform_ids_json, @condition_id, @step, @at, @tab,
        @device_json, @device_problems_json, @queue_arrived_at, @study_hash, @at, @at)`);
    this.byIdStmt = db.prepare<[string], SessionRow>('SELECT * FROM sessions WHERE id = ?');
    this.byKeyStmt = db.prepare<[string, string, string], SessionRow>('SELECT * FROM sessions WHERE study_id = ? AND platform = ? AND participant_id = ?');
    this.atStepStmt = db.prepare<[string], SessionRow>('SELECT * FROM sessions WHERE step = ? ORDER BY created_at');
    this.byGameStmt = db.prepare<[string], SessionRow>('SELECT * FROM sessions WHERE game_id = ? ORDER BY seat');
    this.countsStmt = db.prepare<[string], { condition_id: string; n: number }>(`
      SELECT condition_id, COUNT(*) AS n FROM sessions
      WHERE study_id = ? AND (outcome IS NULL OR outcome NOT IN (${UNCOUNTED}))
      GROUP BY condition_id`);
    this.openedStmt = db.prepare<[string | null, number, string]>('UPDATE sessions SET tab = COALESCE(?, tab), opens = opens + 1, updated_at = ? WHERE id = ?');
    this.moveStmt = db.prepare<[{ id: string; step: StepName; at: number }]>(`
      UPDATE sessions SET step = @step, step_at = @at, updated_at = @at,
        queue_arrived_at = CASE WHEN @step = 'waiting' THEN COALESCE(queue_arrived_at, @at) ELSE queue_arrived_at END
      WHERE id = @id`);
    this.finishStmt = db.prepare<[{ id: string; outcome: Outcome; reason: NoGroupReason | null; at: number }]>(
      `UPDATE sessions SET step = 'done', outcome = @outcome, outcome_reason = @reason, step_at = @at, ended_at = @at, updated_at = @at WHERE id = @id`,
    );
    this.quizStmt = db.prepare<[number, string, number, string]>('UPDATE sessions SET quiz_attempts = ?, quiz_feedback_json = ?, updated_at = ? WHERE id = ?');
    this.arrivalStmt = db.prepare<[number, number, string]>('UPDATE sessions SET queue_arrived_at = ?, updated_at = ? WHERE id = ?');
    this.seatStmt = db.prepare(`
      UPDATE sessions SET step = 'game', step_at = @at, updated_at = @at, game_id = @gameId, game_room_id = @roomId, seat = @seat, player_id = @playerId
      WHERE id = @id`);
    this.idsStmt = db.prepare<[string, number, string]>('UPDATE sessions SET platform_ids_json = ?, updated_at = ? WHERE id = ?');
    this.tabStmt = db.prepare<[string, number, string]>('UPDATE sessions SET tab = ?, updated_at = ? WHERE id = ?');
  }

  insert(s: NewSession): void {
    this.insertStmt.run({
      id: s.id,
      study_id: s.studyId,
      platform: s.platform,
      participant_id: s.participantId,
      platform_ids_json: JSON.stringify(s.platformIds),
      condition_id: s.conditionId,
      step: s.step,
      at: s.at,
      tab: s.tab,
      device_json: JSON.stringify(s.device),
      device_problems_json: JSON.stringify(s.deviceProblems),
      queue_arrived_at: s.step === 'waiting' ? s.at : null,
      study_hash: s.studyHash,
    });
  }

  byId(id: string): SessionRecord | undefined {
    const row = this.byIdStmt.get(id);
    return row && toSession(row);
  }

  byKey(studyId: string, platform: string, participantId: string): SessionRecord | undefined {
    const row = this.byKeyStmt.get(studyId, platform, participantId);
    return row && toSession(row);
  }

  atStep(step: StepName): SessionRecord[] {
    return this.atStepStmt.all(step).map(toSession);
  }

  byGame(gameId: string): SessionRecord[] {
    return this.byGameStmt.all(gameId).map(toSession);
  }

  /** Sessions per condition that count for balanced assignment (all but UNCOUNTED_FOR_BALANCE). */
  balanceCounts(studyId: string): Record<string, number> {
    return Object.fromEntries(this.countsStmt.all(studyId).map((r) => [r.condition_id, r.n]));
  }

  /** The link was opened again, from `tab`, which becomes the session's tab (null: the tab stays). */
  opened(id: string, tab: string | null, at: number): void {
    this.openedStmt.run(tab, at, id);
  }

  /** Moves to another step that is not done. Reaching waiting sets the arrival time once. */
  moveTo(id: string, step: Exclude<StepName, 'done'>, at: number): void {
    this.moveStmt.run({ id, step, at });
  }

  /** Ends the session: step done with its outcome (and, for no_group, why). */
  finish(id: string, outcome: Outcome, at: number, reason: NoGroupReason | null = null): void {
    this.finishStmt.run({ id, outcome, reason, at });
  }

  quizAttempt(id: string, attempts: number, feedback: QuizFeedback, at: number): void {
    this.quizStmt.run(attempts, JSON.stringify(feedback), at, id);
  }

  /** The platform's other ids changed (on Prolific, a new submission after returning the old one). */
  setPlatformIds(id: string, platformIds: Record<string, string>, at: number): void {
    this.idsStmt.run(JSON.stringify(platformIds), at, id);
  }

  setQueueArrival(id: string, arrivedAt: number, at: number): void {
    this.arrivalStmt.run(arrivedAt, at, id);
  }

  seat(id: string, seat: SeatRecord, at: number): void {
    this.seatStmt.run({ id, at, ...seat });
  }

  /** The session is now open in `tab` (the play site moves it with its visitor). */
  setTab(id: string, tab: string, at: number): void {
    this.tabStmt.run(tab, at, id);
  }

}

function toSession(row: SessionRow): SessionRecord {
  return {
    id: row.id,
    studyId: row.study_id,
    platform: row.platform,
    participantId: row.participant_id,
    platformIds: JSON.parse(row.platform_ids_json) as Record<string, string>,
    conditionId: row.condition_id,
    step: row.step,
    stepAt: row.step_at,
    outcome: row.outcome,
    outcomeReason: isNoGroupReason(row.outcome_reason) ? row.outcome_reason : null,
    endedAt: row.ended_at,
    tab: row.tab,
    device: JSON.parse(row.device_json) as DeviceInfo,
    deviceProblems: JSON.parse(row.device_problems_json) as DeviceProblem[],
    quizAttempts: row.quiz_attempts,
    quizFeedback: fromJson<QuizFeedback>(row.quiz_feedback_json),
    queueArrivedAt: row.queue_arrived_at,
    gameId: row.game_id,
    gameRoomId: row.game_room_id,
    seat: row.seat,
    playerId: row.player_id,
    opens: row.opens,
    studyHash: row.study_hash ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class TokenRepo {
  private readonly addStmt;
  private readonly sessionStmt;

  constructor(db: Sqlite) {
    this.addStmt = db.prepare<[string, string, number]>('INSERT INTO session_tokens (token_hash, session_id, issued_at) VALUES (?, ?, ?)');
    this.sessionStmt = db.prepare<[string], string>('SELECT session_id FROM session_tokens WHERE token_hash = ?').pluck();
  }

  add(tokenHash: string, sessionId: string, at: number): void {
    this.addStmt.run(tokenHash, sessionId, at);
  }

  sessionFor(tokenHash: string): string | undefined {
    return this.sessionStmt.get(tokenHash);
  }
}

export interface StepRecord {
  id: number;
  sessionId: string;
  step: StepName;
  /** What came of it, in one word (agreed, declined, passed, failed, seated, the outcome...). */
  result: string | null;
  /** Browser clock, ms since 1970. */
  shownAt: number | null;
  doneAt: number | null;
  serverAt: number;
  data: unknown;
}

export type NewStep = Omit<StepRecord, 'id'>;

interface StepRow {
  id: number;
  session_id: string;
  step: StepName;
  result: string | null;
  shown_at: number | null;
  done_at: number | null;
  server_at: number;
  data_json: string | null;
}

export class StepRepo {
  private readonly addStmt;
  private readonly forSessionStmt;

  constructor(db: Sqlite) {
    this.addStmt = db.prepare(`
      INSERT INTO steps (session_id, step, result, shown_at, done_at, server_at, data_json)
      VALUES (@session_id, @step, @result, @shown_at, @done_at, @server_at, @data_json)`);
    this.forSessionStmt = db.prepare<[string], StepRow>('SELECT * FROM steps WHERE session_id = ? ORDER BY id');
  }

  add(s: NewStep): void {
    this.addStmt.run({
      session_id: s.sessionId,
      step: s.step,
      result: s.result,
      shown_at: s.shownAt,
      done_at: s.doneAt,
      server_at: s.serverAt,
      data_json: toJson(s.data),
    });
  }

  forSession(sessionId: string): StepRecord[] {
    return this.forSessionStmt.all(sessionId).map((r) => ({
      id: r.id,
      sessionId: r.session_id,
      step: r.step,
      result: r.result,
      shownAt: r.shown_at,
      doneAt: r.done_at,
      serverAt: r.server_at,
      data: fromJson(r.data_json),
    }));
  }
}
