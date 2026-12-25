// A stand-in for the admin API (packages/shared/src/protocol/admin.ts) over the fixtures, as a
// fetch function: the token check, filters and pages, pause and resume, and an export download
// that arrives in pieces. The dev harness and the admin tests use it; nothing here ships.
import { ADMIN_PATHS, type AdminGamesQuery, type AdminSessionsQuery } from '@river/shared';
import { ADMIN_FIXTURE_TOKEN, adminFixtures, type AdminFixtures } from './admin-fixtures.js';

export interface MockAdminOptions {
  token?: string;
  /** The clock (ms since 1970). */
  now?: () => number;
  /** Delay before each answer, ms. */
  latencyMs?: number;
  /** How the export download arrives: this many pieces, this far apart. */
  exportPieces?: number;
  exportPieceMs?: number;
}

export class MockAdminServer {
  /** Change it to act out a restart that made a new token. */
  token: string;
  /** Every request, as "GET /api/admin/overview". */
  readonly requests: string[] = [];
  /** While true, every request fails as if the server were down. */
  down = false;
  /** When set, the next export answers with this error instead. */
  exportFails: { status: number; message: string } | null = null;
  private readonly paused: Record<string, boolean> = {};
  private readonly now: () => number;
  private readonly start: number;

  constructor(private readonly options: MockAdminOptions = {}) {
    this.token = options.token ?? ADMIN_FIXTURE_TOKEN;
    this.now = options.now ?? Date.now;
    this.start = this.now();
  }

  fixtures(): AdminFixtures {
    return adminFixtures(this.start, this.now(), this.paused);
  }

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input), 'http://admin.test');
    const method = init?.method ?? 'GET';
    this.requests.push(`${method} ${url.pathname}${url.search}`);
    if (this.options.latencyMs) await wait(this.options.latencyMs, init?.signal ?? undefined);
    if (init?.signal?.aborted) throw new DOMException('Stopped', 'AbortError');
    if (this.down) throw new TypeError('Failed to fetch');
    const auth = new Headers(init?.headers).get('Authorization');
    if (auth !== `Bearer ${this.token}`) return error(401, 'not_admin', 'The admin token is missing or not right.');
    return this.route(method, url, init?.signal ?? undefined);
  };

  private route(method: string, url: URL, signal: AbortSignal | undefined): Response {
    const data = this.fixtures();
    const path = url.pathname;
    const query = Object.fromEntries(url.searchParams);
    if (method === 'GET' && path === ADMIN_PATHS.overview) return json(data.overview);
    if (method === 'GET' && path === ADMIN_PATHS.sessions) return json(page('sessions', filterSessions(data, query), query));
    if (method === 'GET' && path === ADMIN_PATHS.games) return json(page('games', filterGames(data, query), query));
    const one = /^\/api\/admin\/(sessions|games)\/([^/]+)$/.exec(path);
    if (method === 'GET' && one) {
      const id = decodeURIComponent(one[2]!);
      const found = one[1] === 'sessions' ? data.sessionDetail(id) : data.gameDetail(id);
      return found ? json(found) : error(404, 'not_found', `There is no ${one[1] === 'sessions' ? 'session' : 'game'} ${id}.`);
    }
    const study = /^\/api\/admin\/studies\/([^/]+)\/(pause|resume|export)$/.exec(path);
    if (study) {
      const id = decodeURIComponent(study[1]!);
      if (!data.overview.studies.some((s) => s.id === id)) return error(404, 'unknown_study', `There is no study ${id}.`);
      if (method === 'POST' && study[2] !== 'export') {
        this.paused[id] = study[2] === 'pause';
        return json({ study: this.fixtures().overview.studies.find((s) => s.id === id) });
      }
      if (method === 'GET' && study[2] === 'export') return this.exportFile(id, url.searchParams.get('private') === 'true', signal);
    }
    return error(404, 'not_found', 'There is nothing at this address.');
  }

  private exportFile(studyId: string, withPrivate: boolean, signal: AbortSignal | undefined): Response {
    if (this.exportFails) {
      const { status, message } = this.exportFails;
      this.exportFails = null;
      return error(status, 'server', message);
    }
    const pieces = this.options.exportPieces ?? 3;
    const gap = this.options.exportPieceMs ?? 0;
    const piece = new Uint8Array(400_000).fill(31);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (sent === pieces) {
          controller.close();
          return;
        }
        if (gap) await wait(gap, signal).catch(() => undefined);
        if (signal?.aborted) {
          controller.error(new DOMException('Stopped', 'AbortError'));
          return;
        }
        sent += 1;
        controller.enqueue(piece);
      },
    });
    const name = `river-${studyId}-20261223-1402${withPrivate ? '-private' : ''}.tar.gz`;
    return new Response(body, { status: 200, headers: { 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="${name}"` } });
  }
}

function filterSessions(data: AdminFixtures, q: Record<string, string>) {
  const query = q as AdminSessionsQuery & Record<string, string>;
  return data.sessions.filter(
    (s) =>
      (!query.study || s.studyId === query.study) &&
      (!query.condition || s.conditionId === query.condition) &&
      (!query.step || s.step === query.step) &&
      (!query.outcome || s.outcome === query.outcome) &&
      (!query.game || s.gameId === query.game),
  );
}

function filterGames(data: AdminFixtures, q: Record<string, string>) {
  const query = q as AdminGamesQuery & Record<string, string>;
  return data.games.filter((g) => (!query.study || g.studyId === query.study) && (!query.condition || g.conditionId === query.condition) && (!query.status || g.status === query.status));
}

function page<T>(key: 'sessions' | 'games', rows: T[], query: Record<string, string>) {
  const limit = Number(query['limit'] ?? 100);
  const offset = Number(query['offset'] ?? 0);
  return { [key]: rows.slice(offset, offset + limit), total: rows.length, limit, offset };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function error(status: number, code: string, message: string): Response {
  return json({ error: code, message }, status);
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(new DOMException('Stopped', 'AbortError'));
    });
  });
}
