// The server process: reads the environment, starts the server, and on SIGTERM or SIGINT shuts it
// down in order (running games drain, data is flushed). A second signal stops at once.
import { studyLink } from './config/links.js';
import { parseEnv, type Env } from './config/env.js';
import { consoleLogger, type Logger } from './log.js';
import { startServer, StartupError, type RunningServer } from './server.js';
import { codeVersion } from './version.js';

async function main(): Promise<void> {
  const log = consoleLogger();
  const parsed = parseEnv(process.env);
  if (!parsed.ok) {
    console.error(['The server cannot start because of these environment variables:', ...parsed.problems.map((p) => `  - ${p}`)].join('\n'));
    process.exit(1);
  }
  const { env } = parsed;

  let server: RunningServer;
  try {
    server = await startServer({ env, log });
  } catch (error) {
    if (!(error instanceof StartupError)) throw error;
    console.error(error.lines.join('\n'));
    process.exit(1);
  }
  announce(server, env, log);

  let stopping = false;
  const stop = (why: string, drainSeconds: number, exitCode: number) => {
    if (stopping) {
      log.warn(`${why} again: stopping now, without waiting for games`);
      process.exit(1);
    }
    stopping = true;
    log.info(`${why}: shutting down`);
    server.stop({ drainSeconds }).then(
      () => process.exit(exitCode),
      (error: unknown) => {
        log.error('The shutdown failed', error);
        process.exit(1);
      },
    );
  };
  process.on('SIGTERM', () => stop('SIGTERM', env.drainSeconds, 0));
  process.on('SIGINT', () => stop('SIGINT', env.drainSeconds, 0));
  // A bug should not lose the last second of data: flush and stop, without waiting for games.
  process.on('uncaughtException', (error) => {
    log.error('An unexpected error stopped the server', error);
    stop('Unexpected error', 0, 1);
  });
  process.on('unhandledRejection', (error) => {
    log.error('An unexpected error stopped the server', error);
    stop('Unexpected error', 0, 1);
  });
}

function announce(server: RunningServer, env: Env, log: Logger): void {
  const base = env.publicUrl ?? `http://localhost:${server.port}`;
  log.info(`River commons server ${codeVersion()} listening on port ${server.port}`);
  log.info(`Config: ${env.configDir}`);
  log.info(`Data: ${env.dbFile}`);
  if (env.site === 'play') log.info(`Play site: ${base}/`);
  else for (const id of server.deps.catalog.studyIds()) log.info(`Study link for ${id}: ${studyLink(base, server.deps.catalog.requireStudy(id).study)}`);
  log.info(`Admin pages: ${base}/admin`);
  if (env.adminTokenGenerated) log.info(`Admin token for this run: ${env.adminToken} (set ADMIN_TOKEN to choose one)`);
}

await main();
