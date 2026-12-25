// The participant's session in this tab: which screen to show, always taken from the server's
// StepView, so a refresh or a second visit lands on the same screen. Plain TypeScript with a
// subscribe/getState pair for React; the network and the browser come in through `deps`.
import {
  deviceProblems,
  needsAComputer,
  type AnswerProblem,
  type ApiError,
  type DeviceInfo,
  type DeviceProblem,
  type GameTicket,
  type IdError,
  type PausedWhy,
  type PublicPlatform,
  type SessionView,
  type StepRequest,
} from '@river/shared';
import type { ApiResult, Auth, SessionApi } from '../net/api.js';
import { backoff, Waker } from './retry.js';
import { clearStep, clearToken, loadToken, markOpened, saveToken, startDrafts } from './storage.js';

/** The id field a researcher fills in on the start screen of a lab study. */
export interface TypedIdField {
  param: string;
  label: string;
}

export type Screen =
  /** Talking to the server for the first time. */
  | { name: 'opening' }
  /** A lab study: the researcher types the participant id. `error` says what was wrong with the last one. */
  | { name: 'typed_id'; field: TypedIdField; error: string | null; busy: boolean }
  /** Something the participant can fix where they are (a narrow window). Goes on by itself once fixed. */
  | { name: 'device_check'; session: SessionView; problems: DeviceProblem[] }
  /**
   * A phone or tablet. The session stays where it is (a device never ends it), so the same link
   * goes on from here on a computer.
   */
  | { name: 'device'; session: SessionView; problems: DeviceProblem[] }
  | { name: 'step'; session: SessionView }
  | { name: 'taken_over' }
  /** `why` and `platform` come with the server's answer (left out by older servers). */
  | { name: 'paused'; message: string; why: PausedWhy | null; platform: PublicPlatform | null }
  | { name: 'error'; title: string; lines: string[]; canRetry: boolean };

export interface FlowState {
  screen: Screen;
  /** Set while the server cannot be reached and the next try is waiting. */
  reconnecting: { attempt: number; nextTryAt: number } | null;
  /** One short line about what just happened, cleared when the screen changes. */
  notice: string | null;
}

export type SubmitResult =
  /** The server has it (or the flow moved on in another way); nothing more to show on this screen. */
  | { ok: true }
  /** What to change, by question id ('' for the whole page). */
  | { ok: false; problems: AnswerProblem[] };

export interface ControllerDeps {
  studyId: string;
  /** The link's query string (location.search). */
  query: string;
  tab: string;
  api: SessionApi;
  device(): DeviceInfo;
  /** Puts a new query string in the address bar without a reload (after a lab id is typed). */
  replaceQuery(query: string): void;
  now(): number;
  /**
   * When this tab last showed this study before the page loaded (kept in sessionStorage, so a
   * refresh keeps it), or null in a new tab or browser.
   */
  lastShownAt: number | null;
}

export const NOTICES = {
  resumed: 'You are back where you left off.',
  /** Over the questions after the game, when the game room no longer took this tab. */
  gameOver: 'The game is over.',
} as const;

/** Away at least this long (or in a new tab or browser) before "You are back where you left off." is worth saying. */
export const AWAY_NOTICE_MS = 60_000;

const NOTHING_LOST = 'Nothing you have done is lost.';

export class SessionController {
  private state: FlowState = { screen: { name: 'opening' }, reconnecting: null, notice: null };
  private listeners = new Set<() => void>();
  private waker = new Waker();
  private token: string | null = null;
  private query: string;
  /** Each operation that may change the screen gets a number; a slower, older one is then ignored. */
  private latest = 0;
  private disposed = false;
  private deviceChecked = false;
  /** The first start of this page: the only one that can be a return after time away. */
  private firstStart = true;
  /** A quiet check for a takeover is on its way. */
  private checking = false;

  constructor(private readonly deps: ControllerDeps) {
    this.query = deps.query;
  }

  // ---------------------------------------------------------------- for React

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getState = (): FlowState => this.state;

  get auth(): Auth | null {
    return this.token ? { token: this.token, tab: this.deps.tab } : null;
  }

  dispose(): void {
    this.disposed = true;
    this.waker.wake();
    this.listeners.clear();
  }

