// The play site's HTTP API (docs/PLAY.md section 5, PLAY_PATHS in @river/shared), mounted at
// /api/play under the API's rate limit and no-store, with JSON bodies of at most 4 kB.
import express, { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import {
  EmptyRequestSchema,
  GAME_TOKEN_HEADER,
  JoinRequestSchema,
  LobbyOptionsSchema,
  PLAY_PATHS,
  SoloRequestSchema,
  TAB_HEADER,
  tokenFrom,
  VisitRequestSchema,
} from '@river/shared';
import type { z } from 'zod';
import { UNREADABLE } from '../http/errors.js';
import { fail, SessionError } from '../sessions/errors.js';
import { BUSY_RETRY_SECONDS, type PlayRequest, type PlayService } from './service.js';

/** The largest JSON body /api/play reads. */
export const PLAY_JSON_LIMIT = '4kb';

const path = (full: string) => full.slice('/api/play'.length);

/** The routes; `service` gives the PlayService, which is made once the rooms are defined. */
export function playRouter(service: () => PlayService | null): Router {
  const router = Router();
  router.use(express.json({ limit: PLAY_JSON_LIMIT }));
  const route = (handler: (req: Request, res: Response) => unknown): RequestHandler => {
    return (req, res, next) => {
      Promise.resolve()
        .then(() => handler(req, res))
        .catch((error: unknown) => busyHeader(error, res, next));
    };
  };
  const play = (): PlayService => {
    const current = service();
    if (!current) throw fail('play_closed', { why: 'restarting' });
    return current;
  };

  router.post(
    path(PLAY_PATHS.visit),
    route((req, res) => {
      const body = parse(VisitRequestSchema, req.body);
      res.json(play().visit({ ...from(req), tab: body.tab }, body));
    }),
  );
  router.get(path(PLAY_PATHS.place), route((req, res) => res.json(play().place(from(req)))));
  router.post(path(PLAY_PATHS.solo), route(async (req, res) => res.json(await play().solo(from(req), parse(SoloRequestSchema, req.body)))));
  router.post(
    path(PLAY_PATHS.again),
    route(async (req, res) => {
      parse(EmptyRequestSchema, req.body ?? {});
      res.json(await play().again(from(req)));
    }),
  );
  router.post(path(PLAY_PATHS.lobbies), route((req, res) => res.json(play().createLobby(from(req), parse(LobbyOptionsSchema, req.body)))));
  router.post(path(PLAY_PATHS.join), route((req, res) => res.json(play().join(from(req), parse(JoinRequestSchema, req.body)))));
  router.post(
    path(PLAY_PATHS.leave),
    route((req, res) => {
      parse(EmptyRequestSchema, req.body ?? {});
      res.json(play().leave(from(req)));
    }),
  );
  router.post(
    path(PLAY_PATHS.leaveGame),
    route((req, res) => {
      parse(EmptyRequestSchema, req.body ?? {});
      res.json(play().leaveGame(from(req)));
    }),
  );
  return router;
}

/** Who sent a request: the visitor token, the tab, the address (memory only) and the game token. */
function from(req: Request): PlayRequest {
  const tab = req.get(TAB_HEADER)?.trim();
  const game = req.get(GAME_TOKEN_HEADER)?.trim();
  return {
    token: tokenFrom(req.get('authorization')),
    tab: tab && tab.length <= 100 ? tab : null,
    address: req.ip ?? '',
    gameToken: game && game.length <= 200 ? game : null,
  };
}

function parse<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw fail('invalid', { message: UNREADABLE });
  return parsed.data;
}

/** A refused game asks the browser to wait before trying again. */
function busyHeader(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof SessionError && error.code === 'play_busy') res.setHeader('Retry-After', String(BUSY_RETRY_SECONDS));
  next(error);
}
