// The Express app: the session API, the admin API, health, and the built client.
import { tokenFrom } from '@river/shared';
import express, { type Express, type RequestHandler } from 'express';
import { listBackups } from '../archive/backups.js';
import { diskFacts } from '../archive/disk.js';
import type { ServerDeps } from '../deps.js';
import { playRouter } from '../play/routes.js';
import type { PlayService } from '../play/service.js';
import { sameSecret } from '../rooms/errors.js';
import { codeVersion } from '../version.js';
import { adminRouter } from './admin/index.js';
import { apiNotFound, errorHandler, pageNotFound } from './errors.js';
import { apiRateLimit, rateLimit, type RateLimitOptions } from './rate-limit.js';
import { securityHeaders } from './security.js';
import { sessionRouter } from './session-routes.js';
import { clientFiles } from './static.js';

/** The largest JSON body the API reads (the longest answers to a page of questions fit easily). */
export const JSON_LIMIT = '256kb';

export interface AppOptions {
  /** Replaces the limit from API_RATE_PER_MINUTE (tests use a small one with their own clock). */
  rateLimit?: RateLimitOptions;
  /**
   * The play site's service (SITE=play): /api/play, play.html for / and /j/<code>, and the
   * admin's play card. Left out on the research server, which has no play code on its paths.
   */
  play?: () => PlayService | null;
  /** The play site's page head: the play file's name and description (PUBLIC_URL comes from the env). */
  playPage?: { name: string; description: string };
}

/** GET /api/health for anyone: up, and taking people or not. */
export interface PublicHealth {
  ok: true;
  /** False while the server is shutting down and turns new participants away. */
  accepting: boolean;
}

/**
 * GET /api/health with the admin token: also the code version (which a public repo's history
 * would match) and the data disk, which nobody else needs to watch.
 */
export interface Health extends PublicHealth {
  codeVersion: string;
  /** The data disk: free bytes (null where they cannot be read), the database, and the backups kept. */
  disk: { freeBytes: number | null; databaseBytes: number; backupsBytes: number; low: boolean };
}

export function createApp(deps: ServerDeps, options: AppOptions = {}): Express {
  const app = express();
  app.disable('x-powered-by');
  // Behind Caddy (or another proxy on this machine or network), the participant's address comes
  // from X-Forwarded-For. TRUST_PROXY says which proxies to believe (false: none).
  app.set('trust proxy', deps.env.trustProxy);

  app.use(securityHeaders(deps.env.publicUrl));
  app.use('/api', noStore, rateLimit(options.rateLimit ?? apiRateLimit(deps.env.apiRatePerMinute)));
  // Before the API's own JSON parser: the play routes read bodies of at most 4 kB.
  if (options.play) app.use('/api/play', playRouter(options.play));
  app.use('/api', express.json({ limit: JSON_LIMIT }));
  app.get('/api/health', async (req, res) => {
    const health: PublicHealth = { ok: true, accepting: deps.sessions.isAccepting };
    // A wrong token is not counted against the address as on the admin routes: it only gets the short answer.
    const given = tokenFrom(req.get('authorization'));
    if (given === null || !sameSecret(given, deps.env.adminToken)) {
      res.json(health);
      return;
    }
    const [disk, backups] = await Promise.all([diskFacts(deps.env.dataDir, deps.db.sqlite.name), listBackups(deps.env.dataDir)]);
    const backupsBytes = backups.reduce((sum, b) => sum + b.bytes, 0);
    res.json({ ...health, codeVersion: codeVersion(), disk: { ...disk, backupsBytes } } satisfies Health);
  });
  app.use('/api', sessionRouter(deps.sessions));
  // The admin router checks ADMIN_TOKEN itself and locks out an address after too many wrong tokens.
  app.use('/api/admin', adminRouter(deps, options.play ? { play: options.play } : {}));
  app.use('/api', apiNotFound);

  const playHead = options.play && options.playPage ? { ...options.playPage, publicUrl: deps.env.publicUrl } : undefined;
  app.use(clientFiles(deps.env.clientDir, options.play ? 'play' : 'research', playHead));
  app.use(pageNotFound);
  app.use(errorHandler(deps.log));
  return app;
}

const noStore: RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
};
