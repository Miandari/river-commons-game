// An in-memory stand-in for the server's session API and queue room, for the client tests and the
// mock flow page (dev/screens-flow.html). It follows the shared contract: sessions keyed by the
// participant id, steps in the study's order, answers checked with validateAnswers, the newest tab
// owns the session. It is not the server: the quiz passes or fails as told, and the queue is scripted.
import {
  apiError,
  deviceProblems,
  validateAnswers,
  type Answers,
  type ApiError,
  type CreateSessionRequest,
  type CreateSessionResponse,
  type Finish,
  type GameTicket,
  type NoGroupReason,
  type Outcome,
  type PublicStudyConfig,
  type Question,
  type QueueClientMessage,
  type QuizFeedback,
  type SessionView,
  type StepName,
  type StepRequest,
} from '@river/shared';
import type { ApiResult, Auth, SessionApi } from '../src/net/api.js';
import type { QueueConnection, QueueConnector, QueueHandlers } from '../src/net/queue.js';

export interface MockSession {
  token: string;
  sessionId: string;
  participant: string;
  tab: string;
  step: StepName;
  outcome: Outcome | null;
  /** Why a no_group session ended. */
  reason: NoGroupReason | null;
  quizTries: number;
  lastQuiz: QuizFeedback | null;
  game: GameTicket | null;
  submitted: StepRequest[];
  /** Answers saved page by page (questions on several pages), per step. */
  saved: Partial<Record<'pre' | 'post', Answers>>;
}

export interface MockServerOptions {
  config: PublicStudyConfig;
  finishes: Record<Outcome, Finish>;
  /** The no_group done screen for each reason; without it every no_group reads as timed out. */
  noGroup?: Record<NoGroupReason, Finish>;
  /** What a quiz try that is not all right gets back. */
  quizFeedback: QuizFeedback;
  /** How many quiz tries fail before one passes. */
  failingQuizTries?: number;
}

type Failure = { ok: false; kind: 'network'; detail: string } | { ok: false; kind: 'api'; status: number; error: ApiError };

export class MockServer implements SessionApi {
  readonly sessions = new Map<string, MockSession>();
  /** Every call, in order, for tests to look at. */
  readonly calls: { method: 'create' | 'get' | 'submit'; auth: Auth | null; body: unknown }[] = [];
  private failures: Failure[] = [];
  private lostAnswers = 0;

  constructor(readonly options: MockServerOptions) {}

  /** The next calls fail like this, one call per entry, before the server answers normally again. */
  failNext(...failures: Failure[]): void {
    this.failures.push(...failures);
  }

  /** The next `count` submissions are done here, but their answers never reach the browser (a network error). */
  loseAnswers(count = 1): void {
    this.lostAnswers += count;
  }

  static network(): Failure {
    return { ok: false, kind: 'network', detail: 'offline' };
  }

  static error(code: ApiError['error'], status = 500): Failure {
    return { ok: false, kind: 'api', status, error: apiError(code) };
  }

  session(token: string): MockSession | undefined {
    return this.sessions.get(token);
  }

  async create(request: CreateSessionRequest, token: string | null = null): Promise<ApiResult<CreateSessionResponse>> {
    this.calls.push({ method: 'create', auth: token ? { token, tab: request.tab } : null, body: request });
    const failed = this.failures.shift();
    if (failed) return failed;
    const { platform } = this.options.config;
    const param = platform.idParams[0]!;
    const participant = new URLSearchParams(request.query).get(param)?.trim();
    if (!participant) {
      const error = apiError('bad_link', {
        idErrors: [{ problem: 'missing', param, message: `The ${param} is missing.`, detail: `${param} is missing from the link` }],
        platform,
      });
      return { ok: false, kind: 'api', status: 400, error };
    }
    const existing = [...this.sessions.values()].find((s) => s.participant === participant);
    const session = existing ?? this.newSession(participant);
    session.tab = request.tab;
    // As the server: what stands in the way on this device, without ending the session for it.
    const problems = deviceProblems(this.options.config.device, request.device);
    return { ok: true, value: { token: session.token, resumed: existing !== undefined, session: this.view(session), deviceProblems: problems } };
  }

  async get(auth: Auth): Promise<ApiResult<SessionView>> {
    this.calls.push({ method: 'get', auth, body: null });
    const failed = this.failures.shift();
    if (failed) return failed;
    const session = this.owned(auth);
    if ('error' in session) return session.error;
    return { ok: true, value: this.view(session) };
  }

  async submit(auth: Auth, request: StepRequest): Promise<ApiResult<SessionView>> {
    this.calls.push({ method: 'submit', auth, body: request });
    const failed = this.failures.shift();
    if (failed) return failed;
    const answer = this.handle(auth, request);
    if (this.lostAnswers > 0) {
      this.lostAnswers -= 1;
      return MockServer.network();
    }
    return answer;
  }

