// The play site's protocol (docs/PLAY.md section 5): the HTTP API under /api/play, the lobby
// room's messages in both directions, and the views they carry. Zod schemas check everything a
// browser sends. The browser keeps its visitor token in localStorage (river:play:visitor) and
// sends it as `Authorization: Bearer <token>`, with its tab id in TAB_HEADER on every request.
import type { MapDef, SeatSpec, Settings } from '@river/engine';
import { z } from 'zod';
import type { DeviceInfo, DeviceProblem } from '../device.js';
import type { PageId, PageOverride } from '../instructions/types.js';
import { DeviceInfoSchema, TabSchema, type PausedWhy } from './api.js';
import type { GameTicket } from './rooms.js';

export const PLAY_PATHS = {
  /** POST: where this visitor is, the play file's browser copy, and what the device lacks. */
  visit: '/api/play/visit',
  /** GET: where this visitor is now. */
  place: '/api/play/place',
  /** POST: a game with computer players. */
  solo: '/api/play/solo',
  /** POST: solo, the same group and rules again; friends, back to the lobby and ready. */
  again: '/api/play/again',
  /** POST: make a friends' game (a lobby). */
  lobbies: '/api/play/lobbies',
  /** POST: join a friends' game by its code. */
  join: '/api/play/join',
  /** POST: leave the solo or friends' lobby. */
  leave: '/api/play/leave',
  /** POST: leave the running game (the HUD's "Leave the game"). */
  leaveGame: '/api/play/leave-game',
} as const;

/** The play session token of the game this browser holds (sessionStorage river:play:game:<gameId>), sent with a visit. */
export const GAME_TOKEN_HEADER = 'x-river-game-token';

/** How many players a friends' game may have, at most (the rules' group.size bounds it further). */
export const MAX_PLAY_SEATS = 16;

// ---------------------------------------------------------------- places

export type PlayMode = 'solo' | 'friends';

/** Why a friends' game closed. */
export type LobbyClosedWhy = 'idle' | 'expired' | 'empty' | 'restarting';
/** Why a member was taken out of a friends' game. */
export type RemovedWhy = 'away' | 'by_creator';

/** Where a visitor is. The browser shows the screen for it. */
export type PlayPlace =
  | {
      at: 'home';
      /** The visitor left this lobby, which is still open ("Join it again"). */
      left?: { code: string };
      /** The visitor's lobby closed. */
      closed?: { code: string; why: LobbyClosedWhy };
      /** The visitor was taken out of a lobby. */
      removed?: { code: string; why: RemovedWhy };
      /** A friends' game the visitor played, rebuilt from the database after a restart (no names). */
      lastResult?: PlayResult;
    }
  /** Another tab of this visitor has its lobby or game open (`has` says which); `takeOver` on a visit moves it here. */
  | { at: 'other_tab'; has: 'lobby' | 'game' }
  /** In a friends' lobby: join ROOMS.lobby with the visitor token. */
  | { at: 'lobby'; code: string }
  /** In a running game: join it with `joinById(game.roomId, { token, tab })`. `seatNote` as in LobbyStarted. */
  | { at: 'game'; game: GameTicket; token: string; rules: string; mode: PlayMode; players: PlayGamePlayer[]; seatNote?: string }
  /** Solo only: the last game's result, and what Play again starts. */
  | { at: 'result'; result: PlayResult; again: { preset: string; rules: string } };

/** A seat of a running game, as it was at Start. Which kind a computer player is, is told only in the result. */
export interface PlayGamePlayer {
  seat: number;
  letter: string;
  /** The name a person typed (friends' games only), or null. */
  name: string | null;
  computer: boolean;
}

// ---------------------------------------------------------------- results

/**
 * How a play game ended. `abandoned`: nobody pressed a key for a minute. `left`: the solo player
 * left, or every person seated in a friends' game left it.
 */
export type PlayEndReason = 'time' | 'all_out' | 'interrupted' | 'abandoned' | 'left';

export interface PlayResultPlayer {
  seat: number;
  letter: string;
  name: string | null;
  /** A computer player's kind, told after the game; null for a person. */
  computer: { label: string; about: string } | null;
  eaten: number;
  cleaned: number;
  score: number;
  /** Seconds into the game when the player ran out of health (rules with health), else null. */
  outAt: number | null;
}

