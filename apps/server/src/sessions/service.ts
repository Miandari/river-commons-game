// The participant's way through a study (SPEC 9): made or resumed from the study link, moved on
// step by step, and always ended with an outcome that has a code. Used by the HTTP API and by
// the queue and game rooms.
import type { MapDef, Settings } from '@river/engine';
import {
  attentionResults,
  chooseCondition,
  deviceProblems,
  finishFor,
  firstStep,
  gradeQuiz,
  needsAComputer,
  nextStep,
  publicPlatform,
  readParticipantIds,
  studyQuiz,
  validateAnswers,
  type CreateSessionRequest,
  type CreateSessionResponse,
  type DeviceInfo,
  type DeviceProblem,
  type Finish,
  type NoGroupReason,
  type Outcome,
  type ParticipantIds,
  type QuizFeedback,
  type SessionView,
  type StepName,
  type StepRequest,
  type StepView,
  type Study,
} from '@river/shared';
import type { LoadedStudy } from '@river/shared/node';
import type { Catalog } from '../config/catalog.js';
import { playerIdFor, type Db, type SessionRecord } from '../db/index.js';
import type { Logger } from '../log.js';
import { Signals } from '../signals.js';
import { fail, NO_TAB_MESSAGE } from './errors.js';
import { hashToken, newSessionId, newToken, secureRandom } from './tokens.js';

/**
 * A participant still away (disconnected) for more than this many seconds when their game ends
 * gets outcome dropped; anyone back by then goes on normally. The game room applies it when it
 * calls gameEnded.
 */
export const DROPPED_AFTER_AWAY_SECONDS = 15;

export interface SessionServiceOptions {
  db: Db;
  catalog: Catalog;
  log: Logger;
  now?: () => number;
  /** For condition assignment; [0, 1). */
  random?: () => number;
}

/** What the queue room needs about a session at the waiting step. */
export interface QueueEntry {
  sessionId: string;
  studyId: string;
  conditionId: string;
  study: Study;
  settings: Settings;
  map: MapDef;
  /** When the participant first reached the waiting step: the queue's order. */
  arrivedAt: number;
}

/** What the game room needs about a session at the game step. */
export interface GameEntry {
  sessionId: string;
  studyId: string;
  conditionId: string;
  gameId: string;
  roomId: string;
  seat: number;
  playerId: string;
}

export interface SeatTicket {
  gameId: string;
  roomId: string;
  seat: number;
}

export interface SessionEvents extends Record<string, unknown> {
  /** The session was opened in another tab. Close the connection of `previousTab`. */
  takeover: { sessionId: string; tab: string; previousTab: string };
  /** The session reached the done step. */
  ended: { sessionId: string; studyId: string; outcome: Outcome };
}

type Submission<S extends StepRequest['step']> = Extract<StepRequest, { step: S }>;

export class SessionService {
  readonly events: Signals<SessionEvents>;
  private readonly db: Db;
  private readonly catalog: Catalog;
  private readonly now: () => number;
  private readonly random: () => number;
  private accepting = true;
  /** Events to send once the current transaction has committed. */
  private queued: Array<() => void> = [];
  /** Study versions read from the database, by hash. */
  private readonly seen = new Map<string, Study>();

  constructor(options: SessionServiceOptions) {
    this.db = options.db;
    this.catalog = options.catalog;
    this.now = options.now ?? Date.now;
    this.random = options.random ?? secureRandom;
    this.events = new Signals(options.log);
  }

  // ---------------------------------------------------------------- HTTP

