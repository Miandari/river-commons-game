// Starts the production server bundle (apps/server/dist) for one test: its own port, its own data
// folder and a config folder made of config/ plus the fixture studies. A test can stop it with a
// signal and start it again on the same data folder, as a deploy would.
import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { ADMIN_TOKEN, CLIENT_DIR, CONFIG_SOURCE, FIXTURE_CONFIG, REPO, SERVER_ENTRY, tempRoot } from './paths.js';

export interface ServerOptions {
  port: number;
  /** Start on this data folder (a restart); a new empty one when left out. */
  dataDir?: string;
  /** A config folder; a new copy of config/ plus the fixtures when left out. */
  configDir?: string;
  /** More environment variables, e.g. DRAIN_SECONDS. */
  env?: Record<string, string>;
  /** Shown in front of each log line. */
  name?: string;
}

/** A copy of config/ with the fixture studies, conditions and content added. */
export function assembleConfig(): string {
  const dir = mkdtempSync(join(tempRoot(), 'river-e2e-config-'));
  cpSync(CONFIG_SOURCE, dir, { recursive: true });
  cpSync(FIXTURE_CONFIG, dir, { recursive: true });
  return dir;
}

export function newDataDir(): string {
  return mkdtempSync(join(tempRoot(), 'river-e2e-data-'));
}

export class E2EServer {
  readonly url: string;
  /** Every line the server wrote, in order. */
  readonly logs: string[] = [];
  private readonly exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  private exitInfo: { code: number | null; signal: NodeJS.Signals | null } | null = null;

  private constructor(
    private readonly child: ChildProcess,
    readonly port: number,
    readonly dataDir: string,
    readonly configDir: string,
    readonly name: string,
  ) {
    this.url = `http://localhost:${port}`;
    const collect = (stream: NodeJS.ReadableStream | null) => {
      let rest = '';
      stream?.setEncoding('utf8');
      stream?.on('data', (chunk: string) => {
        const lines = (rest + chunk).split('\n');
        rest = lines.pop() ?? '';
        for (const line of lines) this.logs.push(`[${name}] ${line}`);
      });
    };
    collect(child.stdout);
    collect(child.stderr);
    this.exited = new Promise((resolve) => {
      child.once('exit', (code, signal) => {
        this.exitInfo = { code, signal };
        resolve({ code, signal });
      });
    });
  }

  static async start(options: ServerOptions): Promise<E2EServer> {
    if (!existsSync(SERVER_ENTRY) || !existsSync(join(CLIENT_DIR, 'index.html'))) {
      throw new Error('The production build is missing. Run `npm run build` before the end-to-end tests.');
    }
    if (await portInUse(options.port)) throw new Error(`Port ${options.port} is already in use; stop whatever runs there first.`);
    const dataDir = options.dataDir ?? newDataDir();
    const configDir = options.configDir ?? assembleConfig();
    // Only what the server needs: nothing from the outer environment (no bucket, no other port).
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '',
      NODE_ENV: 'production',
      PORT: String(options.port),
      DATA_DIR: dataDir,
      CONFIG_DIR: configDir,
      CLIENT_DIR,
      ADMIN_TOKEN,
      BACKUP_MINUTES: '0',
      DRAIN_SECONDS: '5',
      ...options.env,
    };
    const child = spawn(process.execPath, ['--enable-source-maps', SERVER_ENTRY], { cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const server = new E2EServer(child, options.port, dataDir, configDir, options.name ?? `server:${options.port}`);
    await server.waitUntilHealthy();
    return server;
  }

  get running(): boolean {
    return this.exitInfo === null;
  }

  private async waitUntilHealthy(timeoutMs = 30_000): Promise<void> {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      if (!this.running) throw new Error(`The server stopped while starting:\n${this.logs.join('\n')}`);
      try {
        const response = await fetch(`${this.url}/api/health`);
        if (response.ok) return;
      } catch {
        // Not listening yet.
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    this.child.kill('SIGKILL');
    throw new Error(`The server did not answer /api/health within ${timeoutMs / 1000} s:\n${this.logs.join('\n')}`);
  }

  /** Waits for a log line that matches, and returns it. */
  async waitForLog(pattern: RegExp, timeoutMs = 30_000): Promise<string> {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const line = this.logs.find((l) => pattern.test(l));
      if (line) return line;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`No server log line matched ${pattern} within ${timeoutMs / 1000} s`);
  }

  /**
   * Sends the signal (SIGTERM: the drain) and waits for the process to exit. Returns its exit code.
   * A process still running after `timeoutMs` is killed and the call throws.
   */
  async stop(signal: NodeJS.Signals = 'SIGTERM', timeoutMs = 90_000): Promise<number | null> {
    if (!this.running) return this.exitInfo!.code;
    this.child.kill(signal);
    const timeout = new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), timeoutMs).unref());
    const result = await Promise.race([this.exited, timeout]);
    if (result === 'timeout') {
      this.child.kill('SIGKILL');
      await this.exited;
      throw new Error(`The server did not stop within ${timeoutMs / 1000} s of ${signal}`);
    }
    return result.code;
  }

  /** The exit of a process that was asked to stop (for a test that signals and then waits). */
  async waitForExit(): Promise<number | null> {
    return (await this.exited).code;
  }

  /** Sends a signal without waiting. */
  signal(signal: NodeJS.Signals): void {
    this.child.kill(signal);
  }

  /** Removes the folders this server used (after the test, unless it should keep them). */
  removeFolders(): void {
    for (const dir of [this.dataDir, this.configDir]) rmSync(dir, { recursive: true, force: true });
  }
}

function portInUse(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ port, host: '127.0.0.1' });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}