  private handle(auth: Auth, request: StepRequest): ApiResult<SessionView> {
    const session = this.owned(auth);
    if ('error' in session) return session.error;
    if (request.step !== session.step) return { ok: false, kind: 'api', status: 409, error: apiError('wrong_step', { step: session.step }) };
    const { config } = this.options;

    switch (request.step) {
      case 'consent':
        if (!request.agreed) return this.end(session, request, 'declined');
        break;
      case 'pre':
      case 'post': {
        // As the server: a page below the last is saved and the step stays; the last page, or no
        // page, finishes the step once every page's answers are in.
        const questions = config.questions[request.step] as readonly Question[];
        const page = request.page;
        const checked = validateAnswers(questions, request.answers, page === undefined ? {} : { page });
        if (!checked.ok) return { ok: false, kind: 'api', status: 422, error: apiError('invalid', { problems: checked.problems }) };
        const saved = { ...session.saved[request.step], ...checked.answers };
        session.saved[request.step] = saved;
        const lastPage = Math.max(1, ...questions.map((q) => q.page));
        if (page !== undefined && page < lastPage) {
          session.submitted.push(request);
          return { ok: true, value: this.view(session) };
        }
        const all = page === undefined ? checked : validateAnswers(questions, saved);
        if (!all.ok) return { ok: false, kind: 'api', status: 422, error: apiError('invalid', { problems: all.problems }) };
        if (request.step === 'post') return this.end(session, request, 'completed');
        break;
      }
      case 'quiz': {
        // As the server: a try that is not the next one (a request sent again after its answer was
        // lost) is not graded again; the browser gets the session as it is.
        if (request.attempt !== undefined && request.attempt !== session.quizTries + 1) return { ok: true, value: this.view(session) };
        session.quizTries += 1;
        if (session.quizTries <= (this.options.failingQuizTries ?? 0)) {
          session.submitted.push(request);
          session.lastQuiz = this.options.quizFeedback;
          if (session.quizTries >= config.quiz.attempts) return this.end(session, null, 'failed_quiz');
          return { ok: true, value: this.view(session) };
        }
        session.lastQuiz = null;
        break;
      }
      default:
        break;
    }
    session.submitted.push(request);
    session.step = this.after(session.step);
    return { ok: true, value: this.view(session) };
  }

  /** The queue seats the session in a game. */
  seat(token: string): GameTicket {
    const session = this.sessions.get(token)!;
    const ticket = { roomId: `room-${session.sessionId}`, gameId: 'mock-01-0001', seat: 1 };
    session.step = 'game';
    session.game = ticket;
    return ticket;
  }

  /** The game ended: the session moves on to the questions after it (or done). */
  endGame(token: string): void {
    const session = this.sessions.get(token)!;
    session.step = this.after('game');
    if (session.step === 'done') session.outcome = 'completed';
  }

  /** The queue let the session go without a game: the participant left, or the wait ran out. */
  release(token: string, reason: NoGroupReason = 'timed_out'): void {
    const session = this.sessions.get(token)!;
    session.step = 'done';
    session.outcome = 'no_group';
    session.reason = reason;
  }

  private newSession(participant: string): MockSession {
    const n = this.sessions.size + 1;
    const session: MockSession = {
      token: `token-${n}`,
      sessionId: `s-${n}`,
      participant,
      tab: '',
      step: this.options.config.steps[0]!,
      outcome: null,
      reason: null,
      quizTries: 0,
      lastQuiz: null,
      game: null,
      submitted: [],
      saved: {},
    };
    this.sessions.set(session.token, session);
    return session;
  }

  private owned(auth: Auth): MockSession | { error: Failure } {
    const session = this.sessions.get(auth.token);
    if (!session) return { error: { ok: false, kind: 'api', status: 401, error: apiError('no_session') } };
    if (session.tab !== auth.tab) return { error: { ok: false, kind: 'api', status: 409, error: apiError('taken_over') } };
    return session;
  }

  private end(session: MockSession, request: StepRequest | null, outcome: Outcome): ApiResult<SessionView> {
    if (request) session.submitted.push(request);
    session.step = 'done';
    session.outcome = outcome;
    return { ok: true, value: this.view(session) };
  }

  private after(step: StepName): StepName {
    const steps = this.options.config.steps;
    return steps[steps.indexOf(step) + 1] ?? 'done';
  }

  private view(session: MockSession): SessionView {
    const { config, finishes } = this.options;
    const base = { sessionId: session.sessionId, config };
    switch (session.step) {
      case 'pre':
      case 'post':
        return { ...base, step: session.step, saved: session.saved[session.step] ?? null };
      case 'quiz':
        return {
          ...base,
          step: 'quiz',
          quiz: { attemptsUsed: session.quizTries, attemptsLeft: config.quiz.attempts - session.quizTries, last: session.lastQuiz },
        };
      case 'game':
        return { ...base, step: 'game', game: session.game! };
      case 'done': {
        const byReason = session.outcome === 'no_group' && session.reason ? this.options.noGroup?.[session.reason] : undefined;
        return { ...base, step: 'done', finish: byReason ?? finishes[session.outcome ?? 'completed'] };
      }
      default:
        return { ...base, step: session.step };
    }
  }
}

/** A queue room the test or page drives by hand: it records what the browser sends. */
export class MockQueue {
  handlers: QueueHandlers | null = null;
  readonly sent: QueueClientMessage[] = [];
  joins = 0;
  closed = false;
  /** False makes send() report that there is no connection. */
  connected = true;

  readonly connect: QueueConnector = (_options, handlers): QueueConnection => {
    this.joins += 1;
    this.closed = false;
    this.handlers = handlers;
    handlers.onConnection('connecting');
    return {
      send: (message) => {
        if (!this.connected) return false;
        this.sent.push(message);
        return true;
      },
      close: () => {
        this.closed = true;
      },
    };
  };
}
