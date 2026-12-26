import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { API_PATHS, TAB_HEADER, type ApiError, type SessionView } from '@river/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Health } from '../../src/http/app.js';
import { codeVersion } from '../../src/version.js';
import { CLIENT_FILES, CLIENT_INDEX_HTML, startTestServer, TEST_ADMIN_TOKEN, type TestServer } from '../helpers/server.js';
import { DESKTOP, freshId, newTab } from '../helpers/participants.js';
import { ApiClient, httpParticipant } from '../helpers/sessions.js';

let server: TestServer;
let api: ApiClient;
beforeAll(async () => {
  server = await startTestServer();
  api = new ApiClient(server.url);
});
afterAll(async () => {
  await server?.stop();
});

const prolific = (id = freshId()) => `?PROLIFIC_PID=${id}&STUDY_ID=${freshId()}&SESSION_ID=${freshId()}`;

describe('GET /api/health', () => {
  it('says only that the server is up and taking people, without the admin token', async () => {
    for (const token of [undefined, 'not-the-admin-token']) {
      const reply = await api.call<Health>('GET', '/api/health', token ? { token } : {});
      expect(reply.status).toBe(200);
      expect(reply.body).toEqual({ ok: true, accepting: true });
    }
  });

  it('with the admin token, also gives the code version and the data disk', async () => {
    const reply = await api.call<Health>('GET', '/api/health', { token: TEST_ADMIN_TOKEN });
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({ ok: true, codeVersion: codeVersion(), accepting: true });
    expect(reply.body.codeVersion).toMatch(/^\d+\.\d+\.\d+\+[0-9a-f]{16}$/);
    const { disk } = reply.body;
    expect(disk.freeBytes).toBeGreaterThan(0);
    expect(disk.databaseBytes).toBeGreaterThan(0);
    expect(disk).toMatchObject({ backupsBytes: 0, low: disk.freeBytes! < 2 * disk.databaseBytes });
  });
});

describe('the session API', () => {
  it('makes a session (201), resumes it (200) and gives the current step', async () => {
    const query = prolific();
    const tab = newTab();
    const made = await api.open({ study: 't-prolific', query, device: DESKTOP, tab });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ resumed: false, deviceProblems: [], session: { step: 'consent', config: { studyId: 't-prolific' } } });
    const { token } = made.body;

    const view = await api.view(token, tab);
    expect(view.status).toBe(200);
    expect(view.body.sessionId).toBe(made.body.session.sessionId);
    // The browser's copy holds no completion codes.
    expect(JSON.stringify(view.body.config)).not.toContain('TDONE');

    const again = await api.open({ study: 't-prolific', query, device: DESKTOP, tab }, token);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ resumed: true, token });
    expect(made.headers.get('cache-control')).toBe('no-store');
  });

  it('moves on through POST /api/session/step', async () => {
    const tab = newTab();
    const made = await api.open({ study: 't-lab', query: `?participant=${freshId(8)}`, device: DESKTOP, tab });
    const reply = await api.step(made.body.token, tab, { step: 'consent', agreed: true, timing: { shownAt: 1, doneAt: 2 } });
    expect(reply.status).toBe(200);
    expect(reply.body.step).toBe('pre');
  });

  it('walks a participant to the waiting step as a browser would', async () => {
    const p = await httpParticipant(server, 't-sona');
    expect(p.view.step).toBe('waiting');
    expect(server.deps.sessions.forQueue(p.token, p.tab).sessionId).toBe(p.sessionId);
  });

  it('answers each kind of mistake with its error, status and plain words', async () => {
    const tab = newTab();
    const made = await api.open({ study: 't-prolific', query: prolific(), device: DESKTOP, tab });
    const { token } = made.body;
    const cases: Array<[Promise<{ status: number; body: unknown }>, number, Partial<ApiError>]> = [
      [api.open({ study: 'nope', query: '', device: DESKTOP, tab }), 404, { error: 'unknown_study' }],
      // The start screen learns the platform too: whether the ids come in the link or are typed in a lab.
      [api.open({ study: 't-prolific', query: '?PROLIFIC_PID=x', device: DESKTOP, tab }), 400, { error: 'bad_link', platform: expect.objectContaining({ kind: 'prolific', idSource: 'link' }) }],
      [api.open({ study: 't-lab', query: '', device: DESKTOP, tab }), 400, { error: 'bad_link', platform: expect.objectContaining({ kind: 'lab', idSource: 'typed', idParams: ['participant'] }) }],
      [api.call('POST', API_PATHS.session, { body: { study: 't-prolific' } }), 422, { error: 'invalid', message: 'The page sent something the server could not read. Please reload the page.' }],
      [api.call('POST', API_PATHS.session, { body: '{"study": ' }), 400, { error: 'invalid' }],
      [api.call('GET', API_PATHS.session), 401, { error: 'no_session' }],
      [api.view('unknown-token', tab), 401, { error: 'no_session' }],
      [api.call('GET', API_PATHS.session, { token }), 422, { error: 'invalid', message: 'The page did not say which tab it is open in. Please reload the page.' }],
      [api.step(token, tab, { step: 'pre', answers: {}, timing: { shownAt: 1, doneAt: 2 } }), 409, { error: 'wrong_step', step: 'consent' }],
      [api.call('POST', API_PATHS.step, { token, tab, body: { step: 'consent', agreed: 'yes' } }), 422, { error: 'invalid' }],
      [api.call('GET', '/api/nothing-here'), 404, { error: 'not_found', message: 'There is nothing at this address.' }],
    ];
    for (const [call, status, body] of cases) {
      const reply = await call;
      expect({ status: reply.status, body: reply.body }).toMatchObject({ status, body });
      expect(JSON.stringify(reply.body)).not.toMatch(/at .*\.ts:\d+/);
    }
  });

  it('lists what needs changing in the answers', async () => {
    const p = await httpParticipant(server, 't-prolific', 'pre');
    const reply = await api.step(p.token, p.tab, { step: 'pre', answers: { age: 3 }, timing: { shownAt: 1, doneAt: 2 } });
    expect(reply.status).toBe(422);
    expect(reply.body).toMatchObject({ error: 'invalid', problems: [{ id: 'age' }, { id: 'colour' }] });
  });

  it('tells an older tab that another one took over', async () => {
    const query = prolific();
    const first = await api.open({ study: 't-prolific', query, device: DESKTOP, tab: 'tab-one' });
    await api.open({ study: 't-prolific', query, device: DESKTOP, tab: 'tab-two' }, first.body.token);
    const old = await api.view(first.body.token, 'tab-one');
    expect(old).toMatchObject({ status: 409, body: { error: 'taken_over' } });
    const step = await api.step(first.body.token, 'tab-one', { step: 'consent', agreed: true, timing: { shownAt: 1, doneAt: 2 } });
    expect(step.status).toBe(409);
    expect((await api.view(first.body.token, 'tab-two')).status).toBe(200);
  });

  it('refuses bodies over the limit', async () => {
    const tab = newTab();
    const made = await api.open({ study: 't-prolific', query: prolific(), device: DESKTOP, tab });
    const huge = JSON.stringify({ step: 'consent', agreed: true, timing: { shownAt: 1, doneAt: 2 }, padding: 'x'.repeat(300_000) });
    const reply = await api.call<ApiError>('POST', API_PATHS.step, { token: made.body.token, tab, body: huge });
    expect(reply.status).toBe(413);
    expect(reply.body).toEqual({ error: 'invalid', message: 'What was sent is too long. Please shorten your answers and try again.' });
  });
});

