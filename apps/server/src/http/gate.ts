// The first look at every HTTP request, in front of Colyseus and Express. Colyseus's matchmaking
// route (POST /matchmake/:method/:room) reads and parses a body of any size before any check, and
// keeps the options in a seat reservation, so a few large POSTs could fill the heap and stop the
// server. The gate refuses such a body before anything reads it, limits matchmaking requests per
// address, and answers preflight requests only where the matchmaking routes need them.
import type { IncomingMessage, RequestListener, Server, ServerResponse } from 'node:http';
import { apiError } from '@river/shared';
import { clientAddress, type TrustProxy } from './address.js';
import { RateBuckets, type RateLimitOptions } from './rate-limit.js';

/** The largest join options a browser sends to the matchmaker (a token and a tab id: well under 1 kB). */
export const MATCHMAKE_BODY_LIMIT = 8 * 1024;
const MATCHMAKE_PATH = '/matchmake/';
const TOO_MANY = 'Too many requests came at once. Please wait a moment and try again.';

export interface GateOptions {
  /** Express's compiled trust proxy setting, so the matchmaking limit counts the address req.ip would give. */
  trust: TrustProxy;
  /** Matchmaking requests each address may make (the API's limit). */
  matchmakeLimit: RateLimitOptions;
}

/**
 * Puts the gate in front of the server's request listeners, in their order. Call it after
 * Colyseus has bound its routes (after listen), which puts its own listener first; WebSocket
 * upgrades are not request events and are not touched.
 */
export function installRequestGate(server: Server, options: GateOptions): void {
  const listeners = server.listeners('request') as RequestListener[];
  server.removeAllListeners('request');
  const matchmaking = new RateBuckets(options.matchmakeLimit);
  server.on('request', (req: IncomingMessage, res: ServerResponse) => {
    const path = (req.url ?? '/').split('?')[0]!;
    const matchmake = path.startsWith(MATCHMAKE_PATH);
    if (req.method === 'OPTIONS' && !matchmake) return refuse(req, res, 404, { error: 'not_found' });
    if (matchmake && req.method === 'POST') {
      const refusal = matchmakeRefusal(req);
      if (refusal) return refuse(req, res, 413, { code: 413, error: refusal });
      const wait = matchmaking.take(clientAddress(req, options.trust));
      if (wait !== null) return refuse(req, res, 429, { code: 429, error: TOO_MANY }, { 'Retry-After': String(wait) });
    }
    for (const listener of listeners) listener.call(server, req, res);
  });
}

/** Why a matchmaking request's body is refused before it is read, or null. */
function matchmakeRefusal(req: IncomingMessage): string | null {
  const length = req.headers['content-length'];
  // A body without a length (chunked) could be any size: the SDK always sends one.
  if (length === undefined || req.headers['transfer-encoding'] !== undefined) return 'The request must give its length.';
  const bytes = Number(length);
  if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > MATCHMAKE_BODY_LIMIT) return 'The request is too large.';
  return null;
}

/**
 * How much of a refused body is read and thrown away, and for how long, before the connection is
 * cut. Closing at once, with the body still arriving, makes the system answer with a reset that
 * can reach the sender before it has read the reply; reading a little on (as nginx's lingering
 * close does) lets the reply arrive, while nothing of the body is kept.
 */
export const LINGER_BYTES = 2 * 1024 * 1024;
export const LINGER_MS = 5000;

/** Answers without keeping any of the body: what still arrives is thrown away, up to a limit, then the connection is cut. */
function refuse(req: IncomingMessage, res: ServerResponse, status: number, body: object, headers: Record<string, string> = {}): void {
  const json = JSON.stringify(status === 404 && req.url?.startsWith('/api') ? apiError('not_found') : body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(json), 'Cache-Control': 'no-store', ...headers });
  res.end(json);
  let discarded = 0;
  const cut = () => req.socket.destroy();
  const timer = setTimeout(cut, LINGER_MS);
  timer.unref();
  req.on('data', (chunk: Buffer) => {
    discarded += chunk.length;
    if (discarded > LINGER_BYTES) cut();
  });
  req.once('end', () => clearTimeout(timer));
  req.once('close', () => clearTimeout(timer));
}