  /**
   * Makes a session from the study link, or resumes the participant's session (the key is the
   * study, the platform and the participant id). The tab that opens it becomes the session's tab.
   * `presentedToken` is the token this browser already holds, if any: it is kept when it belongs
   * to the session, else a new one is issued.
   *
   * A device problem (a phone, a narrow window) never ends the session: it is returned in
   * `deviceProblems` and logged, and the session stays where it is, so the participant can open
   * the same link on a suitable computer and go on. A device that cannot play (a phone or tablet)
   * never takes the session from its tab at a step that needs a computer: the computer keeps its
   * place in the queue or its seat in the game.
   */
  open(request: CreateSessionRequest, presentedToken: string | null): CreateSessionResponse {
    const loaded = this.catalog.study(request.study);
    if (!loaded) throw fail('unknown_study');
    const { study } = loaded;
    const read = readParticipantIds(study.platform, request.query);
    if (!read.ok) throw fail('bad_link', { idErrors: read.errors, platform: publicPlatform(study.platform) });
    const problems = deviceProblems(study.device, request.device);
    const cannotPlay = problems.some((p) => !p.canFix);
    const now = this.now();

    return this.run(() => {
      const existing = this.db.sessions.byKey(study.id, study.platform.kind, read.ids.participantId);
      // A study whose file is gone serves the sessions it has, and lets nobody new in.
      if (!existing && this.catalog.isRetired(study.id)) throw fail('unknown_study');
      if (!existing && (!this.accepting || this.db.studies.isPaused(study.id))) {
        // A pause can last; a restart takes minutes. The browser words them differently.
        throw fail('study_paused', { platform: publicPlatform(study.platform), why: this.db.studies.isPaused(study.id) ? 'paused' : 'restarting' });
      }
      const keptTab = Boolean(existing && existing.tab !== request.tab && cannotPlay && needsAComputer(existing.step));
      const id = existing ? this.resume(existing, read.ids, request, keptTab, now) : this.create(loaded, read.ids, request, problems, now);
      const token = this.tokenFor(id, presentedToken, now);
      const connection = { sessionId: id, gameId: null, place: 'http', at: now } as const;
      const opened = { resumed: Boolean(existing), tab: request.tab, device: request.device, ...(keptTab ? { keptTab: true } : {}) };
      this.db.connections.add({ ...connection, kind: 'open', detail: opened });
      if (problems.length) this.db.connections.add({ ...connection, kind: 'device', detail: deviceRefusal(problems, request) });
      return { token, resumed: Boolean(existing), session: this.viewOf(this.record(id)), deviceProblems: problems };
    });
  }

  /** GET /api/session: the current step and what it needs. */
  view(token: string | null, tab: string | null): SessionView {
    return this.viewOf(this.authenticate(token, tab));
  }

  /** The current view of a session by id (no tab check). */
  viewById(sessionId: string): SessionView {
    return this.viewOf(this.record(sessionId));
  }

  /** POST /api/session/step: records the end of the current step and returns the next view. */
  submitStep(token: string | null, tab: string | null, request: StepRequest): SessionView {
    const session = this.authenticate(token, tab);
    if (session.step !== request.step) throw fail('wrong_step', { step: session.step });
    const loaded = this.studyOf(session);
    const now = this.now();
    this.run(() => {
      switch (request.step) {
        case 'consent':
          return this.consent(session, loaded.study, request, now);
        case 'pre':
        case 'post':
          return this.answers(session, loaded.study, request, now);
        case 'instructions':
          this.logStep(session.id, 'instructions', 'read', request.timing, { pages: request.pages }, now);
          return this.advance(session, loaded.study, 'instructions', now);
        case 'quiz':
          return this.quiz(session, loaded.study, request, now);
        case 'practice':
          this.logStep(session.id, 'practice', 'played', request.timing, request.summary, now);
          return this.advance(session, loaded.study, 'practice', now);
      }
    });
    return this.viewById(session.id);
  }

  /**
   * The session a token and tab belong to. Throws no_session for an unknown token and
   * taken_over when the session is open in a newer tab.
   */
  authenticate(token: string | null, tab: string | null): SessionRecord {
    const sessionId = token ? this.db.tokens.sessionFor(hashToken(token)) : undefined;
    const session = sessionId ? this.db.sessions.byId(sessionId) : undefined;
    if (!session) throw fail('no_session');
    if (!tab) throw fail('invalid', { message: NO_TAB_MESSAGE });
    if (session.tab !== tab) throw fail('taken_over');
    return session;
  }

  // ---------------------------------------------------------------- the play site

