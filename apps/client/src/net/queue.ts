// The waiting room (SPEC 9 "Waiting") over Colyseus: joins the queue room with the session token,
// passes on what the server says, and stays connected by itself. A dropped connection is first
// retried by Colyseus (same seat in the room); if the room is lost for good, it joins again with
// growing pauses until the session leaves the queue (seated or released) or the screen closes it.
// Another tab taking over stops it for good (the server's notice), and a join the server refuses
// (an old tab, or the session moved on) is said at once so the session can be asked where it is.
// The room says how things stand every second; a link that goes silent without closing (a laptop
// asleep, Wi-Fi that passes nothing) is said at once and reconnected (liveness.ts).
import type { Room } from '@colyseus/sdk';
import {
  ROOMS,
  type GameTicket,
  type JoinOptions,
  type Outcome,
  type QueueClientMessage,
  type QueueServerMessages,
  type QueueStatus,
  type ReadyCheck,
} from '@river/shared';
import { dropSocket, JOIN_REFUSED_CODE, tuneReconnection } from '../game/room.js';
import { backoff } from '../session/retry.js';
import { JOIN_TIMEOUT_MS, joinWithin, Liveness, watchReconnection, type LivenessTimers } from './liveness.js';

/** connecting: the first join; open: in the queue; lost: the connection dropped and is being retried. */
export type QueueConnectionState = 'connecting' | 'open' | 'lost';

/**
 * How a lost connection was found. The SDK's own drops are often back within a second, so the
 * screen waits a moment before saying so; a link found silent has already been quiet for seconds.
 */
export type LostHow = 'dropped' | 'silent';

export interface QueueHandlers {
  onStatus(status: QueueStatus): void;
  onReadyCheck(check: ReadyCheck): void;
  onMissed(): void;
  onSeated(ticket: GameTicket): void;
  onReleased(outcome: Outcome): void;
  onConnection(state: QueueConnectionState, how?: LostHow): void;
  /** A join failed (the server could not be reached, or had a problem). The connection keeps trying. */
  onJoinFailed(error: unknown): void;
  /**
   * The server refused the join (code 525): another tab has the session, or it is no longer at the
   * waiting step. Not a lost connection, so nothing says the waiting room cannot be reached; the
   * session's step says what happened. The connection tries again quietly in case it is still waiting.
   */
  onRefused(error: unknown): void;
  /** Another tab took over (the server's notice). The connection has stopped and does not join again. */
  onTakenOver(): void;
}

export interface QueueConnection {
  /** False when there is no connection right now and the message could not be sent. */
  send(message: QueueClientMessage): boolean;
  close(): void;
}

export type QueueConnector = (options: JoinOptions, handlers: QueueHandlers) => QueueConnection;

/**
 * The waiting room sends its status every second. Nothing for this long while connected means the
 * link has gone silent (the server has stopped counting this browser as here by then).
 */
export const QUEUE_SILENCE_MS = 4000;

const PAGE_TIMERS: LivenessTimers = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
};

/** Joins the queue room through the browser's Colyseus client. */
export const joinQueue: QueueConnector = (options, handlers) => {
  let room: Room | null = null;
  let closed = false;
  /** Seated or released: the queue is done with this session, so a lost room is not joined again. */
  let finished = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Connected now (joined, or the SDK got the connection back), and not dropped since. */
  let open = false;
  /** Stops watching the SDK's reconnection for an attempt that is stuck. */
  let stopStuckWatch: () => void = () => {};
  const liveness = new Liveness({
    limitMs: QUEUE_SILENCE_MS,
    expecting: () => open && room !== null && !finished && !closed,
    onSilent: () => {
      const silent = room;
      if (!silent) return;
      open = false;
      handlers.onConnection('lost', 'silent');
      // The SDK reports the drop (said already) and reconnects at once.
      dropSocket(silent);
    },
    timers: PAGE_TIMERS,
  });

  async function join(): Promise<void> {
    try {
      // Colyseus comes with the game's chunk (fetched with the field), not with the first screens.
      const { colyseus } = await import('./client.js');
      // A join that hears nothing (a silent link) is given up and tried again.
      const joined = await joinWithin(colyseus().joinOrCreate(ROOMS.queue, options), JOIN_TIMEOUT_MS, PAGE_TIMERS);
      if (closed) {
        void joined.leave();
        return;
      }
      failures = 0;
      room = joined;
      // As the game's room: a drop soon after joining is reconnected too, and soon (game/room.ts).
      tuneReconnection(joined.reconnection);
      listen(joined);
      open = true;
      liveness.heard();
      handlers.onConnection('open');
    } catch (error) {
      if (closed) return;
      if ((error as { code?: unknown } | null)?.code === JOIN_REFUSED_CODE) {
        handlers.onRefused(error);
        joinLater(false);
        return;
      }
      handlers.onJoinFailed(error);
      joinLater();
    }
  }

  function listen(joined: Room): void {
    const on = <K extends keyof QueueServerMessages>(type: K, handle: (payload: QueueServerMessages[K]) => void) =>
      joined.onMessage(type, (payload: QueueServerMessages[K]) => {
        if (room === joined) liveness.heard();
        if (!closed && room === joined) handle(payload);
      });
    on('status', handlers.onStatus);
    on('ready_check', handlers.onReadyCheck);
    on('missed', () => handlers.onMissed());
    on('seated', (ticket) => {
      finished = true;
      handlers.onSeated(ticket);
    });
    on('released', ({ outcome }) => {
      finished = true;
      handlers.onReleased(outcome);
    });
    // Sent right before the server closes this connection for another tab (code 4000).
    on('notice', (notice) => {
      if (notice.kind !== 'taken_over') return;
      finished = true;
      handlers.onTakenOver();
    });
    joined.onDrop(() => {
      open = false;
      if (!closed) handlers.onConnection('lost');
      stopStuckWatch();
      stopStuckWatch = watchReconnection(joined.reconnection, PAGE_TIMERS, () => abandon(joined));
    });
    joined.onReconnect(() => {
      stopStuckWatch();
      open = true;
      liveness.heard();
      if (!closed) handlers.onConnection('open');
    });
    joined.onLeave(() => {
      stopStuckWatch();
      open = false;
      if (room === joined) room = null;
      if (!closed && !finished) joinLater();
    });
  }

  /** The SDK's reconnection is stuck on an attempt that hears nothing: give it up and join again. */
  function abandon(joined: Room): void {
    if (room !== joined || closed || finished) return;
    room = null;
    open = false;
    joined.removeAllListeners();
    void joined.leave(true).catch(() => undefined);
    joinLater();
  }

  /** Joins again after a pause; `lost` says that the waiting room could not be reached. */
  function joinLater(lost = true): void {
    failures += 1;
    if (lost) handlers.onConnection('lost');
    timer = setTimeout(() => void join(), backoff(failures));
  }

  handlers.onConnection('connecting');
  liveness.start();
  void join();

  return {
    send(message) {
      if (!room) return false;
      room.send(message, {});
      return true;
    },
    close() {
      closed = true;
      liveness.stop();
      stopStuckWatch();
      clearTimeout(timer);
      void room?.leave();
      room = null;
    },
  };
};
