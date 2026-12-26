// Puts the server together: config, database, services, recovery, then one HTTP server shared by
// Express and Colyseus. `stop()` shuts it all down in order.
import { existsSync } from 'node:fs';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { format } from 'node:util';
import { Server } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import { readPlay, type LoadedPlay } from '@river/shared/node';
import { createArchive } from './archive/index.js';
import { Catalog, type CatalogLoad } from './config/catalog.js';
import type { Env } from './config/env.js';
import { describeReport, drainWarnings } from './config/report.js';
import { syncCatalog } from './config/sync.js';
import { Checkpoints } from './db/checkpoints.js';
import { Db } from './db/index.js';
import { MIGRATIONS, PLAY_SITE_MIGRATIONS } from './db/migrations/index.js';
import { GameWriters, type WriterOptions } from './db/writer.js';
import type { CoreDeps, ServerDeps } from './deps.js';
import { createApp } from './http/app.js';
import { installRequestGate } from './http/gate.js';
import { apiRateLimit, type RateLimitOptions } from './http/rate-limit.js';
import { LiveRegistry } from './live.js';
import { consoleLogger, type Logger } from './log.js';
import type { PlayService } from './play/service.js';
import { registerPlaySite, releaseWaitingPlay, type PlaySite, type PlaySiteOptions } from './play/site.js';
import { recoverInterrupted } from './recovery.js';
import { registerRooms, type Rooms } from './rooms/index.js';
import { SessionService } from './sessions/service.js';

export interface StartOptions {
  env: Env;
  /**
   * The IPv4 address or name to listen on; every address when not given (production). Tests give
   * 127.0.0.1: on macOS a server on every address can be handed a free port that another program
   * holds on 127.0.0.1 alone, and requests to 127.0.0.1 then reach that program.
   */
  host?: string;
  log?: Logger;
  now?: () => number;
  /** For condition assignment. */
  random?: () => number;
  writer?: Omit<WriterOptions, 'log'>;
  rateLimit?: RateLimitOptions;
  /** The play site's readings, timing and draws (tests); used only with SITE=play. */
  play?: PlaySiteOptions;
}

export interface RunningServer {
  deps: ServerDeps;
  gameServer: Server;
  httpServer: HttpServer;
  port: number;
  /** http://<host>:<port>, with 127.0.0.1 when listening on every address. */
  url: string;
  /** The play site's service (SITE=play), else null. */
  play: PlayService | null;
  /**
   * Shuts down in order: new participants are turned away, the rooms drain (running games may
   * finish for up to `drainSeconds`, default DRAIN_SECONDS), Colyseus and HTTP close, every
   * writer flushes, the archive stops, the checkpoint thread stops, the database closes. Calling
   * it again waits for the same.
   */
  stop(options?: { drainSeconds?: number }): Promise<void>;
}

/** The server could not start; `lines` say why, in plain words. */
export class StartupError extends Error {
  constructor(readonly lines: string[]) {
    super(lines.join('\n'));
    this.name = 'StartupError';
  }
}

/** How long open HTTP connections may stay at shutdown before they are cut. */
const HTTP_CLOSE_GRACE_MS = 2000;