  /**
   * A session for one person in one game of a study whose people come with no link (the play
   * site's study `play`), at the waiting step, ready to be seated. Its participant id is its own
   * id: there is no platform id. Returns the session and its first token.
   */
  startUnlinked(studyId: string, conditionId: string, entry: { tab: string; device: DeviceInfo }): { sessionId: string; token: string } {
    const loaded = this.catalog.requireStudy(studyId);
    const now = this.now();
    return this.run(() => {
      const id = newSessionId();
      this.db.sessions.insert({
        id,
        studyId,
        platform: loaded.study.platform.kind,
        participantId: id,
        platformIds: {},
        conditionId,
        step: 'waiting',
        tab: entry.tab,
        device: entry.device,
        deviceProblems: deviceProblems(loaded.study.device, entry.device),
        studyHash: this.catalog.versionHash(studyId),
        at: now,
      });
      return { sessionId: id, token: this.tokenFor(id, null, now) };
    });
  }

  /** This browser's token for the session: the one it holds if it belongs to the session, else a new one. */
  browserToken(sessionId: string, presented: string | null): string {
    return this.tokenFor(sessionId, presented, this.now());
  }

  /**
   * The session is now open in `tab`: a takeover row, and the takeover event, so the rooms close
   * the old tab's connection. Nothing changes when it is open there already.
   */
  moveTab(sessionId: string, tab: string): void {
    const session = this.record(sessionId);
    if (session.tab === tab) return;
    const now = this.now();
    this.run(() => {
      this.db.connections.add({ sessionId, gameId: null, place: 'http', kind: 'takeover', at: now, detail: { tab, previousTab: session.tab } });
      this.db.sessions.setTab(sessionId, tab, now);
      const event = { sessionId, tab, previousTab: session.tab };
      this.queued.push(() => this.events.emit('takeover', event));
    });
  }

  // ---------------------------------------------------------------- rooms

  get(sessionId: string): SessionRecord | undefined {
    return this.db.sessions.byId(sessionId);
  }

  /** Whether `tab` is still the session's tab (check it again on a reconnection). */
  isCurrentTab(sessionId: string, tab: string): boolean {
    return this.db.sessions.byId(sessionId)?.tab === tab;
  }

  /** For the queue room's onAuth. Throws a SessionError unless the session is at the waiting step. */
  forQueue(token: string | null, tab: string | null): QueueEntry {
    const session = this.authenticate(token, tab);
    if (session.step !== 'waiting') throw fail('wrong_step', { step: session.step });
    const { settings, map } = this.catalog.rules(session.studyId, session.conditionId);
    return {
      sessionId: session.id,
      studyId: session.studyId,
      conditionId: session.conditionId,
      study: this.studyOf(session).study,
      settings,
      map,
      arrivedAt: session.queueArrivedAt ?? session.stepAt,
    };
  }

  /** For the game room's onAuth. Throws a SessionError unless the session is seated in a game. */
  forGame(token: string | null, tab: string | null): GameEntry {
    const session = this.authenticate(token, tab);
    if (session.step !== 'game') throw fail('wrong_step', { step: session.step });
    return {
      sessionId: session.id,
      studyId: session.studyId,
      conditionId: session.conditionId,
      gameId: session.gameId!,
      roomId: session.gameRoomId!,
      seat: session.seat!,
      playerId: session.playerId!,
    };
  }

  /** Moves the session's place in the queue (for example back to the front after a ready check). */
  setQueueArrival(sessionId: string, arrivedAt: number): void {
    this.db.sessions.setQueueArrival(this.atStep(sessionId, 'waiting').id, arrivedAt, this.now());
  }

  /** Seats a waiting session in a game; its step becomes game. The game's row must exist. */
  seat(sessionId: string, ticket: SeatTicket): void {
    const session = this.atStep(sessionId, 'waiting');
    const now = this.now();
    this.run(() => {
      this.logStep(session.id, 'waiting', 'seated', null, { gameId: ticket.gameId, seat: ticket.seat, waitedSeconds: waited(session, now) }, now);
      this.db.sessions.seat(session.id, { ...ticket, playerId: playerIdFor(ticket.gameId, ticket.seat) }, now);
    });
  }

