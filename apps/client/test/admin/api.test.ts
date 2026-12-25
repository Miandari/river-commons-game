// The admin API client against the mock server: the token goes with every call, filters become a
// query string, and every way a call can end comes back in plain words.
import { describe, expect, it } from 'vitest';
import { MockAdminServer } from '../../dev/admin-mock-server.js';
import { httpAdminApi, queryString } from '../../src/admin/api.js';

describe('the admin API client', () => {
  it('sends the token and reads the overview', async () => {
    const server = new MockAdminServer();
    const result = await httpAdminApi(server.token, server.fetch).overview();
    expect(result.ok && result.value.studies.map((s) => s.id)).toEqual(['pilot-prolific', 'pilot-sona', 'lab-autumn']);
  });

  it('says when the server does not accept the token', async () => {
    const server = new MockAdminServer();
    expect(await httpAdminApi('wrong', server.fetch).overview()).toEqual({ ok: false, kind: 'auth', message: 'The admin token is missing or not right.' });
  });

  it('takes only not_admin as a token the server did not accept, whatever the status', async () => {
    const answer = (status: number, error: string, message: string): typeof fetch =>
      async () => new Response(JSON.stringify({ error, message }), { status, headers: { 'Content-Type': 'application/json' } });
    const lockedOut = 'Too many wrong admin tokens came from this address. Please wait 15 minutes and try again.';
    expect(await httpAdminApi('t', answer(429, 'too_many_requests', lockedOut)).overview()).toEqual({ ok: false, kind: 'api', status: 429, error: 'too_many_requests', message: lockedOut });
    expect(await httpAdminApi('t', answer(401, 'not_admin', 'The admin token is missing or not right.')).overview()).toMatchObject({ kind: 'auth' });
    expect(await httpAdminApi('t', answer(404, 'unknown_study', 'There is no study x.')).setPaused('x', true)).toMatchObject({ kind: 'api', error: 'unknown_study' });
  });

  it('passes the filters that are set, and only those', async () => {
    const server = new MockAdminServer();
    const result = await httpAdminApi(server.token, server.fetch).sessions({ study: 'pilot-prolific', step: 'waiting', outcome: undefined, limit: 100 });
    expect(server.requests.at(-1)).toBe('GET /api/admin/sessions?study=pilot-prolific&step=waiting&limit=100');
    expect(result.ok && result.value.sessions.every((s) => s.step === 'waiting' && s.studyId === 'pilot-prolific')).toBe(true);
    expect(result.ok && result.value.total).toBe(7);
  });

  it('gives the server’s words for an unknown game', async () => {
    const server = new MockAdminServer();
    expect(await httpAdminApi(server.token, server.fetch).game('nope')).toEqual({ ok: false, kind: 'api', status: 404, error: 'not_found', message: 'There is no game nope.' });
  });

  it('says so when the server cannot be reached', async () => {
    const server = new MockAdminServer();
    server.down = true;
    const result = await httpAdminApi(server.token, server.fetch).overview();
    expect(result).toMatchObject({ ok: false, kind: 'network' });
  });

  it('pauses and resumes a study', async () => {
    const server = new MockAdminServer();
    const api = httpAdminApi(server.token, server.fetch);
    const paused = await api.setPaused('pilot-prolific', true);
    expect(server.requests.at(-1)).toBe('POST /api/admin/studies/pilot-prolific/pause');
    expect(paused.ok && paused.value.study.paused).toBe(true);
    const resumed = await api.setPaused('pilot-prolific', false);
    expect(resumed.ok && resumed.value.study.paused).toBe(false);
  });

  it('downloads an export with its file name and says how much has arrived', async () => {
    const server = new MockAdminServer({ exportPieces: 3 });
    const heard: number[] = [];
    const result = await httpAdminApi(server.token, server.fetch).exportStudy('pilot-prolific', { private: true, onBytes: (n) => heard.push(n) });
    expect(server.requests.at(-1)).toBe('GET /api/admin/studies/pilot-prolific/export?private=true');
    expect(result.ok && result.value.name).toBe('river-pilot-prolific-20261223-1402-private.tar.gz');
    expect(result.ok && result.value.blob.size).toBe(1_200_000);
    expect(heard).toEqual([400_000, 800_000, 1_200_000]);
  });

  it('stops a download when asked', async () => {
    const server = new MockAdminServer({ exportPieces: 5, exportPieceMs: 20 });
    const stopper = new AbortController();
    const download = httpAdminApi(server.token, server.fetch).exportStudy('pilot-prolific', { private: false, signal: stopper.signal, onBytes: () => stopper.abort() });
    await expect(download).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('query strings', () => {
  it('leave out what is not set and keep the order given', () => {
    expect(queryString({ study: 'a b', step: undefined, offset: 0, game: '' })).toBe('?study=a+b&offset=0');
    expect(queryString({})).toBe('');
  });
});