export async function startServer(options: StartOptions): Promise<RunningServer> {
  const { env } = options;
  const log = options.log ?? consoleLogger();
  const now = options.now ?? Date.now;

  const site = env.site === 'play' ? loadPlaySite(env.configDir) : null;
  const loaded: CatalogLoad = site ? site.load : Catalog.load(env.configDir);
  if (!loaded.ok) throw new StartupError(['The server cannot start because the config files have problems.', '', ...describeReport(loaded.report, env.configDir)]);
  for (const warning of loaded.report.warnings) log.warn(warning);
  const { catalog } = loaded;
  const listed = new Set(catalog.studyIds().flatMap((id) => catalog.requireStudy(id).study.conditions.list));
  const conditions = [...listed].map((id) => ({ id, rounds: catalog.condition(id)!.settings.rounds }));
  for (const warning of drainWarnings(conditions, env.drainSeconds, site ? 'play/conditions' : 'conditions')) log.warn(warning);
  for (const page of site ? ['index.html', 'play.html'] : ['index.html']) {
    if (!existsSync(join(env.clientDir, page))) log.warn(`The client is not built: there is no ${page} in ${env.clientDir}. Run npm run build, or use the Vite dev server.`);
  }

  let db: Db;
  try {
    db = Db.open(env.dbFile, site ? PLAY_SITE_MIGRATIONS : MIGRATIONS);
  } catch (error) {
    throw new StartupError([`The database ${env.dbFile} could not be opened.`, error instanceof Error ? error.message : String(error)]);
  }

  let gameServer: Server | undefined;
  let checkpoints: Checkpoints | null = null;
  try {
    // Before anything writes: the server's connection never checkpoints inside a game's commit.
    checkpoints = Checkpoints.start(db.sqlite, log);
    for (const warning of syncCatalog(db, catalog, now()).warnings) log.warn(warning);
    const sessions = new SessionService({ db, catalog, log, now, ...(options.random ? { random: options.random } : {}) });
    const writers = new GameWriters(db.rows, { ...options.writer, log });
    const core: CoreDeps = { env, log, now, db, catalog, sessions, writers, live: new LiveRegistry() };
    const deps: ServerDeps = { ...core, archive: createArchive(core) };

    const recovered = recoverInterrupted(db, sessions, now(), log);
    for (const gameId of recovered.games) {
      deps.archive.gameEnded(gameId).catch((error: unknown) => log.error(`Archiving the interrupted game ${gameId} failed`, error));
    }
    if (site) releaseWaitingPlay(db, sessions, log);

    // The play service exists once the rooms are defined; the routes ask for it per request.
    let playSite: PlaySite | null = null;
    const app = createApp(deps, { ...(options.rateLimit ? { rateLimit: options.rateLimit } : {}), ...(site ? { play: () => playSite?.play ?? null, playPage: { name: site.play.play.name, description: site.play.play.description } } : {}) });
    const httpServer = createServer(app);
    const httpClosed = new Promise<void>((resolve) => httpServer.once('close', () => resolve()));
    gameServer = new Server({
      transport: new WebSocketTransport({ server: httpServer }),
      greet: false,
      // Signals are handled in index.ts, so that games drain and writers flush first.
      gracefullyShutdown: false,
      logger: colyseusLogger(log),
    });
    if (site) playSite = registerPlaySite(gameServer, deps, site.play, options.play);
    const rooms = playSite ? playSite.rooms : await registerRooms(gameServer, deps);
    await listen(gameServer, httpServer, env.port, options.host);
    // After listen, which binds Colyseus's routes: the gate goes in front of them and Express.
    installRequestGate(httpServer, { trust: app.get('trust proxy fn'), matchmakeLimit: options.rateLimit ?? apiRateLimit(env.apiRatePerMinute) });
    deps.archive.start();
    playSite?.pruner.start();

    const colyseus = gameServer;
    const running = checkpoints;
    const play = playSite?.play ?? null;
    let stopping: Promise<void> | null = null;
    const stop = ({ drainSeconds = env.drainSeconds } = {}) =>
      (stopping ??= shutdown(deps, colyseus, rooms, running, drainSeconds, () => closeHttp(httpServer, httpClosed, log), play));
    const port = (httpServer.address() as AddressInfo).port;
    return { deps, gameServer: colyseus, httpServer, port, url: `http://${options.host ?? '127.0.0.1'}:${port}`, play, stop };
  } catch (error) {
    await gameServer?.gracefullyShutdown(false).catch(() => {});
    await checkpoints?.stop().catch(() => {});
    db.close();
    if (error instanceof StartupError) throw error;
    const code = (error as { code?: string }).code;
    if (code === 'EADDRINUSE') throw new StartupError([`Port ${env.port} is already in use. Stop the other server or set PORT to another port.`]);
    throw error;
  }
}