export interface PlayResult {
  gameId: string;
  mode: PlayMode;
  /** The rules' id in the play file. */
  rules: string;
  endReason: PlayEndReason;
  /** Seconds of play (not counting the countdown). */
  secondsPlayed: number;
  /** The seat of the browser it is sent to, or null. */
  you: number | null;
  /** In seat order. */
  players: PlayResultPlayer[];
  totals: { eaten: number; cleaned: number };
  /**
   * About how many of `secondsPlayed` the oranges could not grow because the river held too much
   * trash. Null when the game's full record is gone (pruned); left out by servers from before it
   * existed.
   */
  growthStoppedSeconds?: number | null;
}

// ---------------------------------------------------------------- the browser's copy of the play file

export interface PublicPlayRule {
  id: string;
  label: string;
  description: string;
  /** Seats in a game (group.size): solo fills them all. */
  seats: number;
  minutes: number;
  /** For the browser's engine (browserSettings: no name, seed or bot seats). */
  condition: { settings: Settings; map: MapDef };
  practice: { durationSeconds: number; settings: Settings; seats: SeatSpec[] };
}

export interface PublicPlayConfig {
  /** What the site is called (play.yaml `name`): the first page's heading and every tab's title. Never written into the pages. */
  name: string;
  /** One quiet line on the first page about where the game comes from; `link.text` is a part of `text` that links. Null: no line. */
  credit: { text: string; link: { text: string; url: string } | null } | null;
  notice: { title: string; body: string[]; link: { text: string; url: string } | null };
  /** The first is the default. */
  rules: PublicPlayRule[];
  /** The browser builds the pages per mode with playPages. */
  instructions: { pages: PageId[]; overrides: Partial<Record<PageId, PageOverride>> };
  /** The first is the default. Which kinds are in them is told after the game. */
  presets: { id: string; label: string; description: string }[];
  friends: { sizes: number[]; fill: { id: string; label: string; description: string }[] };
  device: { desktopOnly: true; minWidth: number };
  audio: { enabled: boolean };
}

// ---------------------------------------------------------------- HTTP

export interface VisitRequest {
  tab: string;
  device: DeviceInfo;
  /** Move the visitor's game or lobby to this tab (after "Play here instead"). */
  takeOver?: boolean;
}

export const VisitRequestSchema = z.strictObject({ tab: TabSchema, device: DeviceInfoSchema, takeOver: z.boolean().optional() }) satisfies z.ZodType<VisitRequest>;

export interface VisitResponse {
  /** The visitor token as presented, or null when the browser has none (or an unknown one: forget it). A visit never makes a visitor. */
  token: string | null;
  config: PublicPlayConfig;
  place: PlayPlace;
  deviceProblems: DeviceProblem[];
  /** Why no new game, lobby or join is taken now (the `why` of play_closed), or null while play is open. The closed screen asks with a visit until it is null. */
  playClosed: PausedWhy | null;
}

/** The answer to every action: the visitor token (as presented, or new on a first action that succeeded) and where the visitor is now. */
export interface PlayAnswer {
  token: string;
  place: PlayPlace;
}

const playId = z.string().min(1).max(64);

export interface SoloRequest {
  /** A preset id of solo.presets. */
  preset: string;
  /** A rules id. */
  rules: string;
}

export const SoloRequestSchema = z.strictObject({ preset: playId, rules: playId }) satisfies z.ZodType<SoloRequest>;

export interface LobbyOptions {
  /** Players in a game, people and computer players (one of friends.sizes). */
  size: number;
  /** A rules id. */
  rules: string;
  /** A preset id of friends.fill to fill empty places with, or null to leave them empty. */
  fill: string | null;
}

export const LobbyOptionsSchema = z.strictObject({
  size: z.number().int().min(2).max(MAX_PLAY_SEATS),
  rules: playId,
  fill: playId.nullable(),
}) satisfies z.ZodType<LobbyOptions>;

export interface JoinRequest {
  /** A code or a whole invite link (normalizeCode). */
  code: string;
  /** The name to show in the lobby (normalizeName); one that fails the rule is left out. */
  name?: string;
}

export const JoinRequestSchema = z.strictObject({ code: z.string().max(200), name: z.string().max(64).optional() }) satisfies z.ZodType<JoinRequest>;

/** again, leave and leave-game send an empty object. */
export const EmptyRequestSchema = z.strictObject({});

// ---------------------------------------------------------------- the lobby room

