// One browser's connection to its game room: joins, feeds the room's messages to the NetGame,
// sends key presses with rising seqs, pings, reports focus, and keeps the seat through drops. The
// SDK reconnects by itself first; when it gives up, this joins again with the session token (the
// server gives the same seat).
import type { PrivateView } from '@river/engine';
import type { FxEvent, GameEnd, GameNotice, GameOut, GameServerMessages, GameSnapshot, GameWelcome, VisibilityReason } from '@river/shared';
import { JOIN_TIMEOUT_MS, joinWithin, Liveness, watchReconnection } from '../net/liveness.js';
import type { KeyAction } from './input.js';
import { PressCounter } from './input.js';
import type { NetGame } from './net-game.js';
import { CONSENTED_CLOSE, JOIN_REFUSED_CODE, ROOM_GONE_CODES, tuneReconnection, type RoomLike } from './room.js';

export type ConnectionStatus =
  /** Joining for the first time. */
  | 'joining'
  | 'live'
  /** The connection dropped; trying to get it back. */
  | 'reconnecting'
  /** Trying failed for a long while. The participant can try again. */
  | 'lost'
  /**
   * The room is not there any more: the game ended while away (the room could not be joined), or
   * the server closed the room without sending this browser its end (code 4000 with no end or
   * notice first: the results were still being saved when the room closed).
   */
  | 'gone'
  /**
   * The server refused this tab's join (code 525): another tab has the seat, or the session has
   * moved on from the game. Trying again cannot help; the session's step says what happened.
   */
  | 'refused'
  /** Ended here: the game is over, another tab took over, or the screen closed. */
  | 'closed';

export interface Timers {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export const BROWSER_TIMERS: Timers = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
};

export interface ConnectionEvents {
  onStatus(status: ConnectionStatus): void;
  onWelcome?(welcome: GameWelcome): void;
  onEnd(end: GameEnd): void;
  /** This player ran out of health and goes on now (starvation.whenOut: leave); the others play on. */
  onOut(out: GameOut): void;
  onNotice(notice: GameNotice): void;
  onFx?(events: readonly FxEvent[]): void;
}

export const PING_MS = 2000;
/** Extra pings soon after joining, so the prediction knows its lead before the first key press (the server takes 5 a second). */
const FIRST_PINGS_MS = [350, 800];
/** Joining again after the SDK gave up: waits between tries, then the longest wait, and how long to keep trying. */
const REJOIN_FIRST_MS = 500;
const REJOIN_MAX_MS = 8000;
const REJOIN_GIVE_UP_MS = 120_000;
/** Presses kept while waiting for the server's lastSeq after a fresh join. */
const HELD_PRESSES = 4;
/**
 * The room sends its state every tick (30 a second) in the countdown, play and breaks. Nothing for
 * this long means the link has gone silent (a laptop asleep, Wi-Fi that passes nothing) although
 * the socket has not closed: the screen says it is reconnecting, and the SDK reconnects at once.
 */
export const GAME_SILENCE_MS = 2000;

export class GameConnection {
  private room: RoomLike | null = null;
  private status: ConnectionStatus = 'joining';
  private readonly counter = new PressCounter();
  private readonly held: KeyAction[] = [];
  private ping: unknown = null;
  private firstPings: unknown[] = [];
  private retry: unknown = null;
  private rejoinSince: number | null = null;
  private rejoinWait = REJOIN_FIRST_MS;
  private hidden = false;
  /** Why the game is hidden: the tab is hidden, or only the window lost focus. */
  private hiddenWhy: VisibilityReason | null = null;
  /** The last round trip measured, ms, sent with the next ping for the server's connection log. */
  private lastRtt: number | null = null;
  private closing = false;
  private ended = false;
  private readonly liveness: Liveness;
  /** Stops watching the SDK's reconnection for an attempt that is stuck. */
  private stopStuckWatch: () => void = () => {};

  constructor(
    private readonly join: () => Promise<RoomLike>,
    private readonly game: NetGame,
    private readonly events: ConnectionEvents,
    private readonly timers: Timers = BROWSER_TIMERS,
  ) {
    this.liveness = new Liveness({
      limitMs: GAME_SILENCE_MS,
      // The room stops sending once the game is over.
      expecting: () => this.room !== null && this.status === 'live' && !this.ended && this.game.latest?.phase !== 'ended',
      onSilent: () => this.onSilent(),
      timers,
    });
  }

  get current(): ConnectionStatus {
    return this.status;
  }

