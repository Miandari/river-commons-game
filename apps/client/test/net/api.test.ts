// The session API over HTTP: what each call sends, and how each kind of answer comes back.
import { describe, expect, it, vi } from 'vitest';
import { TAB_HEADER } from '@river/shared';
import { httpSessionApi } from '../../src/net/api.js';

const auth = { token: 'abc.def', tab: 'tab-1' };

function respond(status: number, body: unknown, raw = false) {
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(raw ? (body as string) : JSON.stringify(body), { status }));
}

describe('the session API', () => {
  it('sends the token and the tab with GET, and gives back the view', async () => {
    const fetchFn = respond(200, { sessionId: 's', step: 'consent' });
    const result = await httpSessionApi('', fetchFn).get(auth);
    expect(result).toEqual({ ok: true, value: { sessionId: 's', step: 'consent' } });
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe('/api/session');
    expect(init?.method).toBe('GET');
    const headers = init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer abc.def');
    expect(headers[TAB_HEADER]).toBe('tab-1');
  });

  it('posts a step with its body', async () => {
    const fetchFn = respond(200, { step: 'pre' });
    await httpSessionApi('', fetchFn).submit(auth, { step: 'consent', agreed: true, timing: { shownAt: 1, doneAt: 2 } });
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe('/api/session/step');
    expect(JSON.parse(init?.body as string)).toEqual({ step: 'consent', agreed: true, timing: { shownAt: 1, doneAt: 2 } });
  });

  it('creates a session without a token, with the tab', async () => {
    const fetchFn = respond(200, { token: 't', resumed: false, session: {} });
    await httpSessionApi('', fetchFn).create({ study: 'x', query: '?a=1', device: { width: 1, height: 1, mobile: false, pointer: 'fine' }, tab: 'tab-9' });
    const headers = fetchFn.mock.calls[0]![1]?.headers as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
    expect(headers[TAB_HEADER]).toBe('tab-9');
  });

  it('sends the token this browser kept back when it opens the link again', async () => {
    const fetchFn = respond(200, { token: 'kept', resumed: true, session: {} });
    await httpSessionApi('', fetchFn).create({ study: 'x', query: '?a=1', device: { width: 1, height: 1, mobile: false, pointer: 'fine' }, tab: 'tab-9' }, 'kept');
    const headers = fetchFn.mock.calls[0]![1]?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer kept');
    expect(headers[TAB_HEADER]).toBe('tab-9');
  });

  it('passes on the server’s errors in its own words', async () => {
    const error = { error: 'taken_over', message: 'The study is now open in another tab or window. Please go on there.' };
    expect(await httpSessionApi('', respond(409, error)).get(auth)).toEqual({ ok: false, kind: 'api', status: 409, error });
  });

  it('treats no answer, a gateway error and a non-JSON page as the network', async () => {
    const offline = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(await httpSessionApi('', offline).get(auth)).toMatchObject({ ok: false, kind: 'network' });
    expect(await httpSessionApi('', respond(502, '<html>Bad gateway</html>', true)).get(auth)).toMatchObject({ ok: false, kind: 'network' });
    expect(await httpSessionApi('', respond(200, '<html>', true)).get(auth)).toMatchObject({ ok: false, kind: 'network' });
  });

  it('calls a JSON answer without a known error a server error', async () => {
    expect(await httpSessionApi('', respond(500, { oops: true })).get(auth)).toMatchObject({ ok: false, kind: 'api', error: { error: 'server' } });
  });

  it('gives up waiting after a while and calls it the network', async () => {
    vi.useFakeTimers();
    const hanging = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))),
    );
    const result = httpSessionApi('', hanging).get(auth);
    await vi.advanceTimersByTimeAsync(15_000);
    await expect(result).resolves.toEqual({ ok: false, kind: 'network', detail: 'timed out' });
  });
});
