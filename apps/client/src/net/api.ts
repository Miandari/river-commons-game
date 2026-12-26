// The session HTTP API (SPEC 9) as the browser calls it. Every call says plainly how it ended: the
// server's answer, the server's error in its own words, or no answer at all (network), so the
// session can decide whether to show something or quietly try again.
import {
  API_ERRORS,
  API_PATHS,
  bearer,
  ERROR_MESSAGES,
  TAB_HEADER,
  type ApiError,
  type CreateSessionRequest,
  type CreateSessionResponse,
  type SessionView,
  type StepRequest,
} from '@river/shared';

/** The session's credentials. */
export interface Auth {
  token: string;
  tab: string;
}

export type ApiResult<T> =
  | { ok: true; value: T }
  /** The server answered with one of its errors. */
  | { ok: false; kind: 'api'; status: number; error: ApiError }
  /** No usable answer: offline, timed out, or a proxy in between could not reach the server. */
  | { ok: false; kind: 'network'; detail: string };

export interface SessionApi {
  /**
   * POST /api/session: create or resume the session for the link's ids. `token` is the one this
   * browser kept for the study, if any: the server keeps it when it belongs to the session (a
   * refresh), and gives a new one otherwise (another participant on a lab computer).
   */
  create(request: CreateSessionRequest, token?: string | null): Promise<ApiResult<CreateSessionResponse>>;
  /** GET /api/session: the current step. */
  get(auth: Auth): Promise<ApiResult<SessionView>>;
  /** POST /api/session/step: finish the current step; the answer is the next one. */
  submit(auth: Auth, request: StepRequest): Promise<ApiResult<SessionView>>;
}

/** Base for the HTTP API: always same-origin (Vite proxies /api in dev). */
export const API_BASE = '';

/** A request that has had no answer for this long is treated as lost. */
const TIMEOUT_MS = 15_000;

/** Statuses a proxy or load balancer sends when it cannot reach the server. */
const GATEWAY_STATUSES = new Set([502, 503, 504]);

/** One JSON request to the server, with the tab header and the bearer token when there is one (the play site's API uses it too). */
export interface JsonRequest {
  method: 'GET' | 'POST';
  /** The whole address (base and path). */
  url: string;
  body?: unknown;
  token?: string | null;
  tab: string;
  /** More headers (the play site's game token). */
  headers?: Record<string, string>;
}

export async function requestJson<T>(fetchFn: typeof fetch, request: JsonRequest): Promise<ApiResult<T>> {
  const { method, url, body, token, tab } = request;
  const headers: Record<string, string> = { Accept: 'application/json', [TAB_HEADER]: tab, ...request.headers };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = bearer(token);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetchFn(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
      cache: 'no-store',
    });
  } catch (error) {
    return { ok: false, kind: 'network', detail: controller.signal.aborted ? 'timed out' : String(error) };
  } finally {
    clearTimeout(timer);
  }
  const payload = await readJson(response);
  if (response.ok) {
    return payload === undefined ? { ok: false, kind: 'network', detail: `status ${response.status} without a JSON body` } : { ok: true, value: payload as T };
  }
  if (isApiError(payload)) return { ok: false, kind: 'api', status: response.status, error: payload };
  if (GATEWAY_STATUSES.has(response.status) || payload === undefined) {
    return { ok: false, kind: 'network', detail: `status ${response.status}` };
  }
  return { ok: false, kind: 'api', status: response.status, error: { error: 'server', message: ERROR_MESSAGES.server } };
}

export function httpSessionApi(base = API_BASE, fetchFn: typeof fetch = (...args) => fetch(...args)): SessionApi {
  const call = <T>(method: 'GET' | 'POST', path: string, body: unknown, auth: Auth | null, tab: string): Promise<ApiResult<T>> =>
    requestJson<T>(fetchFn, { method, url: `${base}${path}`, body, token: auth?.token ?? null, tab });

  return {
    create: (request, token = null) => call('POST', API_PATHS.session, request, token ? { token, tab: request.tab } : null, request.tab),
    get: (auth) => call('GET', API_PATHS.session, undefined, auth, auth.tab),
    submit: (auth, request) => call('POST', API_PATHS.step, request, auth, auth.tab),
  };
}

async function readJson(response: Response): Promise<unknown> {
  try {
    const text = await response.text();
    return text ? (JSON.parse(text) as unknown) : undefined;
  } catch {
    return undefined;
  }
}

function isApiError(value: unknown): value is ApiError {
  if (value === null || typeof value !== 'object') return false;
  const { error, message } = value as Record<string, unknown>;
  return typeof error === 'string' && (API_ERRORS as readonly string[]).includes(error) && typeof message === 'string';
}
