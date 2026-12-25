// Starting the whole server for a test: a temporary data folder, the test config, a stand-in
// client build, a free port on 127.0.0.1 and a logger that keeps its lines.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { StudyInput } from '@river/shared';
import { parseEnv, type Env } from '../../src/config/env.js';
import { memoryLogger, type LogLine } from '../../src/log.js';
import { startServer, type RunningServer, type StartOptions } from '../../src/server.js';
import { makeConfigDir, tempDir } from './config.js';

export const TEST_ADMIN_TOKEN = 'test-admin-token-0123456789';

/** The file names in the stand-in client build. */
export const CLIENT_FILES = { index: 'index.html', asset: 'assets/index-AbC123.js', other: 'favicon.svg' } as const;
export const CLIENT_INDEX_HTML = '<!doctype html><title>River commons</title><div id="root"></div>';

/** A stand-in for the built client (apps/client/dist). */
export function makeClientDir(): string {
  const dir = tempDir('client');
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, CLIENT_FILES.index), CLIENT_INDEX_HTML);
  writeFileSync(join(dir, CLIENT_FILES.asset), 'console.log("river");');
  writeFileSync(join(dir, CLIENT_FILES.other), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  return dir;
}

export interface TestDirs {
  config: string;
  data: string;
  client: string;
}

/** An Env for tests: port 0 (a free one), the given folders, a fixed admin token. */
export function testEnv(dirs: TestDirs, extra: Record<string, string> = {}): Env {
  const parsed = parseEnv({
    NODE_ENV: 'test',
    PORT: '0',
    DATA_DIR: dirs.data,
    CONFIG_DIR: dirs.config,
    CLIENT_DIR: dirs.client,
    ADMIN_TOKEN: TEST_ADMIN_TOKEN,
    DRAIN_SECONDS: '0',
    ...extra,
  });
  if (!parsed.ok) throw new Error(parsed.problems.join('\n'));
  return parsed.env;
}

export interface TestServer {
  server: RunningServer;
  url: string;
  deps: RunningServer['deps'];
  dirs: TestDirs;
  log: LogLine[];
  /** Stops the server and removes its folders (keep them with `keep: true`, to start again on the same data). */
  stop(options?: { keep?: boolean }): Promise<void>;
}

export interface TestServerOptions extends Omit<StartOptions, 'env' | 'log'> {
  /** Extra or replaced studies, by id. */
  studies?: Record<string, Omit<StudyInput, 'id'>>;
  /** Reuse folders, for example to start again on the data of a server that was stopped. */
  dirs?: TestDirs;
  /** Extra environment variables. */
  env?: Record<string, string>;
}

/** Where test servers listen. */
export const TEST_HOST = '127.0.0.1';

/**
 * Starts the server on a free port of 127.0.0.1, the address the tests send their requests to.
 * On every address, macOS can hand out a free port that another program holds on 127.0.0.1
 * alone (a Node inspector, say), and the tests would then talk to that program. Colyseus keeps
 * its matchmaker in one module-wide object, so run one test server at a time in a test file
 * (files run in separate workers).
 */
export async function startTestServer(options: TestServerOptions = {}): Promise<TestServer> {
  const { studies, dirs: given, env: extra, ...start } = options;
  const dirs = given ?? { config: makeConfigDir(studies), data: tempDir('data'), client: makeClientDir() };
  const log = memoryLogger();
  const remove = () => {
    for (const dir of Object.values(dirs)) rmSync(dir, { recursive: true, force: true });
  };
  let server: RunningServer;
  try {
    server = await startServer({ host: TEST_HOST, ...start, env: testEnv(dirs, extra), log });
  } catch (error) {
    if (!given) remove();
    throw error;
  }
  return {
    server,
    url: server.url,
    deps: server.deps,
    dirs,
    log: log.lines,
    async stop({ keep = false } = {}) {
      await server.stop();
      if (!keep) remove();
    },
  };
}
