import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorHandler } from '../../src/http/errors.js';
import { apiRateLimit, rateLimit } from '../../src/http/rate-limit.js';
import { contentSecurityPolicy } from '../../src/http/security.js';
import { memoryLogger } from '../../src/log.js';
import { makeConfigDir, tempDir } from '../helpers/config.js';
import { startTestServer, type TestServer } from '../helpers/server.js';

/**
 * A server with a small rate limit and no client build. The limit's clock stands still, so no
 * request is refilled however slowly the requests go (on a busy machine they can take seconds).
 */
let server: TestServer;
const LIMIT_CLOCK = 1_750_000_000_000;
beforeAll(async () => {
  const client = tempDir('empty-client');
  server = await startTestServer({ rateLimit: { burst: 5, perMinute: 60, now: () => LIMIT_CLOCK }, dirs: { config: makeConfigDir(), data: tempDir('data'), client } });
});
afterAll(async () => {
  await server?.stop();
});

describe('the rate limit', () => {
  it('turns away an address that sends too many API requests, and only the API', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) codes.push((await fetch(`${server.url}/api/health`)).status);
    expect(codes).toEqual([200, 200, 200, 200, 200, 429, 429]);
    const limited = await fetch(`${server.url}/api/health`);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await limited.json()).toEqual({ error: 'too_many_requests', message: 'Too many requests came at once. Please wait a moment and try again.' });
    expect((await fetch(`${server.url}/s/t-lab`)).status).not.toBe(429);
  });

  it('refills over time', () => {
    let t = 0;
    const limit = rateLimit({ burst: 2, perMinute: 60, now: () => t });
    const results: string[] = [];
    const call = () =>
      limit({ ip: '10.0.0.1' } as express.Request, { setHeader: () => {} } as unknown as express.Response, (error?: unknown) => results.push(error ? 'limited' : 'ok'));
    call();
    call();
    call();
    t += 1000;
    call();
    expect(results).toEqual(['ok', 'ok', 'limited', 'ok']);
  });

  it('comes from API_RATE_PER_MINUTE, the same number at once and each minute', () => {
    expect(apiRateLimit(600)).toEqual({ burst: 600, perMinute: 600 });
    let t = 0;
    const limit = rateLimit({ ...apiRateLimit(3), now: () => t });
    const results: string[] = [];
    const call = () =>
      limit({ ip: '10.0.0.2' } as express.Request, { setHeader: () => {} } as unknown as express.Response, (error?: unknown) => results.push(error ? 'limited' : 'ok'));
    for (let i = 0; i < 4; i++) call();
    t += 20_000;
    call();
    expect(results).toEqual(['ok', 'ok', 'ok', 'limited', 'ok']);
  });
});

describe('without a client build', () => {
  it('says so in plain words on the pages, and the API still works', async () => {
    const page = await fetch(`${server.url}/s/t-lab`);
    expect(page.status).toBe(503);
    expect(await page.text()).toBe('The game pages are not available right now. Please try again in a few minutes.');
    expect(server.log.some((l) => l.level === 'warn' && l.message.startsWith('The client is not built'))).toBe(true);
  });
});

describe('an unexpected error', () => {
  it('reaches the browser as plain words, and the log with its stack', async () => {
    const log = memoryLogger();
    const app = express();
    app.get('/api/boom', () => {
      throw new Error('secret detail');
    });
    app.get('/page', () => {
      throw new Error('secret detail');
    });
    app.use(errorHandler(log));
    const http = createServer(app).listen(0, '127.0.0.1');
    await new Promise((resolve) => http.once('listening', resolve));
    const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
    try {
      const api = await fetch(`${base}/api/boom`);
      expect(api.status).toBe(500);
      expect(await api.json()).toEqual({ error: 'server', message: 'Something went wrong on our side. Please try again in a moment.' });
      const page = await fetch(`${base}/page`);
      expect(await page.text()).toBe('Something went wrong on our side. Please try again in a moment.');
      expect(log.lines.filter((l) => l.level === 'error')).toHaveLength(2);
      expect(log.lines[0]!.message).toContain('GET /api/boom failed: Error: secret detail');
    } finally {
      http.close();
    }
  });
});

describe('the content security policy', () => {
  it('names the public address for WebSocket connections', () => {
    expect(contentSecurityPolicy('game.example.org')).toContain("connect-src 'self' ws://game.example.org wss://game.example.org");
    expect(contentSecurityPolicy('[::1]:2567')).toContain('ws://[::1]:2567');
  });

  it('ignores a host that is not a host name', () => {
    expect(contentSecurityPolicy('evil.org; script-src *')).toContain("connect-src 'self';");
    expect(contentSecurityPolicy(null)).toContain("connect-src 'self';");
  });
});
