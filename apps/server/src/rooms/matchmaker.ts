// What Colyseus's matchmaking routes accept: only the methods the browser uses, and cross-origin
// requests only from the study's own address. Colyseus keeps these settings in one module-wide
// object (matchMaker.controller), so they are set once, when the rooms are defined.
import { matchMaker } from '@colyseus/core';
import type { Env } from '../config/env.js';

/**
 * The client joins the waiting room with joinOrCreate and its game with joinById; the SDK's own
 * reconnect() also goes through the matchmaker. `create` and `join` would let anyone make rooms
 * and seat reservations without a token, so they are not offered.
 */
export const EXPOSED_METHODS = ['joinOrCreate', 'joinById', 'reconnect'];

export function configureMatchmaker(env: Env): void {
  const controller = matchMaker.controller;
  controller.exposedMethods = [...EXPOSED_METHODS];
  const allowed = env.publicUrl ? new URL(env.publicUrl).origin : null;
  // Colyseus's defaults allow every origin ('*') and reflect any Origin with credentials. The
  // allowed origin, if any, is added per request below.
  const { 'Access-Control-Allow-Origin': _any, ...rest } = controller.DEFAULT_CORS_HEADERS;
  controller.DEFAULT_CORS_HEADERS = rest as typeof controller.DEFAULT_CORS_HEADERS;
  controller.getCorsHeaders = (headers: Headers): Record<string, string> => {
    const origin = headers.get('origin');
    if (allowed) return origin === allowed ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {};
    // In production without PUBLIC_URL the pages and the matchmaker share one origin: no CORS.
    if (env.production) return {};
    // In development the Vite dev server, on another port, calls the matchmaker directly.
    return { 'Access-Control-Allow-Origin': origin ?? '*', Vary: 'Origin' };
  };
}