  start(): void {
    this.liveness.start();
    void this.connect();
  }

  /**
   * A key press during play. While the connection is down a press is dropped: it could only reach
   * the server late, and the character goes on as the server moves it.
   */
  press(action: KeyAction): void {
    if (this.status === 'reconnecting') return;
    if (!this.room || !this.counter.ready) {
      if (this.held.length < HELD_PRESSES) this.held.push(action);
      return;
    }
    this.send(action);
  }

  /**
   * The tab was hidden or the window lost focus (true, with which of the two), or both are back
   * (false). Only a change of `hidden` is sent: the server counts those.
   */
  setHidden(hidden: boolean, reason: VisibilityReason | null = null): void {
    const changed = hidden !== this.hidden;
    this.hidden = hidden;
    // Kept up to date for a reconnection, which says it again.
    this.hiddenWhy = hidden ? reason : null;
    if (changed) this.sendVisibility(this.room);
  }

  /** Leaves the room for good (the screen is closing or the participant went on). */
  close(): void {
    this.closing = true;
    this.liveness.stop();
    this.stopStuckWatch();
    this.stopTimers();
    const room = this.room;
    this.room = null;
    if (room) {
      room.removeAllListeners();
      // After out the game goes on for the others, and its messages keep coming until the room is
      // left; without a listener the SDK warns about each one.
      room.onMessage('*', () => {});
      void room.leave(true).catch(() => undefined);
    }
    this.setStatus('closed');
  }

  /** After 'lost': try again now. */
  retryNow(): void {
    if (this.status !== 'lost') return;
    this.rejoinSince = this.timers.now();
    this.rejoinWait = REJOIN_FIRST_MS;
    void this.connect();
  }

  // ---------------------------------------------------------------- inside

  private async connect(): Promise<void> {
    if (this.closing) return;
    let room: RoomLike;
    try {
      // A join that hears nothing (a silent link) is given up and tried again.
      room = await joinWithin(this.join(), JOIN_TIMEOUT_MS, this.timers);
    } catch (error) {
      if (this.closing) return;
      const code = (error as { code?: unknown } | null)?.code;
      if (code === JOIN_REFUSED_CODE) {
        this.setStatus('refused');
        return;
      }
      if (typeof code === 'number' && ROOM_GONE_CODES.includes(code)) {
        this.setStatus('gone');
        return;
      }
      this.scheduleRejoin();
      return;
    }
    if (this.closing) {
      void room.leave(true).catch(() => undefined);
      return;
    }
    this.attach(room);
  }

  private attach(room: RoomLike): void {
    this.room = room;
    this.rejoinSince = null;
    this.rejoinWait = REJOIN_FIRST_MS;
    // A drop in the first seconds of a game matters as much as any other, and the game should be
    // back soon after the network is (room.ts).
    tuneReconnection(room.reconnection);
    this.counter.rejoin();
    this.liveness.heard();
    room.onMessage('welcome', (welcome: GameWelcome) => this.events.onWelcome?.(welcome));
    room.onMessage('state', (snapshot: GameSnapshot) => {
      this.heard();
      this.game.onState(snapshot, this.timers.now());
    });
    room.onMessage('self', (view: PrivateView) => {
      this.heard();
      this.onSelf(view);
    });
    room.onMessage('fx', (message: { events: FxEvent[] }) => {
      this.game.onFx(message.events);
      this.events.onFx?.(message.events);
    });
    room.onMessage('pong', (pong: GameServerMessages['pong']) => {
      this.heard();
      const now = this.timers.now();
      this.lastRtt = now - pong.t;
      this.game.onPong(pong.t, pong.serverTime, now);
    });
    room.onMessage('end', (end: GameEnd) => {
      this.ended = true;
      this.events.onEnd(end);
    });
    room.onMessage('out', (out: GameOut) => {
      this.ended = true;
      this.events.onOut(out);
    });
    room.onMessage('notice', (notice: GameNotice) => this.onNotice(notice));
    room.onDrop(() => {
      this.game.onConnectionLost(this.timers.now());
      if (!this.ended) this.setStatus('reconnecting');
      this.stopStuckWatch();
      this.stopStuckWatch = watchReconnection(room.reconnection, this.timers, () => this.abandon(room));
    });
    room.onReconnect(() => {
      this.stopStuckWatch();
      this.liveness.heard();
      this.setStatus('live');
      if (this.hidden) this.sendVisibility(room);
    });
    room.onLeave((code) => this.onLeave(room, code));
    this.startPing();
    if (this.hidden) this.sendVisibility(room);
    this.setStatus('live');
  }

