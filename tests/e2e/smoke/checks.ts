// The smoke test's checks of a running server (docs/DEPLOY.md): the health route, the study page,
// the security headers, caching and compression, HTTPS, a WebSocket through the proxy, and with the
// admin token the state of the bucket and the backups. None of them makes a session or changes
// anything on the server, so they are safe while participants are playing.
import { gunzipSync } from 'node:zlib';
import { ADMIN_PATHS, API_PATHS, bearer, type AdminGameDetail, type AdminGameList, type AdminOverview, type ApiError } from '@river/shared';
import { header, NetworkError, request, websocketProbe, type Reply } from './probe.js';

export type Level = 'ok' | 'warn' | 'fail';

export interface Result {
  level: Level;
  name: string;
  detail: string;
}

export interface Target {
  /** The address participants use, e.g. https://game.example.org. */
  base: URL;
  /** A study the server should have. */
  study: string;
  /** Do not check certificates (Caddy on localhost makes its own). */
  insecure: boolean;
  /** For the admin checks; null to leave them out. */
  adminToken: string | null;
}

/** The title every page has; the study's own title is for researchers only. */
const PAGE_TITLE = 'The orchard game';
const ONE_YEAR = 31_536_000;

export const ok = (name: string, detail: string): Result => ({ level: 'ok', name, detail });
export const warn = (name: string, detail: string): Result => ({ level: 'warn', name, detail });
export const fail = (name: string, detail: string): Result => ({ level: 'fail', name, detail });

/** Runs one check; an exception is a failed check, in its words. */
export async function guarded(name: string, run: () => Promise<Result | Result[]>): Promise<Result[]> {
  try {
    const result = await run();
    return Array.isArray(result) ? result : [result];
  } catch (error) {
    return [fail(name, error instanceof Error ? error.message : String(error))];
  }
}

export async function serverChecks(target: Target): Promise<Result[]> {
  const results: Result[] = [];
  try {
    results.push(await health(target));
  } catch (error) {
    // Without a connection the other checks would only say the same again.
    if (error instanceof NetworkError) return [fail('connection', error.message)];
    results.push(fail('health', error instanceof Error ? error.message : String(error)));
  }
  const page = await get(target, `/s/${encodeURIComponent(target.study)}`).catch((error: Error) => {
    results.push(fail('study page', error.message));
    return null;
  });
  if (page) results.push(studyPage(page, target));
  results.push(...(await guarded('study', () => studyKnown(target))));
  if (page) {
    results.push(securityHeaders(page, target));
    const script = entryScript(page);
    results.push(...(await guarded('assets', () => asset(target, script))));
    if (target.base.protocol === 'https:') {
      results.push(certificate(page, target));
      results.push(...(await guarded('http', () => redirectsToHttps(target))));
    }
  }
  results.push(...(await guarded('websocket', () => websocket(target))));
  if (target.adminToken) results.push(...(await guarded('admin', () => adminOverview(target))));
  return results;
}

export function get(target: Target, path: string, headers: Record<string, string> = {}): Promise<Reply> {
  return request(new URL(path, target.base), { insecure: target.insecure, headers: { 'Accept-Encoding': 'gzip', ...headers } });
}

/** The body as text, unzipped if the server compressed it. */
export function text(reply: Reply): string {
  return (header(reply, 'content-encoding') === 'gzip' ? gunzipSync(reply.body) : reply.body).toString('utf8');
}

export function json<T>(reply: Reply): T {
  return JSON.parse(text(reply)) as T;
}

/** A short piece of an unexpected answer, for the report. */
export function snippet(reply: Reply): string {
  const body = text(reply).replace(/\s+/g, ' ').trim();
  return body ? `: ${body.slice(0, 160)}` : '';
}

// ---------------------------------------------------------------- health and pages

/** /api/health; with the admin token it also tells the code version, which it keeps from everyone else. */
export async function health(target: Target): Promise<Result> {
  const reply = await get(target, '/api/health', target.adminToken ? { Authorization: bearer(target.adminToken) } : {});
  if (reply.status !== 200) return fail('health', `/api/health answered ${reply.status}${snippet(reply)}`);
  const body = json<{ ok?: boolean; codeVersion?: string; accepting?: boolean }>(reply);
  if (body.ok !== true) return fail('health', `/api/health did not say ok${snippet(reply)}`);
  if (header(reply, 'cache-control') !== 'no-store') return fail('health', 'API answers should not be cached (Cache-Control: no-store is missing)');
  const code = body.codeVersion ? ` (code ${body.codeVersion})` : '';
  if (body.accepting === false) return warn('health', `the server${code} is shutting down and turns new participants away`);
  return ok('health', `the server answers${code}`);
}

