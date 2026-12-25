// The Express app: the session API, the admin API, health, and the built client.
import express, { type Express, type RequestHandler } from 'express';
import { listBackups } from '../archive/backups.js';
import { diskFacts } from '../archive/disk.js';
import type { ServerDeps } from '../deps.js';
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
}

export interface Health {
  ok: true;
  codeVersion: string;
  /** False while the server is shutting down and turns new participants away. */
  accepting: boolean;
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
  app.use('/api', noStore, rateLimit(options.rateLimit ?? apiRateLimit(deps.env.apiRatePerMinute)), express.json({ limit: JSON_LIMIT }));
  app.get('/api/health', async (_req, res) => {
    const [disk, backups] = await Promise.all([diskFacts(deps.env.dataDir, deps.db.sqlite.name), listBackups(deps.env.dataDir)]);
    const backupsBytes = backups.reduce((sum, b) => sum + b.bytes, 0);
    const health: Health = { ok: true, codeVersion: codeVersion(), accepting: deps.sessions.isAccepting, disk: { ...disk, backupsBytes } };
    res.json(health);
  });
  app.use('/api', sessionRouter(deps.sessions));
  // The admin router checks ADMIN_TOKEN itself and locks out an address after too many wrong tokens.
  app.use('/api/admin', adminRouter(deps));
  app.use('/api', apiNotFound);

  app.use(clientFiles(deps.env.clientDir));
  app.use(pageNotFound);
  app.use(errorHandler(deps.log));
  return app;
}

const noStore: RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
};
