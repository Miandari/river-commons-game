// Where the game server is, and the one Colyseus client the browser uses. Only the game, the
// waiting room and the admin's live view import it (the first two with import()), so Colyseus is
// not part of the first screens' download. The HTTP API's base is in api.ts.
//
// In production the client is served by the game server, so everything is same-origin.
// In dev, Vite serves the client on its own port: HTTP calls to /api go through Vite's proxy
// (vite.config.ts), and Colyseus connects straight to the server (VITE_SERVER_URL, or port 2567
// on the same host).
import { Client } from '@colyseus/sdk';

/** The game server's origin, for Colyseus. */
export function serverOrigin(): string {
  const fromEnv = import.meta.env.VITE_SERVER_URL as string | undefined;
  if (fromEnv) return fromEnv.replace(/\/$/, '');
  if (import.meta.env.DEV) return `${location.protocol}//${location.hostname}:2567`;
  return location.origin;
}

let client: Client | null = null;

/** The browser's Colyseus client, made once. */
export function colyseus(): Client {
  client ??= new Client(serverOrigin());
  return client;
}