  // ---------------------------------------------------------------- actions

  /** Opens the session for the study link: creates it, or resumes it for these ids. */
  readonly start = async (): Promise<void> => {
    const op = ++this.latest;
    // The token kept from before goes back, so a refresh keeps it instead of being given a new one.
    const kept = this.token ?? loadToken(this.deps.studyId);
    const result = await this.retrying(() => this.deps.api.create({ study: this.deps.studyId, query: this.query, device: this.deps.device(), tab: this.deps.tab }, kept));
    if (op !== this.latest) return;
    if (result.ok) {
      const cameBack = this.firstStart && this.wasAway();
      this.firstStart = false;
      this.token = result.value.token;
      saveToken(this.deps.studyId, result.value.token);
      markOpened(this.deps.studyId, this.deps.tab, this.deps.now());
      const { session, resumed, deviceProblems: problems } = result.value;
      // A lab computer is shared: drafts stay with this tab, and the last person's are removed.
      startDrafts(session.sessionId, session.config.platform.kind === 'lab' ? 'session' : 'local');
      const firstStep = session.config.steps[0];
      this.show(session, resumed && cameBack && session.step !== firstStep ? NOTICES.resumed : null, problems);
      return;
    }
    this.showCreateError(result.error);
  };

  /** A lab study: start with the id the researcher typed. */
  readonly startWithTypedId = async (field: TypedIdField, id: string): Promise<void> => {
    const params = new URLSearchParams(this.query);
    params.set(field.param, id.trim());
    this.query = `?${params.toString()}`;
    this.set({ screen: { name: 'typed_id', field, error: null, busy: true } });
    await this.start();
    if (this.state.screen.name !== 'typed_id' && this.state.screen.name !== 'error') this.deps.replaceQuery(this.query);
  };

  /** Asks the server for the current step. `notice` is shown with the result. */
  readonly refresh = (notice: string | null = null): Promise<void> => this.load(() => notice);

  /**
   * The game room refused this tab (an old tab, or the session moved on from the game), or the
   * room is gone: asks the server where the session is now. Another tab shows the takeover screen,
   * the done screen says how the game ended (also a game the server had to stop), and the
   * questions after the game get a line that it is over.
   */
  readonly afterRefusedGame = (): Promise<void> => this.load((session) => (session.step === 'post' ? NOTICES.gameOver : null));

  /** Finishes the current step. Problems come back for the screen to show next to the answers. */
  readonly submit = async (request: StepRequest): Promise<SubmitResult> => {
    const auth = this.auth;
    const current = this.state.screen.name === 'step' ? this.state.screen.session : null;
    if (!auth || !current) return { ok: true };
    const op = ++this.latest;
    const result = await this.retrying(() => this.deps.api.submit(auth, request));
    if (op !== this.latest) return { ok: true };
    if (result.ok) {
      // A step's drafts go once the session has moved past it. A quiz try that was not all right
      // stays on the quiz, and the next try starts from the right answers of this one.
      if (result.value.step !== request.step) clearStep(current.sessionId, request.step);
      this.show(result.value);
      return { ok: true };
    }
    const { error } = result;
    switch (error.error) {
      case 'invalid':
        return { ok: false, problems: error.problems?.length ? error.problems : [{ id: '', message: error.message }] };
      case 'wrong_step':
        await this.refresh(error.message);
        return { ok: true };
      case 'server':
      case 'too_many_requests':
        return { ok: false, problems: [{ id: '', message: error.message }] };
      default:
        this.showSessionError(error);
        return { ok: true };
    }
  };

  /**
   * Another tab may have taken the session over. Screens that talk to the server only when the
   * participant presses something would not know until then, so this asks quietly (when this tab
   * comes back into view, or another tab opens the study). Only a takeover changes the screen: any
   * other answer, or none, leaves it as it is. The waiting room and the game are told by their own
   * connection, and the done screen keeps showing the code.
   */
  readonly checkTakeover = async (): Promise<void> => {
    const auth = this.auth;
    const screen = this.state.screen;
    if (!auth || this.checking || this.disposed || screen.name !== 'step') return;
    if (screen.session.step === 'waiting' || screen.session.step === 'game' || screen.session.step === 'done') return;
    const op = this.latest;
    this.checking = true;
    try {
      const result = await this.deps.api.get(auth);
      // Something else changed the screen meanwhile: that answer counts, not this one.
      if (op !== this.latest || this.state.screen !== screen) return;
      if (!result.ok && result.kind === 'api' && result.error.error === 'taken_over') this.showTakenOver();
    } finally {
      this.checking = false;
    }
  };

