// The admin API (SPEC 9; paths and types in @river/shared) as the admin pages call it. Every call
// says how it ended: the answer, a token the server did not accept, the server's error in its own
// words, or no answer at all.
import {
  ADMIN_PATHS,
  API_ERRORS,
  bearer,
  type AdminGameDetail,
  type AdminGameList,
  type AdminGamesQuery,
  type AdminOverview,
  type AdminSessionDetail,
  type AdminSessionList,
  type AdminSessionsQuery,
  type AdminStudyResponse,
  type ApiErrorCode,
} from '@river/shared';

export type AdminResult<T> =
  | { ok: true; value: T }
  /** not_admin: the token is missing or not the server's. */
  | { ok: false; kind: 'auth'; message: string }
  /** The server answered with an error: its code (not_found for an unknown session or game), and its words. */
  | { ok: false; kind: 'api'; status: number; error: ApiErrorCode | null; message: string }
  /** No usable answer: offline, timed out, or the server is down. */
  | { ok: false; kind: 'network'; message: string };

type AdminFailure = Exclude<AdminResult<never>, { ok: true }>;

export interface ExportFile {
  name: string;
  blob: Blob;
}

export interface AdminApi {
  overview(signal?: AbortSignal): Promise<AdminResult<AdminOverview>>;
  sessions(query: AdminSessionsQuery, signal?: AbortSignal): Promise<AdminResult<AdminSessionList>>;
  session(id: string, signal?: AbortSignal): Promise<AdminResult<AdminSessionDetail>>;
  games(query: AdminGamesQuery, signal?: AbortSignal): Promise<AdminResult<AdminGameList>>;
  game(id: string, signal?: AbortSignal): Promise<AdminResult<AdminGameDetail>>;
  setPaused(studyId: string, paused: boolean): Promise<AdminResult<AdminStudyResponse>>;
  /** The study's export as one .tar.gz; `onBytes` hears how much has arrived so far. */
  exportStudy(studyId: string, options: { private: boolean; signal?: AbortSignal; onBytes?: (received: number) => void }): Promise<AdminResult<ExportFile>>;
}

/** A JSON call with no answer for this long is treated as lost. Exports have no such limit. */
const TIMEOUT_MS = 15_000;

const NO_ANSWER = 'The server did not answer. It may be down or restarting.';
const NOT_ACCEPTED = 'The server did not accept the admin token.';

export function httpAdminApi(token: string, fetchFn: typeof fetch = (...args) => fetch(...args)): AdminApi {
  /**
   * One request, read by `read` once it has answered well. The caller's signal stops it until the
   * body has been read, not only until the answer starts; `timeout` gives up on a silent server.
   */
  async function call<T>(method: 'GET' | 'POST', path: string, signal: AbortSignal | undefined, timeout: boolean, read: (response: Response) => Promise<AdminResult<T>>): Promise<AdminResult<T>> {
    const controller = new AbortController();
    const stop = () => controller.abort();
    signal?.addEventListener('abort', stop);
    const timer = timeout ? setTimeout(stop, TIMEOUT_MS) : undefined;
    try {
      let response: Response;
      try {
        response = await fetchFn(path, { method, headers: { Accept: 'application/json', Authorization: bearer(token) }, signal: controller.signal, cache: 'no-store' });
      } catch {
        if (signal?.aborted) throw stopped();
        return { ok: false, kind: 'network', message: controller.signal.aborted ? 'The server took too long to answer.' : NO_ANSWER };
      }
      return response.ok ? await read(response) : await failure(response);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    }
  }

  const json = <T>(method: 'GET' | 'POST', path: string, signal?: AbortSignal) =>
    call<T>(method, path, signal, true, async (response) => {
      const body = await readJson(response);
      if (signal?.aborted) throw stopped();
      return body === undefined ? { ok: false, kind: 'network', message: NO_ANSWER } : { ok: true, value: body as T };
    });

  return {
    overview: (signal) => json('GET', ADMIN_PATHS.overview, signal),
    sessions: (query, signal) => json('GET', ADMIN_PATHS.sessions + queryString(query), signal),
    session: (id, signal) => json('GET', ADMIN_PATHS.session(id), signal),
    games: (query, signal) => json('GET', ADMIN_PATHS.games + queryString(query), signal),
    game: (id, signal) => json('GET', ADMIN_PATHS.game(id), signal),
    setPaused: (studyId, paused) => json('POST', paused ? ADMIN_PATHS.pause(studyId) : ADMIN_PATHS.resume(studyId)),

    exportStudy(studyId, { private: withPrivate, signal, onBytes }) {
      const path = ADMIN_PATHS.export(studyId) + (withPrivate ? '?private=true' : '');
      return call('GET', path, signal, false, async (response) => {
        const name = fileName(response.headers.get('Content-Disposition')) ?? `river-${studyId}${withPrivate ? '-private' : ''}.tar.gz`;
        try {
          return { ok: true, value: { name, blob: await readAll(response, onBytes) } };
        } catch {
          if (signal?.aborted) throw stopped();
          return { ok: false, kind: 'network', message: 'The download broke off before the end.' };
        }
      });
    },
  };
}

/** What a stopped call throws, as fetch does. */
function stopped(): DOMException {
  return new DOMException('Stopped', 'AbortError');
}

/** "?study=a&step=quiz" from the filters that are set, in a fixed order; "" when none are. */
export function queryString(query: object): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}

async function failure(response: Response): Promise<AdminFailure> {
  const body = await readJson(response);
  const message = isRecord(body) && typeof body['message'] === 'string' ? body['message'] : null;
  const code = isRecord(body) && (API_ERRORS as readonly unknown[]).includes(body['error']) ? (body['error'] as ApiErrorCode) : null;
  if (code === 'not_admin') return { ok: false, kind: 'auth', message: message ?? NOT_ACCEPTED };
  if (message === null) return { ok: false, kind: 'network', message: `${NO_ANSWER} (status ${response.status})` };
  return { ok: false, kind: 'api', status: response.status, error: code, message };
}

async function readJson(response: Response): Promise<unknown> {
  try {
    const text = await response.text();
    return text ? (JSON.parse(text) as unknown) : undefined;
  } catch {
    return undefined;
  }
}

async function readAll(response: Response, onBytes?: (received: number) => void): Promise<Blob> {
  const type = response.headers.get('Content-Type') ?? 'application/gzip';
  if (!response.body) return response.blob();
  const reader = response.body.getReader();
  const chunks: BlobPart[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.byteLength;
    onBytes?.(received);
  }
  return new Blob(chunks, { type });
}

function fileName(disposition: string | null): string | null {
  const match = /filename="([^"]+)"/.exec(disposition ?? '');
  return match ? match[1]! : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}