  /**
   * Ends a session in the queue with outcome no_group, saying why: the participant chose to leave
   * (`left`), the wait limit came (`timed_out`), or the server let them go for another reason
   * (`released`). Does nothing once done.
   */
  endInQueue(sessionId: string, reason: NoGroupReason): void {
    if (this.record(sessionId).step === 'done') return;
    const session = this.atStep(sessionId, 'waiting');
    const now = this.now();
    this.run(() => {
      this.logStep(session.id, 'waiting', 'no_group', null, { waitedSeconds: waited(session, now), reason }, now);
      this.finish(session, 'no_group', now, reason);
    });
  }

  /**
   * Records the end of a game for one participant: `completed` goes on to the questions after
   * the game (or done), `dropped` ends the session. Returns the step the session is on now;
   * calling it again after the game changes nothing.
   */
  gameEnded(sessionId: string, result: 'completed' | 'dropped'): StepName {
    const current = this.record(sessionId);
    if (current.step === 'post' || current.step === 'done') return current.step;
    const session = this.atStep(sessionId, 'game');
    const now = this.now();
    this.run(() => {
      this.logStep(session.id, 'game', result, null, { gameId: session.gameId }, now);
      if (result === 'dropped') this.finish(session, 'dropped', now);
      else this.advance(session, this.studyOf(session).study, 'game', now);
    });
    return this.record(sessionId).step;
  }

  /**
   * Ends a seated session because the server stopped its game (shown as the study's onInterrupted).
   * `at` is when that happened, if not now (recovery gives the time of the game's last stored row).
   */
  interrupt(sessionId: string, at?: number): void {
    const current = this.record(sessionId);
    if (current.step === 'done') return;
    const session = this.atStep(sessionId, 'game');
    const now = at ?? this.now();
    this.run(() => {
      this.logStep(session.id, 'game', 'interrupted', null, { gameId: session.gameId }, now);
      this.finish(session, 'interrupted', now);
    });
  }

  /** The done screen of a finished session: title, lines, code and redirect. */
  finishFor(sessionId: string): Finish {
    const session = this.record(sessionId);
    if (session.step !== 'done') throw new Error(`Session ${sessionId} is not done; it is at ${session.step}.`);
    return this.finishOf(session);
  }

  // ---------------------------------------------------------------- studies and shutdown

  /** A paused study takes no new participants; those already in go on. Returns false for an unknown study. */
  pauseStudy(studyId: string): boolean {
    return this.db.studies.setPaused(studyId, true);
  }

  resumeStudy(studyId: string): boolean {
    return this.db.studies.setPaused(studyId, false);
  }

  isPaused(studyId: string): boolean {
    return this.db.studies.isPaused(studyId);
  }

  /** From now on new participants are turned away as if every study were paused (at shutdown). */
  stopAccepting(): void {
    this.accepting = false;
  }

  get isAccepting(): boolean {
    return this.accepting;
  }

  // ---------------------------------------------------------------- internals

  private create(loaded: LoadedStudy, ids: ParticipantIds, request: CreateSessionRequest, problems: DeviceProblem[], now: number): string {
    const { study } = loaded;
    const conditionId = chooseCondition(study.conditions.assign, study.conditions.list, this.db.sessions.balanceCounts(study.id), this.random);
    const id = newSessionId();
    this.db.sessions.insert({
      id,
      studyId: study.id,
      platform: study.platform.kind,
      participantId: ids.participantId,
      platformIds: ids.extra,
      conditionId,
      step: firstStep(study.steps),
      tab: request.tab,
      device: request.device,
      deviceProblems: problems,
      studyHash: this.catalog.versionHash(study.id),
      at: now,
    });
    return id;
  }

  /**
   * Resumes a session opened again. A new tab takes it over, unless `keepTab`: a device that
   * cannot play opened it at a step that needs a computer, and the tab it is open in (waiting or
   * playing, perhaps) goes on undisturbed. Only the open is counted then.
   */
  private resume(existing: SessionRecord, ids: ParticipantIds, request: CreateSessionRequest, keepTab: boolean, now: number): string {
    const { id } = existing;
    if (existing.tab !== request.tab && !keepTab) {
      this.db.connections.add({ sessionId: id, gameId: null, place: 'http', kind: 'takeover', at: now, detail: { tab: request.tab, previousTab: existing.tab } });
      const event = { sessionId: id, tab: request.tab, previousTab: existing.tab };
      this.queued.push(() => this.events.emit('takeover', event));
    }
    this.db.sessions.opened(id, keepTab ? null : request.tab, now);
    if (JSON.stringify(ids.extra) !== JSON.stringify(existing.platformIds)) this.db.sessions.setPlatformIds(id, ids.extra, now);
    return id;
  }

