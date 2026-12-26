// A friends' game's lobby (docs/PLAY.md section 5, "The lobby room") over Colyseus: joins the lobby
// room with the visitor token, passes on what the server says, and stays connected by itself, as
// the waiting room does (queue.ts). A dropped connection is first retried by Colyseus; if the room
// is lost for good, it joins again with growing pauses until the screen closes it. The lobby
// closing, or another tab taking over, stops it for good; a join the server refuses (code 525) is
// said at once, so the page can ask where the visitor is now. The lobby sends a beat every 2
// seconds, so a link that goes silent without closing is found and reconnected (liveness.ts).
import type { Room } from '@colyseus/sdk';
import {
  ROOMS,
  type JoinOptions,
  type LobbyClientMessage,
  type LobbyClientMessages,
  type LobbyCloseWhy,
  type LobbyServerMessages,
  type LobbyStarted,
  type LobbyView,
  type PlayResult,
  type StartRefusedWhy,
} from '@river/shared';
import { dropSocket, JOIN_REFUSED_CODE, tuneReconnection } from '../game/room.js';
import { backoff } from '../session/retry.js';
import { JOIN_TIMEOUT_MS, joinWithin, Liveness, watchReconnection, type LivenessTimers } from './liveness.js';
import type { LostHow, QueueConnectionState } from './queue.js';

export type LobbyConnectionState = QueueConnectionState;

export interface LobbyHandlers {
  onView(view: LobbyView): void;
  onStarted(started: LobbyStarted): void;
  onStartRefused(refused: { why: StartRefusedWhy; message: string }): void;
  onResult(result: PlayResult): void;
  /** The lobby closed, or this member was removed. The connection has stopped and does not join again. */
  onClosed(closed: { why: LobbyCloseWhy; message: string }): void;
  onConnection(state: LobbyConnectionState, how?: LostHow): void;
  /** The server refused the join (code 525): another tab has the visitor, or they are no longer in a lobby. It tries again quietly. */
  onRefused(error: unknown): void;
  /** Another tab took over (the server's notice). The connection has stopped and does not join again. */
  onTakenOver(): void;
}

export interface LobbyConnection {
  /** False when there is no connection right now and the message could not be sent. */
  send<K extends LobbyClientMessage>(type: K, payload: LobbyClientMessages[K]): boolean;
  close(): void;
}

export type LobbyConnector = (options: JoinOptions, handlers: LobbyHandlers) => LobbyConnection;

/** The lobby sends a beat every 2 seconds; nothing for this long while connected means the link is silent. */
export const LOBBY_SILENCE_MS = 6000;

const PAGE_TIMERS: LivenessTimers = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
};

/** Joins the lobby room through the browser's Colyseus client. */
export const joinLobby: LobbyConnector = (options, handlers) => {
  let room: Room | null = null;
  let closed = false;
  /** The lobby closed or another tab took over: a lost room is not joined again. */
  let finished = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let open = false;
  let stopStuckWatch: () => void = () => {};
  const liveness = new Liveness({
    limitMs: LOBBY_SILENCE_MS,
    expecting: () => open && room !== null && !finished && !closed,
    onSilent: () => {
      const silent = room;
      if (!silent) return;
      open = false;
      handlers.onConnection('lost', 'silent');
      dropSocket(silent);
    },
    timers: PAGE_TIMERS,
  });

  async function join(): Promise<void> {
    try {
      const { colyseus } = await import('./client.js');
      const joined = await joinWithin(colyseus().joinOrCreate(ROOMS.lobby, options), JOIN_TIMEOUT_MS, PAGE_TIMERS);
      if (closed) {
        void joined.leave();
        return;
      }
      failures = 0;
      room = joined;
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
      joinLater();
    }
  }

  function listen(joined: Room): void {
    const on = <K extends keyof LobbyServerMessages>(type: K, handle: (payload: LobbyServerMessages[K]) => void) =>
      joined.onMessage(type, (payload: LobbyServerMessages[K]) => {
        if (room === joined) liveness.heard();
        if (!closed && room === joined) handle(payload);
      });
    on('lobby', handlers.onView);
    on('beat', () => {});
    on('started', handlers.onStarted);
    on('start_refused', handlers.onStartRefused);
    on('result', ({ result }) => handlers.onResult(result));
    on('closed', (message) => {
      finished = true;
      handlers.onClosed(message);
    });
    on('notice', (notice) => {
      if (notice.kind !== 'taken_over') return;
      finished = true;
      handlers.onTakenOver();
    });
    joined.onDrop(() => {
      open = false;
      if (!closed && !finished) handlers.onConnection('lost');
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

  function abandon(joined: Room): void {
    if (room !== joined || closed || finished) return;
    room = null;
    open = false;
    joined.removeAllListeners();
    void joined.leave(true).catch(() => undefined);
    joinLater();
  }

  function joinLater(lost = true): void {
    failures += 1;
    if (lost) handlers.onConnection('lost');
    timer = setTimeout(() => void join(), backoff(failures));
  }

  handlers.onConnection('connecting');
  liveness.start();
  void join();

  return {
    send(type, payload) {
      if (!room || !open) return false;
      room.send(type, payload);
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