async function shutdown(
  deps: ServerDeps,
  gameServer: Server,
  rooms: Rooms,
  checkpoints: Checkpoints | null,
  drainSeconds: number,
  closeHttpServer: () => Promise<void>,
  play: PlayService | null,
): Promise<void> {
  const { log } = deps;
  deps.sessions.stopAccepting();
  play?.stopAccepting();
  log.info(`Shutting down: new participants are turned away; running games may finish for up to ${drainSeconds} seconds`);
  await attempt(log, 'Draining the rooms', () => rooms.drain(drainSeconds));
  await attempt(log, 'Closing Colyseus', () => gameServer.gracefullyShutdown(false));
  await closeHttpServer();
  deps.writers.closeAll();
  await attempt(log, 'Stopping the archive', () => deps.archive.stop());
  // Last, so that the server's connection is the last to close: it then checkpoints what is left.
  await attempt(log, 'Stopping the database thread', async () => checkpoints?.stop());
  deps.db.close();
  log.info('Stopped');
}

/** The message when SITE is play and the play file is not there. */
export const NO_PLAY_FILE = 'SITE is play, but there is no config/play/play.yaml.';

/** The play site's files (config/play/, the maps), and the catalog made of them. Research files are not read. */
function loadPlaySite(configDir: string): { load: CatalogLoad; play: LoadedPlay } | never {
  const read = readPlay(configDir);
  const report = { site: 'play' as const, studies: [], conditions: [], maps: [], play: null, warnings: [], problems: read.ok ? [] : read.problems };
  if (!read.ok) {
    if (read.missing) throw new StartupError([NO_PLAY_FILE, `Looked for it in ${configDir}.`]);
    throw new StartupError(['The play site cannot start because its config files have problems.', '', ...describeReport(report, configDir)]);
  }
  const play = read.value;
  const catalog = Catalog.forPlay(configDir, play);
  const reported = { ...report, warnings: [...play.warnings], play: { rules: play.play.rules.length, groups: play.play.solo.presets.length, conditions: [...play.conditions.keys()] } };
  return { load: { ok: true, catalog, report: reported }, play };
}

/** Runs one shutdown stage; a failure is logged and the shutdown goes on. */
async function attempt(log: Logger, what: string, run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (error) {
    log.error(`${what} failed`, error);
  }
}

/** Listens on the port (on `host`, else on every address), failing instead of hanging when the port is taken. */
async function listen(gameServer: Server, httpServer: HttpServer, port: number, host: string | undefined): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    gameServer.listen(port, host).then(() => {
      httpServer.off('error', reject);
      resolve();
    }, reject);
  });
}

/**
 * Waits for the HTTP server to close. Connections still open after a short grace are cut, and
 * after a second grace the wait ends anyway (an upgraded socket that never closes cannot hold
 * the shutdown up).
 */
async function closeHttp(httpServer: HttpServer, closed: Promise<void>, log: Logger): Promise<void> {
  if (httpServer.listening) httpServer.close();
  httpServer.closeIdleConnections();
  const cut = setTimeout(() => httpServer.closeAllConnections(), HTTP_CLOSE_GRACE_MS);
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<'late'>((resolve) => (timer = setTimeout(() => resolve('late'), 2 * HTTP_CLOSE_GRACE_MS)));
  if ((await Promise.race([closed, late])) === 'late') log.warn('Some connections were still open when the server stopped');
  clearTimeout(cut);
  clearTimeout(timer);
}

/** Colyseus logs through the server's logger (its debug output stays off). */
function colyseusLogger(log: Logger) {
  const quiet = () => {};
  return {
    debug: quiet,
    trace: quiet,
    info: (...args: unknown[]) => log.info(`colyseus: ${format(...args)}`),
    warn: (...args: unknown[]) => log.warn(`colyseus: ${format(...args)}`),
    error: (...args: unknown[]) => log.error(`colyseus: ${format(...args)}`),
  };
}