/** One place of the next game, in seat order. */
export type LobbyPlace =
  | { seat: number; letter: string; kind: 'person'; name: string | null; away: boolean; ready: boolean }
  | { seat: number; letter: string; kind: 'computer'; label: string }
  | { seat: number; letter: string; kind: 'empty' };

export interface LobbyView {
  code: string;
  options: LobbyOptions;
  /** open: between games; starting: the creator pressed Start; playing: the lobby's game runs. */
  state: 'open' | 'starting' | 'playing';
  /** One per seat of the next game, in seat order (the running game's seats are in `started.players`). */
  places: LobbyPlace[];
  /** The seat this member would take. */
  you: number;
  /** The seat of the member who starts the games. */
  creator: number;
  canStart: boolean;
  /** Why Start cannot start now, or a note on who it leaves out; null when there is nothing to say. */
  startNote: string | null;
  /** The last game's result, with `you` set for this member. */
  last: PlayResult | null;
  /** The lobby this visitor left to join this one, while it is open and has room ("Go back to it"). */
  leftOther?: { code: string };
  /** The creator only: who may not join again, for "Let them join again" (allow). */
  removed?: { id: string; label: string }[];
}

/** Browser to lobby room. */
export interface LobbyClientMessages {
  name: { name: string };
  /** Any member but the creator. */
  ready: { ready: boolean };
  /** The creator, between games. */
  options: LobbyOptions;
  /** The creator. */
  start: Record<string, never>;
  /** The creator, for a member not playing the running game (the seat in LobbyView.places). */
  remove: { seat: number };
  /** The creator: an id from LobbyView.removed. */
  allow: { id: string };
}

export const LOBBY_CLIENT_SCHEMAS: { [K in keyof LobbyClientMessages]: z.ZodType<LobbyClientMessages[K]> } = {
  name: z.strictObject({ name: z.string().max(64) }),
  ready: z.strictObject({ ready: z.boolean() }),
  options: LobbyOptionsSchema,
  start: z.strictObject({}) as z.ZodType<Record<string, never>>,
  remove: z.strictObject({ seat: z.number().int().min(1).max(MAX_PLAY_SEATS) }),
  allow: z.strictObject({ id: z.string().min(1).max(40) }),
};

export type LobbyClientMessage = keyof LobbyClientMessages;
export const LOBBY_CLIENT_MESSAGES = Object.keys(LOBBY_CLIENT_SCHEMAS) as LobbyClientMessage[];

/** A browser's lobby message if it is one the lobby takes and well formed, otherwise null. */
export function parseLobbyMessage<K extends LobbyClientMessage>(type: K, payload: unknown): LobbyClientMessages[K] | null {
  const schema = LOBBY_CLIENT_SCHEMAS[type] as z.ZodType<LobbyClientMessages[K]> | undefined;
  if (!schema) return null;
  const parsed = schema.safeParse(payload);
  return parsed.success ? parsed.data : null;
}

export type StartRefusedWhy = 'busy' | 'closed' | 'too_few' | 'failed' | 'restarting';
/** Why a lobby connection is closed: the lobby closed, or this member was removed. */
export type LobbyCloseWhy = LobbyClosedWhy | 'removed';

export interface LobbyStarted {
  game: GameTicket;
  /** The play session token to join the game with. */
  token: string;
  rules: string;
  players: PlayGamePlayer[];
  /**
   * Only when this member plays under another letter than their lobby place's (a game without
   * computer players, where a member before them was not seated): "You play as B this game."
   */
  seatNote?: string;
}

/** Lobby room to browser. */
export interface LobbyServerMessages {
  lobby: LobbyView;
  /** Every 2 seconds, so the browser can tell a silent link (with the views). */
  beat: Record<string, never>;
  /** To each member seated in a new game, and again on attach while seated. */
  started: LobbyStarted;
  /** To everyone, after a Start that could not start. */
  start_refused: { why: StartRefusedWhy; message: string };
  /** To every member connected, when a game is over. */
  result: { result: PlayResult };
  /** Before the close, when another tab took over. */
  notice: { kind: 'taken_over' };
  /** Before the close, when the lobby closes or this member was removed. */
  closed: { why: LobbyCloseWhy; message: string };
}

export type LobbyServerMessage = keyof LobbyServerMessages;
export const LOBBY_SERVER_MESSAGES: readonly LobbyServerMessage[] = ['lobby', 'beat', 'started', 'start_refused', 'result', 'notice', 'closed'];
