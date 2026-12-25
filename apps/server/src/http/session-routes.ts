// The session API (SPEC 9, API_PATHS in @river/shared): POST and GET /api/session and
// POST /api/session/step. The browser sends its token as a bearer token and its tab id in
// TAB_HEADER on every request.
import { Router, type Request } from 'express';
import { CreateSessionRequestSchema, StepRequestSchema, TAB_HEADER, tokenFrom } from '@river/shared';
import type { z } from 'zod';
import { fail } from '../sessions/errors.js';
import type { SessionService } from '../sessions/service.js';
import { UNREADABLE } from './errors.js';

export function sessionRouter(sessions: SessionService): Router {
  const router = Router();

  router.post('/session', (req, res) => {
    const request = parseBody(CreateSessionRequestSchema, req.body);
    const result = sessions.open(request, token(req));
    res.status(result.resumed ? 200 : 201).json(result);
  });

  router.get('/session', (req, res) => {
    res.json(sessions.view(token(req), tab(req)));
  });

  router.post('/session/step', (req, res) => {
    // An old tab hears that it was taken over before anything else about its request.
    sessions.authenticate(token(req), tab(req));
    res.json(sessions.submitStep(token(req), tab(req), parseBody(StepRequestSchema, req.body)));
  });

  return router;
}

function token(req: Request): string | null {
  return tokenFrom(req.get('authorization'));
}

function tab(req: Request): string | null {
  const value = req.get(TAB_HEADER)?.trim();
  return value && value.length <= 100 ? value : null;
}

function parseBody<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw fail('invalid', { message: UNREADABLE });
  return parsed.data;
}