function studyPage(page: Reply, target: Target): Result {
  const name = 'study page';
  const path = `/s/${target.study}`;
  if (page.status !== 200) return fail(name, `${path} answered ${page.status}${snippet(page)}`);
  if (!header(page, 'content-type')?.startsWith('text/html')) return fail(name, `${path} is not a page (${header(page, 'content-type')})`);
  const html = text(page);
  if (!html.includes(`<title>${PAGE_TITLE}</title>`)) return fail(name, `${path} is not the game's page (no "${PAGE_TITLE}" title)`);
  if (!entryScript(page)) return fail(name, `${path} loads no script from /assets/`);
  if (header(page, 'cache-control') !== 'no-cache') return warn(name, `${path} has Cache-Control ${header(page, 'cache-control')}; no-cache was expected, so a new version is seen at once`);
  return ok(name, `${path} is the game's page`);
}

/** The page's main script, e.g. /assets/index-BNM2evce.js. */
export function entryScript(page: Reply): string | null {
  return /<script[^>]*\ssrc="(\/assets\/[^"]+\.js)"/.exec(text(page))?.[1] ?? null;
}

/**
 * Asks to start a session with no ids: a known study answers bad_link (nothing is stored), an
 * unknown one unknown_study.
 */
async function studyKnown(target: Target): Promise<Result> {
  const body = JSON.stringify({ study: target.study, query: '', device: { width: 1280, height: 800, mobile: false, pointer: 'fine' }, tab: 'smoke-test' });
  const reply = await request(new URL(API_PATHS.session, target.base), {
    method: 'POST',
    insecure: target.insecure,
    headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)) },
    body,
  });
  const error = reply.status >= 400 ? json<Partial<ApiError>>(reply).error : null;
  if (error === 'bad_link') return ok('study', `the server has the study ${target.study}`);
  if (error === 'unknown_study') return fail('study', `the server has no study ${target.study}: is config/studies/${target.study}.yaml there, and was the server restarted since?`);
  return fail('study', `asking for ${target.study} without ids answered ${reply.status}${snippet(reply)}`);
}

// ---------------------------------------------------------------- headers

const EXPECTED_HEADERS: ReadonlyArray<readonly [string, string]> = [
  ['x-content-type-options', 'nosniff'],
  ['x-frame-options', 'DENY'],
  ['referrer-policy', 'no-referrer'],
  ['cross-origin-opener-policy', 'same-origin'],
  ['cross-origin-resource-policy', 'same-origin'],
];

