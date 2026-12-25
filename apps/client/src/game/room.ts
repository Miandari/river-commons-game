// The part of a Colyseus 0.18 Room the game uses. A real Room satisfies it, and so does the
// simulated room of the dev harness (dev/field-sim-server.ts), so both run the same code.

export interface RoomLike {
  readonly roomId: string;
  onMessage(type: string, callback: (payload: never) => void): () => void;
  send(type: string, payload?: unknown): void;
  /** Leaves; `consented` false is treated by the server as a drop. Resolves with the close code. */
  leave(consented?: boolean): Promise<number>;
  /** The room is gone for this client: left, closed by the server, or reconnection gave up. */
  onLeave(callback: (code: number, reason?: string) => void): unknown;
  /** The connection dropped and the SDK is trying to get it back. */
  onDrop(callback: (code: number, reason?: string) => void): unknown;
  /** The SDK got the connection back (same session, same seat). */
  onReconnect(callback: () => void): unknown;
  removeAllListeners(): void;
  /**
   * Closes the socket as a dropped connection, so the SDK reconnects at once: for a link that has
   * gone silent without closing. (Not `leave(false)`: that waits for a close handshake, which a
   * silent link cannot finish.)
   */
  dropConnection?(): void;
  /** The SDK's reconnection settings and state (a real Room has more fields); `retryCount` counts its attempts. */
  reconnection?: { minUptime: number; maxRetries: number; maxDelay: number; retryCount?: number };
}

/**
 * How the SDK reconnects a dropped room by itself (game and waiting room alike). Its defaults wait
 * 0.2, 0.4, 0.8, 1.6, 3.2 and then 5 s between tries, so after an outage of a few seconds the room
 * came back up to 5 s after the network did; and it does not try at all for a room joined less
 * than 5 s before. Here a drop is retried at once whatever the uptime, the waits stop growing at
 * 1 s, and there are more tries, so the SDK keeps trying for about as long as before (about a
 * minute; after that the screens join again by themselves).
 */
export const RECONNECTION = { minUptime: 0, maxDelay: 1000, maxRetries: 58 } as const;

export function tuneReconnection(reconnection: { minUptime: number; maxRetries: number; maxDelay: number } | undefined): void {
  if (!reconnection) return;
  reconnection.minUptime = RECONNECTION.minUptime;
  reconnection.maxDelay = RECONNECTION.maxDelay;
  reconnection.maxRetries = RECONNECTION.maxRetries;
}

/** The close code of a leave the client asked for (CloseCode.CONSENTED in @colyseus/shared-types). */
export const CONSENTED_CLOSE = 4000;

/**
 * CloseCode.MAY_TRY_RECONNECT. Closing the socket with it makes the SDK report the drop at once and
 * reconnect (it does the same when the browser goes offline), without waiting for the close
 * handshake; any other code waits for it. The server takes it as a drop, not a leave.
 */
export const MAY_TRY_RECONNECT = 4010;

/** Closes a Colyseus room's socket as a dropped connection (see RoomLike.dropConnection). */
export function dropSocket(room: { connection?: { close(code?: number, reason?: string): void } }): void {
  room.connection?.close(MAY_TRY_RECONNECT, 'no messages');
}

/** Matchmaking error codes meaning the room is not there any more (ErrorCode in @colyseus/shared-types). */
export const ROOM_GONE_CODES: readonly number[] = [522, 524];

/**
 * The server refused the join (ErrorCode.AUTH_FAILED): the session has moved on from the game, or
 * another tab holds it now. Trying again cannot help; the session's step says what comes next.
 */
export const JOIN_REFUSED_CODE = 525;
