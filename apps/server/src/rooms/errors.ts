// What both rooms share about errors and secrets: a refused join reaches the browser in plain
// words without being logged as a server error, other room errors go to the server's log, and the
// admin token is compared in constant time.
import { createHash, timingSafeEqual } from 'node:crypto';
import { ErrorCode, ServerError, type RoomException, type RoomMethodName } from '@colyseus/core';
import type { Logger } from '../log.js';
import { SessionError } from '../sessions/errors.js';

/**
 * Runs a join's or a reconnection's checks. A SessionError (an old tab, a session at another
 * step, a wrong token) becomes a Colyseus ServerError with the same plain message and code 525
 * (AUTH_FAILED): Colyseus logs those as one warning line outside production and not at all in
 * production, instead of as an error with its stack.
 */
export function checked<T>(check: () => T): T {
  try {
    return check();
  } catch (error) {
    if (error instanceof SessionError) throw new ServerError(ErrorCode.AUTH_FAILED, error.message);
    throw error;
  }
}

/** Logs a room's error, except a ServerError the room threw on purpose to refuse a join or a room. */
export function logRoomError(log: Logger, room: string, error: RoomException, method: RoomMethodName): void {
  const cause = (error as { cause?: unknown }).cause ?? error;
  const refusal = method === 'onAuth' || method === 'onReconnect' || method === 'onCreate';
  if (refusal && cause instanceof ServerError) return;
  log.error(`${room}: ${method} failed`, cause);
}

export function sameSecret(given: string, expected: string): boolean {
  return timingSafeEqual(digest(given), digest(expected));
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}