  private tokenFor(sessionId: string, presented: string | null, now: number): string {
    if (presented && this.db.tokens.sessionFor(hashToken(presented)) === sessionId) return presented;
    const token = newToken();
    this.db.tokens.add(hashToken(token), sessionId, now);
    return token;
  }

  private consent(session: SessionRecord, study: Study, request: Submission<'consent'>, now: number): void {
    this.logStep(session.id, 'consent', request.agreed ? 'agreed' : 'declined', request.timing, null, now);
    if (request.agreed) this.advance(session, study, 'consent', now);
    else this.finish(session, 'declined', now);
  }

  /**
   * Answers to the questions before or after the game. With `page` (questions on several pages)
   * the answers to that page are saved, replacing earlier answers to the same questions, and the
   * step stays where it is, so the main measures are kept even if the participant leaves before
   * the last page. The last page, or a submission without a page, finishes the step once every
   * page's answers are in.
   */
  private answers(session: SessionRecord, study: Study, request: Submission<'pre'> | Submission<'post'>, now: number): void {
    const part = request.step;
    const questions = study.questions[part];
    const page = request.page;
    const checked = validateAnswers(questions, request.answers, page === undefined ? {} : { page });
    if (!checked.ok) throw fail('invalid', { problems: checked.problems });
    const answered = questions.filter((q) => q.id in checked.answers);
    this.db.answers.addAll(session.id, part, checked.answers, attentionResults(answered, checked.answers), now);
    const lastPage = Math.max(1, ...questions.map((q) => q.page));
    if (page !== undefined && page < lastPage) return;
    // The step ends only with every page answered: the pages saved before, and this one.
    const all = page === undefined ? checked : validateAnswers(questions, { ...this.db.answers.saved(session.id, part) });
    if (!all.ok) throw fail('invalid', { problems: all.problems });
    const attention = attentionResults(questions, all.answers);
    this.logStep(session.id, part, 'answered', request.timing, attention.length ? { attention } : null, now);
    this.advance(session, study, part, now);
  }

  /**
   * One try at the quiz. `attempt` says which try the browser sent: a request resent after its
   * response was lost is for a try already graded, so it is not graded again (which could end the
   * session with failed_quiz on answers the participant never saw feedback for); the browser gets
   * the session as it is, with the feedback of that try. Only answers to this quiz's questions
   * are kept, whatever else the request holds.
   */
  private quiz(session: SessionRecord, study: Study, request: Submission<'quiz'>, now: number): void {
    const attempt = session.quizAttempts + 1;
    if (request.attempt !== undefined && request.attempt !== attempt) return;
    const questions = studyQuiz(study, this.catalog.rules(session.studyId, session.conditionId));
    const asked = new Set(questions.map((q) => q.id));
    const answers = Object.fromEntries(Object.entries(request.answers).filter(([id]) => asked.has(id)));
    const grade = gradeQuiz(questions, answers);
    const feedback: QuizFeedback = { passed: grade.passed, wrong: grade.wrong };
    this.db.sessions.quizAttempt(session.id, attempt, feedback, now);
    this.logStep(session.id, 'quiz', grade.passed ? 'passed' : 'failed', request.timing, {
      attempt,
      answers,
      right: grade.right,
      total: grade.total,
      wrong: grade.wrong.map((w) => w.id),
    }, now);
    if (grade.passed) this.advance(session, study, 'quiz', now);
    else if (attempt >= study.quiz.attempts) this.finish(session, 'failed_quiz', now);
  }

  /** Goes to the step after `from`; reaching done this way means the study was completed. */
  private advance(session: SessionRecord, study: Study, from: StepName, now: number): void {
    const next = nextStep(study.steps, from);
    if (next === null || next === 'done') this.finish(session, 'completed', now);
    else this.db.sessions.moveTo(session.id, next, now);
  }

