// Plain HTTP(S) requests and a WebSocket handshake for the smoke test, made with node:http and
// node:https so that every header comes back as sent (a header sent twice shows twice) and the
// certificate can be read, or not checked for a server with its own (Caddy on localhost).
import { createHash, randomBytes } from 'node:crypto';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import type { Socket } from 'node:net';
import type { PeerCertificate, TLSSocket } from 'node:tls';

export interface Reply {
  status: number;
  /** Every value of every header, by lower-case name, in the order they came. */
  headers: Map<string, string[]>;
  body: Buffer;
  /** The server's certificate, for https. */
  certificate: PeerCertificate | null;
}

export interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  /** Do not check the certificate (a server with a certificate of its own making). */
  insecure?: boolean;
  timeoutMs?: number;
}

/** No answer at all: nothing listening, no such name, a bad certificate, a cut connection. */
export class NetworkError extends Error {}

/** The first value of a header, or null. */
export function header(reply: Reply, name: string): string | null {
  return reply.headers.get(name.toLowerCase())?.[0] ?? null;
}

export function request(url: URL, options: RequestOptions = {}): Promise<Reply> {
  const { method = 'GET', headers = {}, body, insecure = false, timeoutMs = 15_000 } = options;
  const client = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = client.request(url, { method, headers, agent: false, rejectUnauthorized: !insecure }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: headersOf(res), body: Buffer.concat(chunks), certificate: certificateOf(res.socket) }));
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`no answer from ${url.host} within ${timeoutMs / 1000} s`)));
    req.on('error', (error) => reject(new NetworkError(describeNetworkError(url, error))));
    req.end(body);
  });
}

function headersOf(res: IncomingMessage): Map<string, string[]> {
  const headers = new Map<string, string[]>();
  for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) {
    const name = res.rawHeaders[i]!.toLowerCase();
    headers.set(name, [...(headers.get(name) ?? []), res.rawHeaders[i + 1]!]);
  }
  return headers;
}

function certificateOf(socket: Socket | null): PeerCertificate | null {
  const tls = socket as TLSSocket | null;
  if (!tls || typeof tls.getPeerCertificate !== 'function') return null;
  const certificate = tls.getPeerCertificate();
  return certificate && Object.keys(certificate).length ? certificate : null;
}

/** The usual network errors in plain words. */
export function describeNetworkError(url: URL, error: Error & { code?: string }): string {
  const where = url.host;
  switch (error.code) {
    case 'ECONNREFUSED':
      return `nothing answers at ${where} (connection refused)`;
    case 'ENOTFOUND':
      return `the name ${url.hostname} is not in DNS`;
    case 'ETIMEDOUT':
    case 'ECONNRESET':
      return `the connection to ${where} was cut or timed out (${error.code})`;
    case 'DEPTH_ZERO_SELF_SIGNED_CERT':
    case 'SELF_SIGNED_CERT_IN_CHAIN':
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
    case 'CERT_HAS_EXPIRED':
    case 'ERR_TLS_CERT_ALTNAME_INVALID':
      return `the certificate of ${where} is not valid (${error.code}); use --insecure only for a server with its own certificate, such as Caddy on localhost`;
    default:
      return error.message;
  }
}

// ---------------------------------------------------------------- WebSocket

/** RFC 6455: the server proves it read the key by hashing it with this. */
const WEBSOCKET_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const OPCODE = { text: 1, binary: 2, close: 8, ping: 9, pong: 10 } as const;

export interface WebSocketResult {
  /** Milliseconds from the request to the switch to WebSocket. */
  upgradeMs: number;
  /** Milliseconds from sending a message to its answer. */
  answerMs: number;
  /** The code the server closed with, or null if it closed without one. */
  closeCode: number | null;
}

/**
 * Opens a WebSocket at `/` without a room. Colyseus treats that as a latency check: it answers each
 * message and closes the connection normally after a second. Nothing is joined or saved, so this
 * is safe on a server with participants.
 */