/** The security headers the server sets (docs/SERVER.md), as they reach the browser. */
export function securityHeaders(page: Reply, target: Target): Result {
  const name = 'headers';
  const problems: string[] = [];
  const all = (h: string) => page.headers.get(h) ?? [];

  const policies = all('content-security-policy');
  if (policies.length !== 1) problems.push(`${policies.length} Content-Security-Policy headers came (one was expected: the proxy must not add its own)`);
  const policy = policies[0] ?? '';
  for (const part of ["default-src 'self'", "frame-ancestors 'none'", "object-src 'none'"]) {
    if (policies.length && !policy.includes(part)) problems.push(`the Content-Security-Policy lacks ${part}`);
  }
  const connect = /(?:^|;)\s*connect-src ([^;]*)/.exec(policy)?.[1]?.split(/\s+/) ?? [];
  const sockets = connect.filter((source) => /^wss?:\/\//.test(source));
  const foreign = sockets.filter((source) => new URL(source).host !== target.base.host);
  if (foreign.length) {
    problems.push(`the Content-Security-Policy lets pages connect to ${foreign.join(' ')}, not to ${target.base.host}: PUBLIC_URL (DOMAIN in deploy/.env) must be the address participants use`);
  }

  for (const [h, value] of EXPECTED_HEADERS) {
    const got = all(h);
    if (got.length !== 1 || got[0] !== value) problems.push(`${h} should be "${value}" once, not ${got.length ? got.map((g) => `"${g}"`).join(' and ') : 'missing'}`);
  }
  if (!all('permissions-policy').length) problems.push('Permissions-Policy is missing');
  if (all('access-control-allow-origin').length) problems.push('the page carries Access-Control-Allow-Origin');
  if (all('x-powered-by').length) problems.push('X-Powered-By is set');

  const hsts = all('strict-transport-security');
  if (target.base.protocol === 'https:') {
    const maxAge = Number(/max-age=(\d+)/.exec(hsts[0] ?? '')?.[1] ?? 0);
    if (hsts.length !== 1) problems.push(`${hsts.length} Strict-Transport-Security headers came (one was expected)`);
    else if (maxAge < ONE_YEAR) problems.push(`Strict-Transport-Security has max-age ${maxAge}; a year (${ONE_YEAR}) was expected`);
  }

  if (problems.length) return fail(name, problems.join('; '));
  const checked = ['Content-Security-Policy', ...EXPECTED_HEADERS.map(([h]) => h), 'permissions-policy'];
  if (target.base.protocol === 'https:') checked.push('strict-transport-security');
  const note = sockets.length ? '' : ' (the Content-Security-Policy names no WebSocket address; set PUBLIC_URL)';
  return { level: sockets.length ? 'ok' : 'warn', name, detail: `${checked.length} security headers as expected${note}` };
}

export async function asset(target: Target, script: string | null): Promise<Result> {
  if (!script) return fail('assets', 'the page names no script to check');
  const reply = await get(target, script);
  if (reply.status !== 200) return fail('assets', `${script} answered ${reply.status}`);
  const cache = header(reply, 'cache-control') ?? '';
  if (!cache.includes('immutable') || !cache.includes(`max-age=${ONE_YEAR}`)) return fail('assets', `${script} should be cached for a year, but has Cache-Control "${cache}"`);
  const encoding = header(reply, 'content-encoding');
  if (!encoding) return warn('assets', `${script} is cached for a year but sent uncompressed (fine for the server alone; Caddy should compress it)`);
  return ok('assets', `${script} is cached for a year and sent compressed (${encoding})`);
}

// ---------------------------------------------------------------- HTTPS

export function certificate(page: Reply, target: Target): Result {
  const cert = page.certificate;
  if (!cert) return fail('certificate', 'no certificate came with the page');
  const issuer = cert.issuer?.O ?? cert.issuer?.CN ?? 'an unnamed issuer';
  const until = new Date(cert.valid_to);
  const days = Math.floor((until.getTime() - Date.now()) / 86_400_000);
  const when = `valid until ${until.toISOString().slice(0, 10)} (${days} day${days === 1 ? '' : 's'}), from ${issuer}`;
  if (target.insecure) return warn('certificate', `not checked (--insecure); ${when}`);
  // Caddy renews 30 days before the end; less than two weeks left means renewal is failing.
  if (days < 14) return warn('certificate', `${when}: renewal should have happened by now; is port 80 open?`);
  return ok('certificate', when);
}

/** Port 80 must answer (the certificate authority checks the domain there) and send people on to HTTPS. */
export async function redirectsToHttps(target: Target): Promise<Result> {
  if (target.base.port) return warn('http', `not checked: ${target.base.host} has a port of its own, so where plain HTTP would be is not known`);
  const plain = new URL('/', target.base);
  plain.protocol = 'http:';
  plain.port = '';
  const reply = await request(plain, { timeoutMs: 10_000 });
  const location = header(reply, 'location') ?? '';
  if ([301, 302, 307, 308].includes(reply.status) && location.startsWith(`https://${target.base.hostname}`)) return ok('http', `http://${plain.host} sends browsers on to HTTPS`);
  return fail('http', `http://${plain.host}/ answered ${reply.status}${location ? ` to ${location}` : ''}; it should send browsers on to https://${target.base.hostname}/`);
}

export async function websocket(target: Target): Promise<Result> {
  const result = await websocketProbe(target.base, { insecure: target.insecure });
  const detail = `switched to a WebSocket in ${result.upgradeMs} ms, answered in ${result.answerMs} ms`;
  if (result.closeCode !== 1000) return warn('websocket', `${detail}, but closed with code ${result.closeCode ?? 'none'} rather than 1000`);
  return ok('websocket', `${detail}, closed normally`);
}

// ---------------------------------------------------------------- admin

export async function admin<T>(target: Target, path: string): Promise<T> {
  const reply = await request(new URL(path, target.base), { insecure: target.insecure, headers: { Authorization: bearer(target.adminToken ?? ''), 'Accept-Encoding': 'gzip' } });
  if (reply.status === 401) throw new Error('the admin token was not right (10 wrong tokens in 15 minutes shut this address out for a while)');
  if (reply.status !== 200) throw new Error(`${path} answered ${reply.status}${snippet(reply)}`);
  return json<T>(reply);
}

async function adminOverview(target: Target): Promise<Result[]> {
  const overview = await admin<AdminOverview>(target, ADMIN_PATHS.overview);
  const results: Result[] = [];
  const studies = overview.studies.filter((s) => s.inConfig).map((s) => (s.paused ? `${s.id} (paused)` : s.id));
  results.push(ok('studies', `${studies.join(', ') || 'none'}; ${overview.games.length} game${overview.games.length === 1 ? '' : 's'} running now`));

  const { bucket, uploads, backups } = overview.storage;
  if (!bucket) results.push(warn('bucket', 'none: archives and backups stay on this machine only (set GCS_BUCKET)'));
  else if (uploads.failing > 0) results.push(fail('bucket', `${uploads.failing} uploads to gs://${bucket} are failing: ${uploads.lastError ?? 'no error given'}`));
  else results.push(ok('bucket', `gs://${bucket}: ${uploads.done} files uploaded, ${uploads.pending} waiting`));

  const every = minutes(backups.everyMinutes).replace(/^1 /, '');
  if (backups.everyMinutes === 0) results.push(warn('backups', 'off (BACKUP_MINUTES is 0)'));
  else if (!backups.latest) results.push(ok('backups', `every ${every}; none yet (one is made only when something changed)`));
  else {
    const ago = minutes(Math.round((overview.serverTime - backups.latest.at) / 60_000));
    results.push(ok('backups', `every ${every}; ${backups.count} kept, the latest ${ago} ago (${size(backups.latest.bytes)})`));
  }
  return results;
}

function minutes(n: number): string {
  return `${n} minute${n === 1 ? '' : 's'}`;
}

function size(bytes: number): string {
  return bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))} kB` : `${(bytes / 1e6).toFixed(1)} MB`;
}

/**
 * After the scripted game: the newest game of the study is saved, its bundle written and, with a
 * bucket, uploaded. Waits up to `waitMs` for the uploads.
 */
export async function savedGame(target: Target, waitMs = 90_000): Promise<Result[]> {
  return guarded('saved', async () => {
    const list = await admin<AdminGameList>(target, `${ADMIN_PATHS.games}?study=${encodeURIComponent(target.study)}&limit=1`);
    const game = list.games[0];
    if (!game) return fail('saved', `the server has no game of ${target.study}`);
    const until = Date.now() + waitMs;
    let detail = await admin<AdminGameDetail>(target, ADMIN_PATHS.game(game.id));
    const settled = (d: AdminGameDetail) => d.game.status !== 'running' && d.archive !== null && d.uploads.every((u) => u.status !== 'pending');
    while (!settled(detail) && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      detail = await admin<AdminGameDetail>(target, ADMIN_PATHS.game(game.id));
    }
    const { rows, uploads } = detail;
    const people = detail.players.filter((p) => !p.isBot).length;
    const saved = `${game.id} ${detail.game.status} (${detail.game.endReason ?? 'no reason'}), ${people} people, ${rows.events} events and ${rows.positions} positions saved`;
    if (detail.game.status !== 'ended') return fail('saved', saved);
    if (!detail.archive) return fail('saved', `${saved}, but no archive was written within ${waitMs / 1000} s`);
    const waiting = uploads.filter((u) => u.status === 'pending');
    if (waiting.length) return fail('saved', `${saved}; ${waiting.length} of ${uploads.length} files not in the bucket after ${waitMs / 1000} s: ${waiting[0]!.lastError ?? 'still trying'}`);
    return ok('saved', `${saved}, archive written${uploads.length ? `, ${uploads.length} files in the bucket` : ''}`);
  });
}