  /** Another tab has the session: take it back to this one. */
  readonly takeBack = (): Promise<void> => {
    this.set({ screen: { name: 'opening' } });
    return this.start();
  };

  readonly showTakenOver = (): void => {
    ++this.latest;
    this.set({ screen: { name: 'taken_over' } });
  };

  /** The queue seated this participant: the game step, as the server's seated message gives it. */
  readonly enterGame = (game: GameTicket): void => {
    const screen = this.state.screen;
    if (screen.name !== 'step') return;
    ++this.latest;
    const { sessionId, config } = screen.session;
    this.set({ screen: { name: 'step', session: { sessionId, config, step: 'game', game } } });
  };

  /** The window changed size: a narrow window that is now wide enough goes on. */
  readonly recheckDevice = (): void => {
    const screen = this.state.screen;
    if (screen.name === 'device_check') this.show(screen.session);
  };

  /** Stops waiting and tries to reach the server now. */
  readonly retryNow = (): void => {
    this.waker.wake();
  };

  /** Tries again after an error or a pause: the current step if there is a session, else the link. */
  readonly retry = (): Promise<void> => {
    this.set({ screen: { name: 'opening' } });
    return this.auth ? this.refresh() : this.start();
  };

  // ---------------------------------------------------------------- internals

  private async load(noticeFor: (session: SessionView) => string | null): Promise<void> {
    const auth = this.auth;
    if (!auth) return this.start();
    const op = ++this.latest;
    const result = await this.retrying(() => this.deps.api.get(auth));
    if (op !== this.latest) return;
    if (result.ok) this.show(result.value, noticeFor(result.value));
    else this.showSessionError(result.error);
  }

  /**
   * Shows the session's step, or what stands in the way on this device. `reported` is the server's
   * device check (POST /api/session); otherwise, and after a resize, the same check runs here.
   */
  private show(session: SessionView, notice: string | null = null, reported?: DeviceProblem[]): void {
    // The steps up to the end of the game need a computer; the questions after and the done screen work anywhere.
    if (needsAComputer(session.step)) {
      const problems = reported ?? deviceProblems(session.config.device, this.deps.device());
      const mobile = problems.filter((p) => !p.canFix);
      if (mobile.length) return this.set({ screen: { name: 'device', session, problems: mobile } });
      const atStart = session.step === session.config.steps[0];
      if (problems.length && atStart && !this.deviceChecked) return this.set({ screen: { name: 'device_check', session, problems } });
    }
    this.deviceChecked = true;
    // The same game again (asked while its results are being saved, or Continue before they are):
    // the game screen stays as it is. A new screen object would give it new settings, and it
    // would join its room again.
    const shown = this.state.screen;
    if (shown.name === 'step' && sameGame(shown.session, session) && notice === null) return;
    this.set({ screen: { name: 'step', session }, notice });
  }

  /** A new tab or browser, or this tab after more than a minute away (not a quick refresh). */
  private wasAway(): boolean {
    const { lastShownAt } = this.deps;
    return lastShownAt === null || this.deps.now() - lastShownAt > AWAY_NOTICE_MS;
  }

  private showCreateError(error: ApiError): void {
    if (error.error === 'bad_link') {
      const field = typedIdField(error);
      if (field) {
        const tried = new URLSearchParams(this.query).get(field.param);
        return this.set({ screen: { name: 'typed_id', field, error: tried ? typedIdMessage(field, error.idErrors) : null, busy: false } });
      }
      return this.set({ screen: { name: 'error', title: 'This study link is not complete', lines: idMessages(error.idErrors, error.message), canRetry: false } });
    }
    if (error.error === 'unknown_study') return this.set({ screen: { name: 'error', title: 'There is no study here', lines: [error.message], canRetry: false } });
    this.showSessionError(error);
  }

