// Messages between the browser and the Colyseus rooms (SPEC 10): the game room and the queue. The
// play site's lobby room is in play.ts.
// Names are constants so both sides use the same strings; client payloads have zod schemas so the
// server can check every message before it touches the game.
import type { EndReason, EventName, GameEvent, PrivateView, PublicView } from '@river/engine';
import { z } from 'zod';
import type { Outcome, StepName } from '../steps.js';

export const ROOMS = { game: 'game', queue: 'queue', lobby: 'lobby' } as const;

/** Why a browser said the game was hidden (see the visibility message). */
export const VISIBILITY_REASONS = ['hidden', 'blur'] as const;
export type VisibilityReason = (typeof VISIBILITY_REASONS)[number];

/** What the browser passes when it joins either room. The token is the session token. */
export interface JoinOptions {
  token: string;
  /** A random id per browser tab, so a second tab can take over and the first one be told. */
  tab: string;
}

export const JoinOptionsSchema = z.strictObject({ token: z.string().min(1).max(200), tab: z.string().min(1).max(100) });

/**
 * What a researcher's page passes to watch a game (join the game room by id). A spectator gets
 * `state` and `fx` for everyone, never `self`, and never takes a seat.
 */
export interface SpectatorJoinOptions {
  /** The server's ADMIN_TOKEN. */
  adminToken: string;
}

export const SpectatorJoinOptionsSchema = z.strictObject({ adminToken: z.string().min(1).max(500) });

/** The most key presses per second the server accepts from one browser; the rest are dropped. */
export const MAX_PRESSES_PER_SECOND = 20;

// ---------------------------------------------------------------- game room

/** Browser to game room. */
export interface GameClientMessages {
  /** A direction key press. `seq` grows by one with every press from this browser (dir and punish). */
  dir: { seq: number; dir: 'up' | 'down' | 'left' | 'right' };
  punish: { seq: number };
  /**
   * `t` is the browser's clock (performance.now()); the server answers with pong. `rtt`, when
   * given, is the last round trip the browser measured in ms; it is kept with the connection log.
   */
  ping: { t: number; rtt?: number };
  /**
   * The game was hidden from the participant or shown again. `reason` says why it was hidden:
   * `hidden` (the tab was hidden or minimised) or `blur` (the window lost focus while the tab
   * stayed visible). Optional, for browsers that do not say.
   */
  visibility: { hidden: boolean; reason?: VisibilityReason };
}

const seq = z.number().int().min(1).max(2 ** 31 - 1);

export const GAME_CLIENT_SCHEMAS: { [K in keyof GameClientMessages]: z.ZodType<GameClientMessages[K]> } = {
  dir: z.strictObject({ seq, dir: z.enum(['up', 'down', 'left', 'right']) }),
  punish: z.strictObject({ seq }),
  ping: z.strictObject({
    t: z.number().refine(Number.isFinite, 'must be a finite number'),
    rtt: z.number().min(0).max(600_000).optional(),
  }),
  visibility: z.strictObject({ hidden: z.boolean(), reason: z.enum(VISIBILITY_REASONS).optional() }),
};

export type GameClientMessage = keyof GameClientMessages;
export const GAME_CLIENT_MESSAGES = Object.keys(GAME_CLIENT_SCHEMAS) as GameClientMessage[];

/** A browser's message if it is one the game room accepts and well formed, otherwise null. */
export function parseGameMessage<K extends GameClientMessage>(type: K, payload: unknown): GameClientMessages[K] | null {
  const schema = GAME_CLIENT_SCHEMAS[type] as z.ZodType<GameClientMessages[K]> | undefined;
  if (!schema) return null;
  const parsed = schema.safeParse(payload);
  return parsed.success ? parsed.data : null;
}

/** Game room to browser. */
export interface GameServerMessages {
  /** Sent once on joining: who you are in this game. */
  welcome: GameWelcome;
  /** What everyone may see, 20 to 30 times a second. */
  state: GameSnapshot;
  /** What only this player may see (own score, own health, last applied seq, cooldowns). */
  self: PrivateView;
  /** Effects this player may know about, for sounds and animations. */
  fx: { events: FxEvent[] };
  pong: { t: number; serverTime: number; tick: number };
  /** The game is over for this player. Ask GET /api/session for what comes next. */
  end: GameEnd;
  notice: GameNotice;
  /**
   * This player ran out of health and the condition has starvation.whenOut: leave, so they go on
   * now while the game goes on for the others. Sent once; `end` still follows at the game's end
   * if the browser is still connected.
   */
  out: GameOut;
}

