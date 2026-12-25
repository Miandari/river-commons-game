// The request gate on a bare HTTP server: matchmaking bodies are refused before anything reads
// them, matchmaking requests are limited per address (as Express would see it), and preflights
// are answered only for the matchmaking routes.
import { createServer, request, type IncomingMessage, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addressKey, clientAddress } from '../../src/http/address.js';
import { installRequestGate, LINGER_MS, MATCHMAKE_BODY_LIMIT } from '../../src/http/gate.js';

let server: Server;
let port: number;
/** Requests that got past the gate, and how many body bytes the listener behind it read. */
const passed: Array<{ method: string; url: string; bytes: number }> = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let bytes = 0;
    req.on('data', (chunk: Buffer) => (bytes += chunk.length));
    req.on('end', () => {
      passed.push({ method: req.method!, url: req.url!, bytes });
      res.end('ok');
    });
  });
  const trust = express().set('trust proxy', 'loopback').get('trust proxy fn');
  installRequestGate(server, { trust, matchmakeLimit: { burst: 3, perMinute: 60, now: () => 0 } });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

interface Reply {
  status: number;
  headers: IncomingMessage['headers'];
  body: string;
}

/** Sends a request by hand: `body` is written as given, `headers` may claim a length the body does not have. */
function send(method: string, path: string, headers: Record<string, string | number>, body?: string | Buffer, end = true): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: text }));
    });
    // An error after the reply arrived does not matter; one before it fails the test at once.
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    if (end) req.end();
  });
}

describe('the request gate', () => {
  it('refuses a large matchmaking body with 413 without reading it', async () => {
    const big = Buffer.alloc(1024 * 1024, 'a');
    const reply = await send('POST', '/matchmake/joinOrCreate/queue', { 'content-type': 'application/json', 'content-length': big.length }, big);
    expect(reply.status).toBe(413);
    expect(JSON.parse(reply.body)).toEqual({ code: 413, error: 'The request is too large.' });
    expect(passed.filter((p) => p.url.startsWith('/matchmake/'))).toEqual([]);
  });

  it('cuts the connection of a refused body that keeps coming, after the reply', async () => {
    // A sender that ignores the reply and goes on writing a 50 MB body, as an attacker would.
    const started = Date.now();
    const result = await new Promise<{ reply: string; ms: number }>((resolve) => {
      const socket = connect(port, '127.0.0.1', () => {
        socket.write(`POST /matchmake/joinOrCreate/queue HTTP/1.1\r\nHost: x\r\nContent-Length: ${50 * 1024 * 1024}\r\n\r\n`);
        const chunk = Buffer.alloc(64 * 1024, 'a');
        const pump = () => {
          while (!socket.destroyed && socket.write(chunk));
          if (!socket.destroyed) socket.once('drain', pump);
        };
        pump();
      });
      let reply = '';
      socket.on('data', (data: Buffer) => (reply += data.toString()));
      socket.on('error', () => {});
      socket.on('close', () => resolve({ reply, ms: Date.now() - started }));
    });
    expect(result.reply.split('\r\n')[0]).toBe('HTTP/1.1 413 Payload Too Large');
    // Cut once a little more than LINGER_BYTES were thrown away, long before LINGER_MS.
    expect(result.ms).toBeLessThan(LINGER_MS);
  });

  it('answers at once when a request claims a huge body, so nothing waits to buffer it', async () => {
    // Only a few bytes of the claimed 100 MB are ever sent, and the request is never ended.
    const reply = await send('POST', '/matchmake/joinOrCreate/queue', { 'content-type': 'application/json', 'content-length': 100 * 1024 * 1024 }, '{"token":', false);
    expect(reply.status).toBe(413);
  });

  it('refuses a matchmaking body that does not give its length', async () => {
    const reply = await send('POST', '/matchmake/joinOrCreate/queue', { 'content-type': 'application/json', 'transfer-encoding': 'chunked' }, '{}');
    expect(reply.status).toBe(413);
    expect(JSON.parse(reply.body).error).toBe('The request must give its length.');
  });

  it('lets a join of normal size through, then limits matchmaking per address', async () => {
    const body = JSON.stringify({ token: 'x'.repeat(64), tab: 'tab-1' });
    expect(body.length).toBeLessThan(MATCHMAKE_BODY_LIMIT);
    const join = () => send('POST', '/matchmake/joinById/abc', { 'content-type': 'application/json', 'content-length': body.length }, body);
    expect((await join()).status).toBe(200);
    expect(passed.at(-1)).toEqual({ method: 'POST', url: '/matchmake/joinById/abc', bytes: body.length });
    expect((await join()).status).toBe(200);
    expect((await join()).status).toBe(200);
    const limited = await join();
    expect(limited.status).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    // The API is not the gate's to limit: Express does that.
    expect((await send('GET', '/api/health', {})).status).toBe(200);
  });

  it('answers preflights only for the matchmaking routes', async () => {
    const api = await send('OPTIONS', '/api/session', { origin: 'https://evil.example', 'access-control-request-method': 'POST' });
    expect(api.status).toBe(404);
    expect(api.headers['access-control-allow-origin']).toBeUndefined();
    expect(JSON.parse(api.body)).toMatchObject({ error: 'not_found' });
    expect((await send('OPTIONS', '/', { origin: 'https://evil.example' })).status).toBe(404);
    expect((await send('OPTIONS', '/matchmake/joinOrCreate/queue', { origin: 'https://evil.example' })).status).toBe(200);
  });
});

describe('the address a limit counts', () => {
  const trusting = (setting: string | boolean) => express().set('trust proxy', setting).get('trust proxy fn');
  const req = (remoteAddress: string, forwarded?: string) =>
    ({ socket: { remoteAddress }, headers: forwarded ? { 'x-forwarded-for': forwarded } : {} }) as unknown as IncomingMessage;

  it('is the one Express gives as req.ip', () => {
    const app = express().set('trust proxy', 'loopback');
    for (const [remote, forwarded] of [
      ['127.0.0.1', '203.0.113.9'],
      ['10.0.0.137', '127.0.0.1'],
      ['127.0.0.1', '198.51.100.1, 127.0.0.1'],
      ['::1', undefined],
    ] as const) {
      const expressReq = Object.assign(Object.create(app.request), { app, ...req(remote, forwarded) });
      expect(clientAddress(req(remote, forwarded), app.get('trust proxy fn'))).toBe(expressReq.ip);
    }
  });

  it('ignores X-Forwarded-For from a socket that is not a trusted proxy', () => {
    expect(clientAddress(req('10.0.0.137', '192.0.2.1'), trusting('loopback'))).toBe('10.0.0.137');
    expect(clientAddress(req('10.0.0.137', '192.0.2.1'), trusting('loopback, uniquelocal'))).toBe('192.0.2.1');
    expect(clientAddress(req('127.0.0.1', '192.0.2.1'), trusting(false))).toBe('127.0.0.1');
  });

  it('counts an IPv6 address by its /64 and a mapped IPv4 address as IPv4', () => {
    expect(addressKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:1:2::/64');
    expect(addressKey('2001:db8:1:2::1')).toBe('2001:db8:1:2::/64');
    expect(addressKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(addressKey('::ffff:192.0.2.7')).toBe('192.0.2.7');
    expect(addressKey('192.0.2.7')).toBe('192.0.2.7');
    expect(addressKey(undefined)).toBe('unknown');
  });
});