  private showSessionError(error: ApiError): void {
    switch (error.error) {
      case 'taken_over':
        return this.showTakenOver();
      case 'study_paused':
        return this.set({ screen: { name: 'paused', message: error.message, why: error.why ?? null, platform: error.platform ?? null } });
      case 'no_session':
        this.token = null;
        clearToken(this.deps.studyId);
        if (this.query.replace(/^\?/, '')) {
          void this.start();
          return;
        }
        return this.set({ screen: { name: 'error', title: 'Your place could not be found', lines: [error.message], canRetry: false } });
      default:
        return this.set({
          screen: {
            name: 'error',
            title: error.error === 'server' ? 'The server had a problem' : 'Something went wrong',
            lines: [error.message, NOTHING_LOST],
            canRetry: true,
          },
        });
    }
  }

  /** Runs a call until it gets an answer, waiting longer between tries while the server is out of reach. */
  private async retrying<T>(call: () => Promise<ApiResult<T>>): Promise<Exclude<ApiResult<T>, { kind: 'network' }>> {
    for (let attempt = 1; ; attempt++) {
      const result = await call();
      const unreachable = !result.ok && result.kind === 'network';
      const busy = !result.ok && result.kind === 'api' && result.error.error === 'too_many_requests';
      if ((!unreachable && !busy) || this.disposed) {
        if (this.state.reconnecting) this.set({ reconnecting: null });
        return result as Exclude<ApiResult<T>, { kind: 'network' }>;
      }
      const wait = backoff(attempt);
      // Being told to slow down is not a lost connection, so that wait is quiet.
      if (unreachable) this.set({ reconnecting: { attempt, nextTryAt: this.deps.now() + wait } });
      await this.waker.sleep(wait);
    }
  }

  private set(change: Partial<FlowState>): void {
    if (this.disposed) return;
    const screenChanged = change.screen !== undefined && change.screen !== this.state.screen;
    this.state = { ...this.state, ...(screenChanged && change.notice === undefined ? { notice: null } : {}), ...change };
    for (const listener of this.listeners) listener();
  }
}

/** A lab study says in its bad_link answer (the study's `platform`) that ids are typed on the start screen. */
export function typedIdField(error: ApiError): TypedIdField | null {
  const { platform } = error;
  if (!platform || platform.idSource !== 'typed' || !platform.idParams[0]) return null;
  return { param: platform.idParams[0], label: platform.idLabel ?? 'Participant ID' };
}

/**
 * The participant's words for what is wrong with the ids in the link. Each message ends with what
 * to do, and that is often the same for every id ("Please open the study again from Prolific."),
 * so a shared ending is said once, after the list.
 */
export function idMessages(idErrors: IdError[] | undefined, fallback: string): string[] {
  const messages = [...new Set((idErrors ?? []).map((e) => e.message))];
  if (messages.length === 0) return [fallback];
  if (messages.length === 1) return messages;
  const sentences = messages.map((m) => m.split(/(?<=[.?])\s+/));
  const fromEnd = (parts: string[], i: number) => parts[parts.length - 1 - i];
  // The sentences every message ends with, leaving each at least one of its own.
  let shared = 0;
  while (sentences.every((parts) => parts.length > shared + 1 && fromEnd(parts, shared) === fromEnd(sentences[0]!, shared))) shared++;
  if (shared === 0) return messages;
  return [...sentences.map((parts) => parts.slice(0, -shared).join(' ')), sentences[0]!.slice(-shared).join(' ')];
}

/**
 * The typed-id screen is read by the researcher, so its message speaks to them rather than
 * repeating the participant's words ("ask the researcher to type it again").
 */
function typedIdMessage(field: TypedIdField, idErrors: IdError[] | undefined): string {
  const problem = idErrors?.find((e) => e.param === field.param)?.problem;
  if (problem === 'placeholder') return 'This looks like a placeholder, not an ID. Please type the participant\u2019s ID.';
  return 'This ID does not look right. It may use letters, digits, hyphens and underscores. Please check it and type it again.';
}

/** Both are the game step of the same session, in the same game room. */
function sameGame(a: SessionView, b: SessionView): boolean {
  return a.step === 'game' && b.step === 'game' && a.sessionId === b.sessionId && a.game.roomId === b.game.roomId && a.game.seat === b.game.seat;
}