describe('the admin API', () => {
  it('needs the admin token', async () => {
    expect((await api.call('GET', '/api/admin/games')).status).toBe(401);
    expect((await api.call('GET', '/api/admin/games', { headers: { authorization: 'Bearer wrong-token' } })).status).toBe(401);
    const reply = await api.call<{ games: unknown[]; total: number }>('GET', '/api/admin/games', { headers: { authorization: `Bearer ${TEST_ADMIN_TOKEN}` } });
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({ games: [], total: 0 });
  });
});

describe('security headers', () => {
  it('limit scripts, styles, fonts and images to this server, and connections to it', async () => {
    const reply = await fetch(`${server.url}/s/t-prolific`, { headers: { origin: 'https://elsewhere.example' } });
    const csp = reply.headers.get('content-security-policy')!;
    const host = new URL(server.url).host;
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).toContain("font-src 'self'");
    expect(csp).toContain("img-src 'self' data: blob:");
    expect(csp).toContain(`connect-src 'self' ws://${host} wss://${host}`);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(reply.headers.get('x-content-type-options')).toBe('nosniff');
    expect(reply.headers.get('referrer-policy')).toBe('no-referrer');
    expect(reply.headers.get('x-powered-by')).toBeNull();
    // Only Colyseus's own routes allow other sites.
    expect(reply.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('the client files', () => {
  it('cache hashed assets for a year and check the rest every time', async () => {
    const asset = await fetch(`${server.url}/${CLIENT_FILES.asset}`);
    expect(asset.status).toBe(200);
    expect(asset.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(await asset.text()).toBe(readFileSync(join(server.dirs.client, CLIENT_FILES.asset), 'utf8'));
    const other = await fetch(`${server.url}/${CLIENT_FILES.other}`);
    expect(other.headers.get('cache-control')).toBe('no-cache');
  });

  it.each(['/', '/s/t-prolific', '/s/t-prolific?PROLIFIC_PID=abc', '/admin', '/admin/', '/admin/games/t-quick-0001'])('serve index.html for the page %s', async (path) => {
    const reply = await fetch(`${server.url}${path}`);
    expect(reply.status).toBe(200);
    expect(reply.headers.get('content-type')).toContain('text/html');
    expect(reply.headers.get('cache-control')).toBe('no-cache');
    expect(await reply.text()).toBe(CLIENT_INDEX_HTML);
  });

  it.each(['/nothing', '/s', '/assets/missing.js', '/api'])('say plainly that %s is not a page', async (path) => {
    const reply = await fetch(`${server.url}${path}`);
    expect(reply.status).toBe(404);
  });

  it('keep a missing page in plain words', async () => {
    const reply = await fetch(`${server.url}/nothing`);
    expect(await reply.text()).toBe('There is no page at this address. Please check the link.');
  });
});

describe('Colyseus', () => {
  it('shares the HTTP server: its matchmaking routes answer on the same port', async () => {
    const health = await fetch(`${server.url}/__healthcheck`);
    expect(await health.text()).toBe('OK');
    const join = await fetch(`${server.url}/matchmake/joinOrCreate/no-such-room`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(join.status).toBeGreaterThanOrEqual(400);
    expect(await join.text()).toContain('no-such-room');
  });
});

describe('the session view', () => {
  it('is the same over HTTP as from the service', async () => {
    const p = await httpParticipant(server, 't-generic', 'quiz');
    const reply = await api.call<SessionView>('GET', API_PATHS.session, { token: p.token, headers: { [TAB_HEADER]: p.tab } });
    expect(reply.body).toEqual(JSON.parse(JSON.stringify(server.deps.sessions.viewById(p.sessionId))));
  });
});