export function websocketProbe(base: URL, { insecure = false, timeoutMs = 10_000 } = {}): Promise<WebSocketResult> {
  const url = new URL('/', base);
  const client = url.protocol === 'https:' ? https : http;
  const key = randomBytes(16).toString('base64');
  const started = Date.now();
  return new Promise((resolve, reject) => {
    let socket: Socket | null = null;
    let settled = false;
    const timer = setTimeout(() => {
      const seconds = timeoutMs / 1000;
      fail(new Error(socket ? `no answer through the WebSocket within ${seconds} s` : `no switch to a WebSocket within ${seconds} s (is the proxy passing WebSocket upgrades on?)`));
    }, timeoutMs);
    const finish = (result: WebSocketResult) => {
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket?.destroy();
      req.destroy();
      reject(error);
    };
    const req = client.request(url, {
      agent: false,
      rejectUnauthorized: !insecure,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': key, Origin: base.origin },
    });
    req.on('error', (error) => fail(new Error(describeNetworkError(url, error))));
    req.on('response', (res) => {
      res.resume();
      fail(new Error(`the server answered ${res.statusCode} instead of switching to a WebSocket (is the proxy passing Upgrade on?)`));
    });
    req.on('upgrade', (res, upgraded, head) => {
      socket = upgraded;
      const upgradeMs = Date.now() - started;
      const expected = createHash('sha1').update(key + WEBSOCKET_GUID).digest('base64');
      if (res.headers['sec-websocket-accept'] !== expected) {
        fail(new Error('the WebSocket answer did not carry the right Sec-WebSocket-Accept'));
        return;
      }
      let buffered: Buffer = head;
      let sentAt = Date.now();
      let answerMs: number | null = null;
      const onData = () => {
        for (let frame = readFrame(buffered); frame; frame = readFrame(buffered)) {
          buffered = buffered.subarray(frame.size);
          if ((frame.opcode === OPCODE.binary || frame.opcode === OPCODE.text) && answerMs === null) answerMs = Date.now() - sentAt;
          if (frame.opcode === OPCODE.ping) upgraded.write(clientFrame(OPCODE.pong, frame.payload));
          if (frame.opcode === OPCODE.close) {
            const closeCode = frame.payload.length >= 2 ? frame.payload.readUInt16BE(0) : null;
            if (answerMs === null) fail(new Error(`the server closed the WebSocket (code ${closeCode ?? 'none'}) without answering`));
            else {
              finish({ upgradeMs, answerMs, closeCode });
              upgraded.end(clientFrame(OPCODE.close, frame.payload.subarray(0, 2)));
            }
            return;
          }
        }
      };
      upgraded.on('data', (chunk: Buffer) => {
        buffered = Buffer.concat([buffered, chunk]);
        onData();
      });
      upgraded.on('error', (error) => fail(error));
      upgraded.on('close', () => fail(new Error('the WebSocket was cut before the server closed it')));
      sentAt = Date.now();
      upgraded.write(clientFrame(OPCODE.binary, Buffer.from([0])));
      onData();
    });
    req.end();
  });
}

interface Frame {
  opcode: number;
  payload: Buffer;
  /** Bytes the frame took, header included. */
  size: number;
}

/** One whole frame from the start of `buffer`, or null while it has not all come. */
export function readFrame(buffer: Buffer): Frame | null {
  if (buffer.length < 2) return null;
  const opcode = buffer[0]! & 0x0f;
  const masked = (buffer[1]! & 0x80) !== 0;
  let length = buffer[1]! & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (buffer.length < 4) return null;
    length = buffer.readUInt16BE(2);
    offset = 4;
  } else if (length === 127) {
    if (buffer.length < 10) return null;
    length = Number(buffer.readBigUInt64BE(2));
    offset = 10;
  }
  const start = offset + (masked ? 4 : 0);
  if (buffer.length < start + length) return null;
  const payload = Buffer.from(buffer.subarray(start, start + length));
  if (masked) for (let i = 0; i < payload.length; i++) payload[i]! ^= buffer[offset + (i % 4)]!;
  return { opcode, payload, size: start + length };
}

/** A final, masked frame from the client (as RFC 6455 requires), for payloads under 126 bytes. */
export function clientFrame(opcode: number, payload: Buffer): Buffer {
  if (payload.length >= 126) throw new Error('clientFrame is for short payloads only');
  const mask = randomBytes(4);
  const body = Buffer.from(payload);
  for (let i = 0; i < body.length; i++) body[i]! ^= mask[i % 4]!;
  return Buffer.concat([Buffer.from([0x80 | opcode, 0x80 | body.length]), mask, body]);
}
