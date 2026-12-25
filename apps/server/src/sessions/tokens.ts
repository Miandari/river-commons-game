// Session ids and tokens. A token is 32 random bytes; only its SHA-256 hash is stored.
import { createHash, randomBytes, randomInt } from 'node:crypto';

export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Our id for a session, never the platform's: "s-" and 16 hex digits. */
export function newSessionId(): string {
  return `s-${randomBytes(8).toString('hex')}`;
}

/** A number in [0, 1) from the system's secure random source. */
export function secureRandom(): number {
  return randomInt(2 ** 47) / 2 ** 47;
}