  /** A message came. One after a silence that did not close the socket (the link was only slow) means it is back. */
  private heard(): void {
    this.liveness.heard();
    if (this.status === 'reconnecting' && this.room) this.setStatus('live');
  }

  /**
   * Nothing has come for a while although the room should be sending: the link has gone silent
   * without closing. The screen says it is reconnecting, and the socket is closed as a drop so the
   * SDK reconnects at once (the server dropped this browser seconds ago and counts it as away).
   */
  private onSilent(): void {
    const room = this.room;
    if (!room) return;
    this.game.onConnectionLost(this.timers.now());
    this.setStatus('reconnecting');
    room.dropConnection?.();
  }

  private onSelf(view: PrivateView): void {
    this.counter.observe(view.lastSeq);
    this.game.onSelf(view);
    if (this.held.length) for (const action of this.held.splice(0)) this.send(action);
  }

  private onNotice(notice: GameNotice): void {
    if (notice.kind === 'server_restarting') {
      this.events.onNotice(notice);
      return;
    }
    // Another tab took over, or the server stopped the game: this connection ends here.
    this.ended = true;
    this.events.onNotice(notice);
    this.close();
  }

  /**
   * The SDK's reconnection is stuck on an attempt that hears nothing: it is given up, and this
   * joins again with the session token (the server gives the same seat), as when the SDK gives up.
   */
  private abandon(room: RoomLike): void {
    if (room !== this.room || this.closing || this.ended) return;
    this.room = null;
    this.stopTimers();
    room.removeAllListeners();
    room.onMessage('*', () => {});
    void room.leave(true).catch(() => undefined);
    this.rejoinSince ??= this.timers.now();
    this.scheduleRejoin();
  }

  private onLeave(room: RoomLike, code: number): void {
    this.stopStuckWatch();
    if (room !== this.room) return;
    this.room = null;
    this.game.onConnectionLost(this.timers.now());
    this.stopTimers();
    room.removeAllListeners();
    if (this.closing || this.ended) {
      this.setStatus('closed');
      return;
    }
    // Closed by the server with no end and no notice before it: the room has closed for good.
    if (code === CONSENTED_CLOSE) {
      this.setStatus('gone');
      return;
    }
    this.rejoinSince ??= this.timers.now();
    this.scheduleRejoin();
  }

  private scheduleRejoin(): void {
    this.rejoinSince ??= this.timers.now();
    if (this.timers.now() - this.rejoinSince > REJOIN_GIVE_UP_MS) {
      this.setStatus('lost');
      return;
    }
    this.setStatus(this.status === 'joining' ? 'joining' : 'reconnecting');
    const wait = this.rejoinWait;
    this.rejoinWait = Math.min(REJOIN_MAX_MS, this.rejoinWait * 2);
    this.retry = this.timers.setTimeout(() => void this.connect(), wait);
  }

  private sendVisibility(room: RoomLike | null): void {
    room?.send('visibility', this.hidden && this.hiddenWhy ? { hidden: true, reason: this.hiddenWhy } : { hidden: this.hidden });
  }

  private send(action: KeyAction): void {
    const room = this.room;
    if (!room) return;
    const seq = this.counter.next();
    if (action.kind === 'dir') {
      room.send('dir', { seq, dir: action.dir });
      this.game.onPress(action.dir, seq, this.timers.now());
    } else {
      room.send('punish', { seq });
    }
  }

  private startPing(): void {
    if (this.ping !== null) this.timers.clearInterval(this.ping);
    const send = () => {
      const t = this.timers.now();
      this.room?.send('ping', this.lastRtt === null ? { t } : { t, rtt: Math.round(this.lastRtt) });
    };
    send();
    for (const handle of this.firstPings) this.timers.clearTimeout(handle);
    this.firstPings = FIRST_PINGS_MS.map((ms) => this.timers.setTimeout(send, ms));
    this.ping = this.timers.setInterval(send, PING_MS);
  }

  private stopTimers(): void {
    if (this.ping !== null) this.timers.clearInterval(this.ping);
    if (this.retry !== null) this.timers.clearTimeout(this.retry);
    for (const handle of this.firstPings) this.timers.clearTimeout(handle);
    this.ping = null;
    this.retry = null;
    this.firstPings = [];
  }

  private setStatus(status: ConnectionStatus): void {
    if (status === this.status) return;
    this.status = status;
    this.events.onStatus(status);
  }
}