  private finish(session: SessionRecord, outcome: Outcome, now: number, reason: NoGroupReason | null = null): void {
    this.db.sessions.finish(session.id, outcome, now, reason);
    this.logStep(session.id, 'done', outcome, null, null, now);
    const event = { sessionId: session.id, studyId: session.studyId, outcome };
    this.queued.push(() => this.events.emit('ended', event));
  }

  private logStep(sessionId: string, step: StepName, result: string, timing: StepRequest['timing'] | null, data: unknown, now: number): void {
    this.db.steps.add({ sessionId, step, result, shownAt: timing?.shownAt ?? null, doneAt: timing?.doneAt ?? null, serverAt: now, data });
  }

  /** Runs `fn` in one transaction, then sends the events it queued. */
  private run<T>(fn: () => T): T {
    let result: T;
    try {
      result = this.db.transaction(fn);
    } catch (error) {
      this.queued = [];
      throw error;
    }
    const queued = this.queued;
    this.queued = [];
    for (const send of queued) send();
    return result;
  }

  private viewOf(session: SessionRecord): SessionView {
    return { sessionId: session.id, config: this.catalog.publicConfig(session.studyId, session.conditionId), ...this.stepView(session) };
  }

  private stepView(session: SessionRecord): StepView {
    switch (session.step) {
      case 'pre':
      case 'post':
        return { step: session.step, saved: this.db.answers.saved(session.id, session.step) };
      case 'quiz': {
        const attempts = this.studyOf(session).study.quiz.attempts;
        return { step: 'quiz', quiz: { attemptsUsed: session.quizAttempts, attemptsLeft: Math.max(0, attempts - session.quizAttempts), last: session.quizFeedback } };
      }
      case 'game':
        return { step: 'game', game: { roomId: session.gameRoomId!, gameId: session.gameId!, seat: session.seat! } };
      case 'done':
        return { step: 'done', finish: this.finishOf(session) };
      default:
        return { step: session.step };
    }
  }

  private finishOf(session: SessionRecord): Finish {
    const ids: ParticipantIds = { participantId: session.participantId, extra: session.platformIds };
    const after = {
      participant_id: session.participantId,
      player_id: session.playerId ?? '',
      game_id: session.gameId ?? '',
      condition: session.conditionId,
      session_id: session.id,
    };
    return finishFor(this.studySeenBy(session), session.outcome!, ids, after, session.outcomeReason);
  }

  /**
   * The study as this session saw it (its version: codes, links, pay), or the current file when
   * the version is not known. A finished session's done screen shows the codes of its version.
   */
  private studySeenBy(session: SessionRecord): Study {
    const hash = session.studyHash;
    if (hash === null) return this.studyOf(session).study;
    let study = this.seen.get(hash);
    if (!study) {
      study = this.db.studies.version(session.studyId, hash)?.study ?? this.studyOf(session).study;
      this.seen.set(hash, study);
    }
    return study;
  }

  private studyOf(session: SessionRecord): LoadedStudy {
    const loaded = this.catalog.study(session.studyId);
    if (!loaded) throw fail('unknown_study');
    return loaded;
  }

  private record(sessionId: string): SessionRecord {
    const session = this.db.sessions.byId(sessionId);
    if (!session) throw new Error(`There is no session ${sessionId}.`);
    return session;
  }

  /** A session that must be at `step` for a room's call to make sense. */
  private atStep(sessionId: string, step: StepName): SessionRecord {
    const session = this.record(sessionId);
    if (session.step !== step) throw new Error(`Session ${sessionId} is at ${session.step}, not ${step}.`);
    return session;
  }
}

function waited(session: SessionRecord, now: number): number {
  return Math.round((now - (session.queueArrivedAt ?? session.stepAt)) / 1000);
}

/** A connections row for a device the study cannot be played on: what is wrong, and the device. */
function deviceRefusal(problems: readonly DeviceProblem[], request: CreateSessionRequest): Record<string, unknown> {
  return { problems: problems.map((p) => p.kind), canFix: problems.every((p) => p.canFix), tab: request.tab, device: request.device };
}
