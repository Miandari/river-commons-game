// The services every part of the server is given. Made once at start by server.ts.
import type { Archive } from './archive/index.js';
import type { Catalog } from './config/catalog.js';
import type { Env } from './config/env.js';
import type { Db } from './db/index.js';
import type { GameWriters } from './db/writer.js';
import type { LiveRegistry } from './live.js';
import type { Logger } from './log.js';
import type { SessionService } from './sessions/service.js';

export interface ServerDeps {
  env: Env;
  log: Logger;
  /** The server clock (ms since 1970). Tests may replace it. */
  now: () => number;
  db: Db;
  catalog: Catalog;
  sessions: SessionService;
  /** One buffered writer per running game for its events and positions. */
  writers: GameWriters;
  /** The queues and games happening now, for the admin pages. */
  live: LiveRegistry;
  /** Archive bundles, uploads and backups. */
  archive: Archive;
}

/** Everything but the archive, which is made from these. */
export type CoreDeps = Omit<ServerDeps, 'archive'>;