export type GameServerMessage = keyof GameServerMessages;
export const GAME_SERVER_MESSAGES: readonly GameServerMessage[] = ['welcome', 'state', 'self', 'fx', 'pong', 'end', 'notice', 'out'];

export interface GameWelcome {
  gameId: string;
  seat: number;
  letter: string;
  tickRate: number;
  /** The hash of the settings this game runs on; the browser's copy (with hidden fields removed) differs. */
  settingsHash: string;
}

export interface GameSnapshot extends PublicView {
  /** Server clock (ms since 1970) when this snapshot was taken, for smooth drawing. */
  serverTime: number;
}

/** The events that become fx messages. Each goes only to players eventsVisibleTo lets see it. */
export const FX_EVENTS = ['eat', 'clean', 'punish', 'punish_miss', 'death', 'freeze_end'] as const satisfies readonly EventName[];
export type FxEventName = (typeof FX_EVENTS)[number];

export interface FxEvent {
  event: FxEventName;
  round: number;
  tick: number;
  seat: number | null;
  x: number | null;
  y: number | null;
  value: string | number | null;
  extra: Record<string, unknown> | null;
}

/** The fx messages among a step's events (already filtered for one player). */
export function fxEvents(events: readonly GameEvent[]): FxEvent[] {
  return events.flatMap((e) =>
    (FX_EVENTS as readonly string[]).includes(e.event)
      ? [{ event: e.event as FxEventName, round: e.round, tick: e.tick, seat: e.seat, x: e.x, y: e.y, value: e.value, extra: e.extra }]
      : [],
  );
}

export interface GameEnd {
  reason: EndReason;
  /** The step the session moves to. */
  next: StepName;
}

export interface GameOut {
  /** The step the session moves to. */
  next: StepName;
}

export type GameNotice =
  /** The same session opened the game in another tab; this one stops. */
  | { kind: 'taken_over' }
  /** The server is restarting; the game goes on after a short pause. */
  | { kind: 'server_restarting' }
  /** The server stopped the game; the session moves on with the study's onInterrupted outcome. */
  | { kind: 'interrupted' };

// ---------------------------------------------------------------- queue room

/** Browser to queue room. All carry no data. */
export interface QueueClientMessages {
  /** Confirms a ready check. */
  ready: Record<string, never>;
  /** Leaves the queue for good. */
  leave: Record<string, never>;
  /** "I am still here", after missing a ready check: back into the queue. */
  back: Record<string, never>;
}

export type QueueClientMessage = keyof QueueClientMessages;
export const QUEUE_CLIENT_MESSAGES: readonly QueueClientMessage[] = ['ready', 'leave', 'back'];

export function isQueueMessage(type: unknown): type is QueueClientMessage {
  return typeof type === 'string' && (QUEUE_CLIENT_MESSAGES as readonly string[]).includes(type);
}

/** Queue room to browser. */
export interface QueueServerMessages {
  status: QueueStatus;
  /** A group can start: confirm within the time. */
  ready_check: ReadyCheck;
  /** The ready check ended without a confirmation from this browser: "Are you still there?" */
  missed: Record<string, never>;
  /** The game is ready: join it. */
  seated: GameTicket;
  /** The session ended in the queue (no group could form, or the participant left). Ask GET /api/session for the done screen. */
  released: { outcome: Outcome };
  /**
   * This connection ends and must not join again: the session was opened in another tab (or a
   * newer connection from this tab replaced it). The server closes it right after, with code
   * 4000 (consented).
   */
  notice: QueueNotice;
}

export type QueueServerMessage = keyof QueueServerMessages;
export const QUEUE_SERVER_MESSAGES: readonly QueueServerMessage[] = ['status', 'ready_check', 'missed', 'seated', 'released', 'notice'];

export type QueueNotice =
  /** The same session opened the waiting room in another tab; this one stops. */
  { kind: 'taken_over' };

export interface QueueStatus {
  /** People waiting in this queue now, including you. */
  here: number;
  /** Players a game needs (group.size). */
  needed: number;
  /** The smallest group that may start when the wait runs out (start_smaller), else `needed`. */
  smallest: number;
  /** How long you have waited. */
  waitedSeconds: number;
  maxWaitSeconds: number;
  /** waiting: in the queue; checking: a ready check is on; away: missed a ready check. */
  state: 'waiting' | 'checking' | 'away';
}

export interface ReadyCheck {
  secondsLeft: number;
  /** Players in this check. */
  players: number;
  confirmed: number;
  youConfirmed: boolean;
}

export interface GameTicket {
  /** The Colyseus room id to join (room name ROOMS.game). */
  roomId: string;
  gameId: string;
  seat: number;
}
