// Starts the production server from the bundle (apps/server/dist) for one test file: its own port,
// a fresh data folder, and a config folder assembled from the repository's config/ plus this
// folder's fixtures (config/ itself is never changed). Every line the server prints is kept, so a
// test can check that nothing went wrong on the server's side.
import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = join(HERE, '..', '..', '..');
export const ADMIN_TOKEN = 'net-chaos-admin-token-0123456789';

/**
 * Ports 2630 to 2639 are this folder's: a test file asks for port 2630 + `offset`. NET_PORT_BASE
 * (default 2630) moves all ten, for a run kept to another range.
 */
export function netPort(offset: number): number {
  return Number(process.env.NET_PORT_BASE ?? 2630) + offset;
}

/** Where the tests keep their temporary folders (NET_TMP, or the system's). */
export function tempDir(prefix: string): string {
  const base = process.env.NET_TMP ?? tmpdir();
  mkdirSync(base, { recursive: true });
  return mkdtempSync(join(base, `river-net-${prefix}-`));
}

/** The repository's config plus the fixtures of tests/e2e/net/fixtures, in a new folder. */
export function assembleConfig(): string {
  const dir = tempDir('config');
  cpSync(join(REPO, 'config'), dir, { recursive: true });
  for (const folder of ['studies', 'conditions', 'maps']) {
    const from = join(HERE, 'fixtures', folder);
    if (!existsSync(from)) continue;
    for (const file of readdirSync(from)) cpSync(join(from, file), join(dir, folder, file));
  }
  return dir;
}

export interface LogLine {
  at: number;
  stream: 'out' | 'err';
  text: string;
}

export interface RunningServer {
  port: number;
  url: string;
  dataDir: string;
  configDir: string;
  lines: LogLine[];
  /** Lines that say something went wrong: error level, uncaught errors, stack frames. */
  problems(): LogLine[];
  /** Warning lines, for the report. */
  warnings(): LogLine[];
  stop(): Promise<number | null>;
}

export interface ServerOptions {
  port: number;
  /** The built client to serve (default apps/client/dist). */
  clientDir?: string;
  env?: Record<string, string>;
}

export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const dataDir = tempDir('data');
  const configDir = assembleConfig();
  const lines: LogLine[] = [];
  const child: ChildProcess = spawn(process.execPath, ['--enable-source-maps', join(REPO, 'apps', 'server', 'dist', 'index.js')], {
    cwd: REPO,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(options.port),
      DATA_DIR: dataDir,
      CONFIG_DIR: configDir,
      CLIENT_DIR: options.clientDir ?? join(REPO, 'apps', 'client', 'dist'),
      ADMIN_TOKEN,
      BACKUP_MINUTES: '0',
      DRAIN_SECONDS: '5',
      ...options.env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const keep = (stream: 'out' | 'err') => (data: Buffer) => {
    for (const text of data.toString('utf8').split('\n')) if (text.trim()) lines.push({ at: Date.now(), stream, text });
  };
  child.stdout!.on('data', keep('out'));
  child.stderr!.on('data', keep('err'));
  const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)));

  const url = `http://127.0.0.1:${options.port}`;
  const deadline = Date.now() + 30_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`The server exited at start:\n${lines.map((l) => l.text).join('\n')}`);
    try {
      const reply = await fetch(`${url}/api/health`);
      if (reply.ok) break;
    } catch {
      // not listening yet
    }
    if (Date.now() > deadline) {
      child.kill('SIGKILL');
      throw new Error(`The server did not answer within 30 s:\n${lines.map((l) => l.text).join('\n')}`);
    }
    await new Promise((r) => setTimeout(r, 150));
  }

  return {
    port: options.port,
    url,
    dataDir,
    configDir,
    lines,
    problems: () =>
      lines.filter((l) => / error /.test(l.text.slice(0, 32)) || /uncaught|unhandled/i.test(l.text) || /^\s+at /.test(l.text) || /^(\w*Error|TypeError|RangeError):/.test(l.text)),
    warnings: () => lines.filter((l) => / warn /.test(l.text.slice(0, 32))),
    async stop() {
      if (child.exitCode !== null) return child.exitCode;
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
      const code = await exited;
      clearTimeout(timer);
      return code;
    },
  };
}

/** The server's database, read after it stopped (better-sqlite3 from the server's dependencies). */
export function openDb(dataDir: string): import('better-sqlite3').Database {
  const require = createRequire(join(REPO, 'apps', 'server', 'package.json'));
  const Database = require('better-sqlite3') as typeof import('better-sqlite3');
  return new Database(join(dataDir, 'river.sqlite'), { readonly: true, fileMustExist: true });
}

/** GET an admin API path. */
export async function admin<T>(url: string, path: string): Promise<T> {
  const reply = await fetch(`${url}${path}`, { headers: { authorization: `Bearer ${ADMIN_TOKEN}` } });
  if (!reply.ok) throw new Error(`${path}: ${reply.status} ${await reply.text()}`);
  return (await reply.json()) as T;
}
