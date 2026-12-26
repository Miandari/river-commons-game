// The smoke test's health check (smoke/checks.ts): /api/health tells the code version only to the
// admin token, so the check sends the token when it has one, and says no version without it.
// The requests are answered here, without a server.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { health, type Target } from '../smoke/checks.js';
import { request, type Reply } from '../smoke/probe.js';

vi.mock('../smoke/probe.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../smoke/probe.js')>()), request: vi.fn() }));

const target = (adminToken: string | null): Target => ({ base: new URL('http://localhost:2680'), study: 'local-test', insecure: false, adminToken });

function answer(body: Record<string, unknown>): Reply {
  return { status: 200, headers: new Map([['cache-control', ['no-store']]]), body: Buffer.from(JSON.stringify(body)), certificate: null };
}

const sentHeaders = () => vi.mocked(request).mock.calls[0]![1]?.headers ?? {};

afterEach(() => vi.mocked(request).mockReset());

describe('the smoke test of /api/health', () => {
  it('with the admin token, sends it and names the code version', async () => {
    vi.mocked(request).mockResolvedValue(answer({ ok: true, accepting: true, codeVersion: '0.1.0+abc123' }));
    const result = await health(target('smoke-token-0123456789'));
    expect(sentHeaders()).toMatchObject({ Authorization: 'Bearer smoke-token-0123456789' });
    expect(result).toEqual({ level: 'ok', name: 'health', detail: 'the server answers (code 0.1.0+abc123)' });
  });

  it('without the token, sends none and says no code version', async () => {
    vi.mocked(request).mockResolvedValue(answer({ ok: true, accepting: true }));
    const result = await health(target(null));
    expect(sentHeaders()).not.toHaveProperty('Authorization');
    expect(result).toEqual({ level: 'ok', name: 'health', detail: 'the server answers' });
  });

  it('warns while the server shuts down, with or without the version', async () => {
    vi.mocked(request).mockResolvedValue(answer({ ok: true, accepting: false }));
    expect((await health(target(null))).detail).toBe('the server is shutting down and turns new participants away');
    vi.mocked(request).mockResolvedValue(answer({ ok: true, accepting: false, codeVersion: '0.1.0+abc123' }));
    expect(await health(target('smoke-token-0123456789'))).toMatchObject({ level: 'warn', detail: 'the server (code 0.1.0+abc123) is shutting down and turns new participants away' });
  });
});
