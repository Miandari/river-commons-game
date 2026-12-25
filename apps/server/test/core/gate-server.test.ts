// The request gate on the whole server: Colyseus's matchmaking routes never read a large or
// unmeasured body, offer only the methods the browser uses, answer other origins with no CORS,
// and the browser's own joins still work.
import { request } from 'node:http';
import { Client } from '@colyseus/sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestServer, TEST_HOST, type TestServer } from '../helpers/server.js';
import { httpParticipant } from '../helpers/sessions.js';

const PUBLIC_URL = 'https://game.example.org';

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer({ env: { PUBLIC_URL } });
});
afterAll(async () => {
  await server?.stop();
});

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function send(method: string, path: string, headers: Record<string, string | number>, body?: string | Buffer): Promise<Reply> {
  const { port } = new URL(server.url);
  return new Promise((resolve, reject) => {
    const req = request({ host: TEST_HOST, port, method, path, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: text }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

describe('the matchmaking routes', () => {
  it('refuse 1 MB bodies with 413 without keeping them', async () => {
    const body = Buffer.from(JSON.stringify({ token: 'x', tab: 'y', pad: 'a'.repeat(1024 * 1024) }));
    const before = process.memoryUsage().heapUsed;
    for (let i = 0; i < 20; i++) {
      const reply = await send('POST', '/matchmake/joinOrCreate/queue', { 'content-type': 'application/json', 'content-length': body.length }, body);
      expect(reply.status).toBe(413);
    }
    // Read and parsed, 20 such bodies would hold well over 40 MB in seat reservations for 15 s.
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(24 * 1024 * 1024);
  });

  it('refuse a body that does not give its length', async () => {
    const reply = await send('POST', '/matchmake/joinOrCreate/queue', { 'content-type': 'application/json', 'transfer-encoding': 'chunked' }, '{}');
    expect(reply.status).toBe(413);
  });

  it('offer only joinOrCreate, joinById and reconnect', async () => {
    const body = JSON.stringify({});
    for (const method of ['create', 'join']) {
      const reply = await send('POST', `/matchmake/${method}/queue`, { 'content-type': 'application/json', 'content-length': body.length }, body);
      expect(reply.status, method).toBeGreaterThanOrEqual(400);
      expect(JSON.parse(reply.body).error).toBe(`invalid method "${method}"`);
    }
    // No room was made for them.
    expect(server.deps.live.queues()).toEqual([]);
  });

  it('answer a preflight from another origin with no CORS, and the study’s own origin with it', async () => {
    const preflight = (path: string, origin: string) => send('OPTIONS', path, { origin, 'access-control-request-method': 'POST' });
    const api = await preflight('/api/session', 'https://evil.example');
    expect(api.status).toBe(404);
    expect(api.headers['access-control-allow-origin']).toBeUndefined();
    const evil = await preflight('/matchmake/joinOrCreate/queue', 'https://evil.example');
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
    const own = await preflight('/matchmake/joinOrCreate/queue', PUBLIC_URL);
    expect(own.headers['access-control-allow-origin']).toBe(PUBLIC_URL);
  });

  it('still seat a browser that joins the waiting room as the client does', async () => {
    const p = await httpParticipant(server, 't-quick');
    const room = await new Client(server.url).joinOrCreate('queue', { token: p.token, tab: p.tab });
    const status = await new Promise((resolve) => room.onMessage('status', resolve));
    expect(status).toMatchObject({ state: 'waiting' });
    await room.leave();
  });
});
