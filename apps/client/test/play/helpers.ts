// What the play tests share: the shipped play file's browser copy, a fake play API that answers
// as the server does, a fake lobby connection, and a controller wired to them.
import { loadPlay } from '@river/shared/node';
import {
  apiError,
  ERROR_STATUS,
  publicPlayConfig,
  type ApiErrorCode,
  type ApiError,
  type JoinOptions,
  type LobbyView,
  type PausedWhy,
  type PlayAnswer,
  type PlayPlace,
  type PlayResult,
  type PublicPlayConfig,
  type VisitResponse,
} from '@river/shared';
import { vi } from 'vitest';
import type { ApiResult } from '../../src/net/api.js';
import type { LobbyConnection, LobbyConnector, LobbyHandlers } from '../../src/net/lobby.js';
import type { PlayApi, PlayAuth } from '../../src/play/api.js';
import { PlayController, type PlayDeps } from '../../src/play/controller.js';
import { playStorage } from '../../src/play/storage.js';

// The repo's config/ (the default, as the field tests' maps).
const loaded = loadPlay();
/** The shipped play file as the browser gets it. */
export const CONFIG: PublicPlayConfig = publicPlayConfig(loaded.play, loaded.conditions);

export const DESKTOP = { width: 1280, height: 800, mobile: false, pointer: 'fine' } as const;
export const PHONE = { width: 390, height: 800, mobile: true, pointer: 'coarse' } as const;

export const TOKEN = 'visitor-token-1';
export const CODE = 'K7RW3F9M';

export const ok = <T>(value: T): ApiResult<T> => ({ ok: true, value });
export const fails = <T>(error: ApiErrorCode, extra: Partial<ApiError> = {}): ApiResult<T> => ({
  ok: false,
  kind: 'api',
  status: ERROR_STATUS[error],
  error: { ...apiError(error), ...extra },
});
export const unreachable = <T>(): ApiResult<T> => ({ ok: false, kind: 'network', detail: 'offline' });

export const answer = (place: PlayPlace, token = TOKEN): ApiResult<PlayAnswer> => ok({ token, place });

export function gamePlace(mode: 'solo' | 'friends' = 'solo', gameId = 'play-0001'): Extract<PlayPlace, { at: 'game' }> {
  return {
    at: 'game',
    mode,
    game: { roomId: `room-${gameId}`, gameId, seat: mode === 'solo' ? 1 : 2 },
    token: `game-token-${gameId}`,
    rules: 'points',
    players: [
      { seat: 1, letter: 'A', name: mode === 'friends' ? 'Kim' : null, computer: false },
      { seat: 2, letter: 'B', name: mode === 'friends' ? 'Sam' : null, computer: mode === 'solo' },
      { seat: 3, letter: 'C', name: null, computer: true },
      { seat: 4, letter: 'D', name: null, computer: true },
    ],
  };
}

export function result(change: Partial<PlayResult> = {}): PlayResult {
  return {
    gameId: 'play-0001',
    mode: 'solo',
    rules: 'points',
    endReason: 'time',
    secondsPlayed: 180,
    you: 1,
    players: [
      { seat: 1, letter: 'A', name: null, computer: null, eaten: 14, cleaned: 3, score: 14, outAt: null },
      { seat: 2, letter: 'B', name: null, computer: { label: 'Helper', about: 'Takes out trash whenever there is some, and eats when the river is clean.' }, eaten: 4, cleaned: 22, score: 4, outAt: null },
      { seat: 3, letter: 'C', name: null, computer: { label: 'Eater', about: 'Only eats oranges. It never takes out trash.' }, eaten: 22, cleaned: 0, score: 22, outAt: null },
      { seat: 4, letter: 'D', name: null, computer: { label: 'People-like', about: 'Goes to the river and leaves it at random.' }, eaten: 1, cleaned: 5, score: 1, outAt: null },
    ],
    totals: { eaten: 41, cleaned: 30 },
    ...change,
  };
}

