// Sessions for tests, two ways: straight through the SessionService on an in-memory database
// (fast, with a clock the test moves), or through the HTTP API of a running test server.
import { API_PATHS, bearer, TAB_HEADER, type CreateSessionRequest, type CreateSessionResponse, type DeviceInfo, type SessionView, type StepName, type StepRequest } from '@river/shared';
import { Catalog } from '../../src/config/catalog.js';
import { syncCatalog } from '../../src/config/sync.js';
import { Db } from '../../src/db/index.js';
import type { ServerDeps } from '../../src/deps.js';
import { memoryLogger, type LogLine } from '../../src/log.js';
import { SessionService } from '../../src/sessions/service.js';
import { makeConfigDir, type TestStudyId } from './config.js';
import { DESKTOP, linkQuery, newTab, submission } from './participants.js';

export class Clock {
  constructor(public t = 1_750_000_000_000) {}
  readonly now = (): number => this.t;
  advance(ms: number): void {
    this.t += ms;
  }
}

export interface Harness {
  db: Db;
  catalog: Catalog;
  sessions: SessionService;
  clock: Clock;
  log: LogLine[];
  configDir: string;
}

/** A SessionService on an in-memory database with the test config. */
export function serviceHarness(options: { random?: () => number; configDir?: string } = {}): Harness {
  const configDir = options.configDir ?? makeConfigDir();
  const loaded = Catalog.load(configDir);
  if (!loaded.ok) throw new Error(loaded.report.problems.join('\n'));
  const db = Db.open(':memory:');
  const clock = new Clock();
  const log = memoryLogger();
  syncCatalog(db, loaded.catalog, clock.now());
  const sessions = new SessionService({ db, catalog: loaded.catalog, log, now: clock.now, ...(options.random ? { random: options.random } : {}) });
  return { db, catalog: loaded.catalog, sessions, clock, log: log.lines, configDir };
}

/** A participant with their browser: the token and tab to send. */
export interface Participant {
  token: string;
  tab: string;
  sessionId: string;
  opened: CreateSessionResponse;
}

export interface OpenOptions {
  /** The link's query; a fresh participant on the study's platform by default. */
  query?: string;
  tab?: string;
  device?: DeviceInfo;
  token?: string | null;
}

/** Opens a study link through the service. */
export function openSession(h: Harness, study: TestStudyId | string, options: OpenOptions = {}): Participant {
  const request = openRequest(h.catalog, study, options);
  const opened = h.sessions.open(request, options.token ?? null);
  return { token: opened.token, tab: request.tab, sessionId: opened.session.sessionId, opened };
}

export function openRequest(catalog: Catalog, study: string, options: OpenOptions = {}): CreateSessionRequest {
  const loaded = catalog.requireStudy(study);
  return { study, query: options.query ?? linkQuery(loaded.study), device: options.device ?? DESKTOP, tab: options.tab ?? newTab() };
}

/** Finishes steps with valid submissions until the session is at `target` (waiting at the latest). */
export function walkTo(h: Harness, p: Participant, target: StepName): SessionView {
  let view = h.sessions.view(p.token, p.tab);
  while (view.step !== target) {
    const session = h.sessions.get(p.sessionId)!;
    const study = h.catalog.requireStudy(session.studyId).study;
    view = h.sessions.submitStep(p.token, p.tab, submission(view.step, study, h.catalog.rules(session.studyId, session.conditionId)));
  }
  return view;
}

// ---------------------------------------------------------------- over HTTP

export interface Reply<T> {
  status: number;
  body: T;
  headers: Headers;
}

/** The session API of a running server, as the browser calls it. */
export class ApiClient {
  constructor(readonly url: string) {}

  open(request: CreateSessionRequest, token?: string): Promise<Reply<CreateSessionResponse>> {
    return this.call('POST', API_PATHS.session, { body: request, ...(token ? { token } : {}) });
  }

  view(token: string, tab: string): Promise<Reply<SessionView>> {
    return this.call('GET', API_PATHS.session, { token, tab });
  }

  step(token: string, tab: string, request: StepRequest): Promise<Reply<SessionView>> {
    return this.call('POST', API_PATHS.step, { token, tab, body: request });
  }

  async call<T>(method: string, path: string, options: { token?: string; tab?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<Reply<T>> {
    const headers: Record<string, string> = { ...options.headers };
    if (options.token) headers.authorization = bearer(options.token);
    if (options.tab) headers[TAB_HEADER] = options.tab;
    if (options.body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(`${this.url}${path}`, {
      method,
      headers,
      ...(options.body !== undefined ? { body: typeof options.body === 'string' ? options.body : JSON.stringify(options.body) } : {}),
    });
    const text = await response.text();
    const type = response.headers.get('content-type') ?? '';
    return { status: response.status, body: (type.includes('json') ? JSON.parse(text) : text) as T, headers: response.headers };
  }
}

/**
 * Opens a fresh participant's link over HTTP and walks them to `target` (default waiting), as a
 * browser would. For room tests: the token and tab are what the browser passes to the rooms.
 */
export async function httpParticipant(
  server: { url: string; deps: ServerDeps },
  study: TestStudyId | string,
  target: StepName = 'waiting',
  options: OpenOptions = {},
): Promise<Participant & { view: SessionView }> {
  const { catalog, sessions } = server.deps;
  const api = new ApiClient(server.url);
  const request = openRequest(catalog, study, options);
  const opened = await api.open(request, options.token ?? undefined);
  if (opened.status >= 300) throw new Error(`Opening the link failed: ${JSON.stringify(opened.body)}`);
  const { token } = opened.body;
  let view = opened.body.session;
  while (view.step !== target) {
    // The browser's copy of the settings hides some fields, so take the rules from the server.
    const session = sessions.get(view.sessionId)!;
    const loaded = catalog.requireStudy(session.studyId);
    const reply = await api.step(token, request.tab, submission(view.step, loaded.study, catalog.rules(session.studyId, session.conditionId)));
    if (reply.status !== 200) throw new Error(`The ${view.step} step failed for ${view.sessionId}: ${JSON.stringify(reply.body)}`);
    view = reply.body;
  }
  return { token, tab: request.tab, sessionId: view.sessionId, opened: opened.body, view };
}

/**
 * Seats waiting participants of one study and condition in a new game row (seats 1, 2...), as the
 * rooms do. Returns the game id.
 */
export function seatInGame(h: Pick<Harness, 'db' | 'catalog' | 'sessions'> & { clock?: Clock }, participants: readonly Participant[], roomId = 'room-1'): string {
  const first = h.sessions.get(participants[0]!.sessionId)!;
  const { settings, map } = h.catalog.rules(first.studyId, first.conditionId);
  const players = participants.map((p, i) => ({ seat: i + 1, sessionId: p.sessionId, isBot: false, policy: null, letter: String.fromCharCode(65 + i) }));
  const gameId = h.db.games.create({ studyId: first.studyId, conditionId: first.conditionId, roomId, settings, map, seed: 7, at: h.clock?.t ?? Date.now() }, players);
  participants.forEach((p, i) => h.sessions.seat(p.sessionId, { gameId, roomId, seat: i + 1 }));
  return gameId;
}
