// The admin API (SPEC 9; paths and types in @river/shared ADMIN_PATHS and protocol/admin.ts).
// server.ts mounts it at /api/admin with JSON bodies parsed and the API rate limit. It checks the
// ADMIN_TOKEN itself and shuts out an address after too many wrong tokens (guard.ts).
import { Router, type Request, type Response } from 'express';
import {
  AdminExportQuerySchema,
  AdminGamesQuerySchema,
  AdminSessionsQuerySchema,
  apiError,
  ERROR_STATUS,
  type AdminGameList,
  type AdminSessionList,
  type AdminStudyResponse,
} from '@river/shared';
import type { z } from 'zod';
import type { ServerDeps } from '../../deps.js';
import type { PlayService } from '../../play/service.js';
import { fail } from '../../sessions/errors.js';
import { AdminData } from './data.js';
import { sendExport } from './download.js';
import { adminGuard, ADMIN_GUARD, type GuardOptions } from './guard.js';
import { AdminPlayData } from './play.js';

export interface AdminRouterOptions {
  guard?: GuardOptions;
  /** The play site's service, for its card (SITE=play only). */
  play?: () => PlayService | null;
}

export function adminRouter(deps: ServerDeps, options: AdminRouterOptions = {}): Router {
  const router = Router();
  const data = new AdminData(deps);
  const play = options.play ? new AdminPlayData(deps, options.play) : null;
  router.use(adminGuard(deps.env.adminToken, options.guard ?? ADMIN_GUARD));

  router.get('/overview', async (req, res) => {
    res.json({ ...(await data.overview(req.ip ?? '')), play: play ? await play.card() : null });
  });

  router.get('/play', async (_req, res) => {
    const card = play ? await play.card() : null;
    if (card) res.json(card);
    else notFound(res, 'This server is not the play site.');
  });

  router.get('/sessions', (req, res) => {
    const query = parseQuery(AdminSessionsQuerySchema, req);
    const list: AdminSessionList = { ...data.sessions(query), limit: query.limit, offset: query.offset };
    res.json(list);
  });

  router.get('/sessions/:id', (req, res) => {
    const detail = data.session(req.params.id);
    if (detail) res.json(detail);
    else notFound(res, `There is no session ${req.params.id}.`);
  });

  router.get('/games', (req, res) => {
    const query = parseQuery(AdminGamesQuerySchema, req);
    const list: AdminGameList = { ...data.games(query), limit: query.limit, offset: query.offset };
    res.json(list);
  });

  router.get('/games/:id', (req, res) => {
    const detail = data.game(req.params.id);
    if (detail) res.json(detail);
    else notFound(res, `There is no game ${req.params.id}.`);
  });

  const setPaused = (paused: boolean) => (req: Request<{ id: string }>, res: Response) => {
    const studyId = req.params.id;
    const changed = paused ? deps.sessions.pauseStudy(studyId) : deps.sessions.resumeStudy(studyId);
    if (!changed) throw unknownStudy(studyId);
    deps.log.info(`Study ${studyId} ${paused ? 'paused' : 'resumed'} from the admin pages`);
    const body: AdminStudyResponse = { study: data.study(studyId)! };
    res.json(body);
  };
  router.post('/studies/:id/pause', setPaused(true));
  router.post('/studies/:id/resume', setPaused(false));

  router.get('/studies/:id/export', async (req, res) => {
    const query = parseQuery(AdminExportQuerySchema, req);
    if (!deps.db.studies.get(req.params.id)) throw unknownStudy(req.params.id);
    await sendExport(deps, req.params.id, query.private, res);
  });

  return router;
}

function parseQuery<S extends z.ZodType>(schema: S, req: Request): z.output<S> {
  const parsed = schema.safeParse(req.query);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0]!;
  const field = issue.path.join('.');
  const message = issue.code === 'unrecognized_keys' ? `The filter ${issue.keys.join(', ')} is not known.` : `The filter ${field} is not right: ${issue.message}.`;
  throw fail('invalid', { message });
}

function unknownStudy(studyId: string) {
  return fail('unknown_study', { message: `There is no study ${studyId}.` });
}

function notFound(res: Response, message: string): void {
  res.status(ERROR_STATUS.not_found).json(apiError('not_found', { message }));
}