export function lobbyView(change: Partial<LobbyView> = {}): LobbyView {
  return {
    code: CODE,
    options: { size: 4, rules: 'points', fill: 'people_like' },
    state: 'open',
    places: [
      { seat: 1, letter: 'A', kind: 'person', name: 'Kim', away: false, ready: true },
      { seat: 2, letter: 'B', kind: 'person', name: null, away: false, ready: false },
      { seat: 3, letter: 'C', kind: 'computer', label: 'People-like' },
      { seat: 4, letter: 'D', kind: 'computer', label: 'People-like' },
    ],
    you: 1,
    creator: 1,
    canStart: true,
    startNote: null,
    last: null,
    ...change,
  };
}

type Reply<B> = (auth: PlayAuth, body: B) => ApiResult<PlayAnswer> | Promise<ApiResult<PlayAnswer>>;

/** Answers each call with the reply set for it (by default: home for a visit, and the visitor's token). */
export class FakePlayApi implements PlayApi {
  calls: { method: keyof PlayApi; auth: PlayAuth; body?: unknown }[] = [];
  visitPlace: PlayPlace = { at: 'home' };
  visitToken: string | null = null;
  deviceProblems: VisitResponse['deviceProblems'] = [];
  playClosed: PausedWhy | null = null;
  visitReply: ((auth: PlayAuth) => ApiResult<VisitResponse>) | null = null;
  replies: { [K in Exclude<keyof PlayApi, 'visit'>]?: Reply<unknown> } = {};

  private record(method: keyof PlayApi, auth: PlayAuth, body?: unknown) {
    this.calls.push({ method, auth: { ...auth }, ...(body !== undefined ? { body } : {}) });
  }

  callsTo(method: keyof PlayApi) {
    return this.calls.filter((c) => c.method === method);
  }

  visit = async (auth: PlayAuth, request: unknown) => {
    this.record('visit', auth, request);
    if (this.visitReply) return this.visitReply(auth);
    return ok<VisitResponse>({ token: this.visitToken ?? auth.token, config: CONFIG, place: this.visitPlace, deviceProblems: this.deviceProblems, playClosed: this.playClosed });
  };

  private reply(method: Exclude<keyof PlayApi, 'visit'>, auth: PlayAuth, body?: unknown) {
    this.record(method, auth, body);
    const handler = this.replies[method];
    if (!handler) return Promise.resolve(answer({ at: 'home' }, auth.token ?? TOKEN));
    return Promise.resolve(handler(auth, body));
  }

  place = (auth: PlayAuth) => this.reply('place', auth);
  solo = (auth: PlayAuth, body: unknown) => this.reply('solo', auth, body);
  again = (auth: PlayAuth) => this.reply('again', auth);
  lobbies = (auth: PlayAuth, body: unknown) => this.reply('lobbies', auth, body);
  join = (auth: PlayAuth, body: unknown) => this.reply('join', auth, body);
  leave = (auth: PlayAuth) => this.reply('leave', auth);
  leaveGame = (auth: PlayAuth) => this.reply('leaveGame', auth);
}

/** A lobby connection the test drives: what the page sent, and the handlers to answer with. */
export class FakeLobby {
  joins: JoinOptions[] = [];
  handlers: LobbyHandlers | null = null;
  sent: { type: string; payload: unknown }[] = [];
  open = true;
  closed = 0;

  connect: LobbyConnector = (options, handlers) => {
    this.joins.push(options);
    this.handlers = handlers;
    handlers.onConnection('connecting');
    const connection: LobbyConnection = {
      send: (type, payload) => {
        if (!this.open) return false;
        this.sent.push({ type, payload });
        return true;
      },
      close: () => {
        this.closed += 1;
      },
    };
    return connection;
  };
}

export interface Setup {
  api: FakePlayApi;
  lobby: FakeLobby;
  controller: PlayController;
  deps: PlayDeps;
}

export function setup(change: Partial<PlayDeps> = {}, api = new FakePlayApi(), lobby = new FakeLobby()): Setup {
  const deps: PlayDeps = {
    api,
    connectLobby: lobby.connect,
    tab: 'tab-1',
    device: () => ({ ...DESKTOP }),
    storage: playStorage,
    path: '/',
    replaceUrl: vi.fn(),
    now: () => Date.now(),
    ...change,
  };
  return { api, lobby, controller: new PlayController(deps), deps };
}

/** The current screen's name, or for a place its place and view ("home/main", "lobby/last"). */
export function where(controller: PlayController): string {
  const { screen } = controller.getState();
  return screen.name === 'place' ? `${screen.place.at}/${screen.view.name}` : screen.name;
}
