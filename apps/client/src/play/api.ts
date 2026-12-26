// The play site's HTTP API (docs/PLAY.md section 5) as the browser calls it. Every call sends the
// tab id, the visitor token when the browser has one, and the token of the game this tab holds,
// so the server keeps that token instead of making a new one. Answers come back as the session
// API's do (net/api.ts): the server's answer, its error in its own words, or no answer at all.
import {
  GAME_TOKEN_HEADER,
  PLAY_PATHS,
  type JoinRequest,
  type LobbyOptions,
  type PlayAnswer,
  type SoloRequest,
  type VisitRequest,
  type VisitResponse,
} from '@river/shared';
import { API_BASE, requestJson, type ApiResult } from '../net/api.js';

/** Who is asking: the visitor token (null before the first game), this tab, and the game token this tab holds. */
export interface PlayAuth {
  token: string | null;
  tab: string;
  gameToken: string | null;
}

export interface PlayApi {
  visit(auth: PlayAuth, request: VisitRequest): Promise<ApiResult<VisitResponse>>;
  place(auth: PlayAuth): Promise<ApiResult<PlayAnswer>>;
  solo(auth: PlayAuth, request: SoloRequest): Promise<ApiResult<PlayAnswer>>;
  again(auth: PlayAuth): Promise<ApiResult<PlayAnswer>>;
  lobbies(auth: PlayAuth, options: LobbyOptions): Promise<ApiResult<PlayAnswer>>;
  join(auth: PlayAuth, request: JoinRequest): Promise<ApiResult<PlayAnswer>>;
  leave(auth: PlayAuth): Promise<ApiResult<PlayAnswer>>;
  leaveGame(auth: PlayAuth): Promise<ApiResult<PlayAnswer>>;
}

export function httpPlayApi(base = API_BASE, fetchFn: typeof fetch = (...args) => fetch(...args)): PlayApi {
  const call = <T>(method: 'GET' | 'POST', path: string, auth: PlayAuth, body?: unknown): Promise<ApiResult<T>> =>
    requestJson<T>(fetchFn, {
      method,
      url: `${base}${path}`,
      body,
      token: auth.token,
      tab: auth.tab,
      ...(auth.gameToken ? { headers: { [GAME_TOKEN_HEADER]: auth.gameToken } } : {}),
    });
  return {
    visit: (auth, request) => call('POST', PLAY_PATHS.visit, auth, request),
    place: (auth) => call('GET', PLAY_PATHS.place, auth),
    solo: (auth, request) => call('POST', PLAY_PATHS.solo, auth, request),
    again: (auth) => call('POST', PLAY_PATHS.again, auth, {}),
    lobbies: (auth, options) => call('POST', PLAY_PATHS.lobbies, auth, options),
    join: (auth, request) => call('POST', PLAY_PATHS.join, auth, request),
    leave: (auth) => call('POST', PLAY_PATHS.leave, auth, {}),
    leaveGame: (auth) => call('POST', PLAY_PATHS.leaveGame, auth, {}),
  };
}
