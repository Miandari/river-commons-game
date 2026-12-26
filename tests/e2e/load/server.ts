// The server under load: the production bundle, started as in production on its own port with a
// fresh data folder and a config folder made of config/ plus this folder's fixtures (config/ itself
// is never changed).
//
// Two bundles can be measured:
//   metrics  (default) the server source bundled here with the same esbuild options as
//            apps/server/scripts/build.mjs, into a temporary folder, and run with RIVER_METRICS=1,
//            so apps/server/src/metrics.ts reports ticks, loop lateness, GC, CPU, memory, bytes and
//            database writes. apps/server/dist is not touched.
//   dist     apps/server/dist as it is (no server-side measuring; CPU and RSS come from ps).
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { cpSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = join(HERE, '..', '..', '..');
export const ADMIN_TOKEN = 'load-test-admin-token-0123456789';

export type BundleKind = 'metrics' | 'dist';

/** A new folder for this run's files (LOAD_TMP, or the system's temporary folder). */
export function tempDir(prefix: string): string {
  const base = process.env.LOAD_TMP ?? tmpdir();
  mkdirSync(base, { recursive: true });
  return mkdtempSync(join(base, `river-load-${prefix}-`));
}

/** config/ plus fixtures/{studies,conditions,maps}, in `dir`. */
export function assembleConfig(dir: string): string {
  cpSync(join(REPO, 'config'), dir, { recursive: true });
  for (const folder of ['studies', 'conditions', 'maps']) {
    const from = join(HERE, 'fixtures', folder);
    if (!existsSync(from)) continue;
    for (const file of readdirSync(from)) cpSync(join(from, file), join(dir, folder, file));
  }
  return dir;
}

/** What the load test changed in the play file, and what it needs to know of the play site. */
export interface LoadPlayFile {
  /** The shipped limits it raised, for the report. */
  shipped: { games: number; allGames: number; loopDelayMs: number };
  /** One game of the rules asked for, countdown included, in seconds. */
  gameSeconds: number;
}

/**
 * Makes config/play/ of the load run's config folder fit `clients` play games at once: the shipped
 * play file with its limits raised (games, all games and the per-address ones, which every client
 * on this machine shares; the loop-delay and disk guards off, so the report can say how often the
 * loop-delay guard would have refused), and a `quick` rule of 15 seconds for checking the test
 * itself (fixtures/play). config/ itself is never changed.
 */
export async function writeLoadPlayFile(configDir: string, clients: number, rules: string): Promise<LoadPlayFile> {
  const { readPlay } = await import('@river/shared/node');
  const shipped = readPlay(configDir);
  if (!shipped.ok) throw new Error(`The play site's files have problems: ${shipped.problems.join('; ')}`);
  cpSync(join(HERE, 'fixtures', 'play', 'conditions'), join(configDir, 'play', 'conditions'), { recursive: true });
  const play = shipped.value.play;
  const many = (n: number) => Math.max(n, clients * 2);
  const file = {
    ...play,
    rules: [...play.rules, { id: 'quick', condition: 'load-play-quick', label: 'Quick', description: 'Eat oranges to score points. A short game for checking the load test.' }],
    limits: {
      ...play.limits,
      games: Math.max(play.limits.games, clients),
      allGames: Math.max(play.limits.allGames, clients),
      loopDelayMs: 1_000_000,
      minFreeMegabytes: 1,
      perAddress: { ...play.limits.perAddress, games: many(play.limits.perAddress.games), startsPerHour: many(play.limits.perAddress.startsPerHour), newVisitorsPerHour: many(play.limits.perAddress.newVisitorsPerHour) },
    },
  };
  // JSON is YAML, so the file needs no YAML writer.
  writeFileSync(join(configDir, 'play', 'play.yaml'), `# Written by tests/e2e/load/server.ts for one load run.\n${JSON.stringify(file, null, 2)}\n`);
  const checked = readPlay(configDir);
  if (!checked.ok) throw new Error(`The load test's play file has problems: ${checked.problems.join('; ')}`);
  const rule = checked.value.play.rules.find((r) => r.id === rules);
  if (!rule) throw new Error(`The play site has no rules "${rules}"; it has ${checked.value.play.rules.map((r) => r.id).join(', ')}`);
  const { countdownSeconds, durationSeconds } = checked.value.conditions.get(rule.condition)!.settings.rounds;
  return { shipped: { games: play.limits.games, allGames: play.limits.allGames, loopDelayMs: play.limits.loopDelayMs }, gameSeconds: countdownSeconds + durationSeconds };
}

/**
 * Bundles apps/server/src/index.ts as `npm run build -w @river/server` does, into `dir`, with a
 * node_modules link so its external packages load from the repository. Returns the entry file.
 */
export async function buildMetricsBundle(dir: string): Promise<string> {
  const { build } = await import('esbuild');
  const { engineVersionDefine } = await import('@river/engine/node');
  const serverRoot = join(REPO, 'apps', 'server');
  await build({
    absWorkingDir: serverRoot,
    entryPoints: { index: 'src/index.ts' },
    outdir: dir,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    sourcemap: true,
    define: engineVersionDefine(),
    plugins: [
      {
        name: 'external-packages',
        setup(b) {
          b.onResolve({ filter: /^[^./]/ }, (args) => (args.path.startsWith('@river/') ? undefined : { path: args.path, external: true }));
        },
      },
    ],
    logLevel: 'warning',
  });
  if (!existsSync(join(dir, 'node_modules'))) symlinkSync(join(REPO, 'node_modules'), join(dir, 'node_modules'), 'dir');
  return join(dir, 'index.js');
}

export interface ServerOptions {
  port: number;
  entry: string;
  dataDir: string;
  configDir: string;
  /** Where the server's own lines go. */
  logFile: string;
  /** Only for the metrics bundle. */
  metricsFile: string | null;
  env?: Record<string, string>;
}

export interface LoadServer {
  url: string;
  pid: number;
  child: ChildProcess;
  /** Lines that say something went wrong (error level, uncaught errors), with their text. */
  problems: string[];
  warnings: string[];
  /** Runs a full GC in the server and writes a `gc` line to the metrics (metrics bundle only). */
  fullGc(): void;
  stop(): Promise<number | null>;
}

export async function startServer(options: ServerOptions): Promise<LoadServer> {
  const log = createWriteStream(options.logFile);
  const problems: string[] = [];
  const warnings: string[] = [];
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(options.port),
    DATA_DIR: options.dataDir,
    CONFIG_DIR: options.configDir,
    CLIENT_DIR: join(REPO, 'apps', 'client', 'dist'),
    ADMIN_TOKEN,
    BACKUP_MINUTES: '0',
    DRAIN_SECONDS: '5',
    // Every load client comes from 127.0.0.1, as a lab's computers share one address.
    API_RATE_PER_MINUTE: '1000000',
    ...options.env,
  };
  delete env.RIVER_METRICS;
  delete env.RIVER_METRICS_FILE;
  if (options.metricsFile) {
    env.RIVER_METRICS = '1';
    env.RIVER_METRICS_FILE = options.metricsFile;
  }
  const child = spawn(process.execPath, ['--enable-source-maps', '--expose-gc', options.entry], { cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let lastLines: string[] = [];
  const keep = (data: Buffer) => {
    const text = data.toString('utf8');
    log.write(text);
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      lastLines = [...lastLines.slice(-40), line];
      const head = line.slice(0, 32);
      if (/ error /.test(head) || /uncaught|unhandled/i.test(line) || /^(\w*Error|TypeError|RangeError):/.test(line)) problems.push(line);
      else if (/ warn /.test(head)) warnings.push(line);
    }
  };
  child.stdout!.on('data', keep);
  child.stderr!.on('data', keep);
  const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)));

  const url = `http://127.0.0.1:${options.port}`;
  const deadline = Date.now() + 30_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`The server exited at start:\n${lastLines.join('\n')}`);
    try {
      if ((await fetch(`${url}/api/health`)).ok) break;
    } catch {
      // not listening yet
    }
    if (Date.now() > deadline) {
      child.kill('SIGKILL');
      throw new Error(`The server did not answer within 30 s:\n${lastLines.join('\n')}`);
    }
    await new Promise((r) => setTimeout(r, 150));
  }

  return {
    url,
    pid: child.pid!,
    child,
    problems,
    warnings,
    fullGc: () => {
      if (options.metricsFile && child.exitCode === null) child.kill('SIGUSR2');
    },
    async stop() {
      if (child.exitCode === null) {
        child.kill('SIGTERM');
        const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
        await exited;
        clearTimeout(timer);
      }
      await new Promise<void>((resolve) => log.end(() => resolve()));
      return child.exitCode;
    },
  };
}

/**
 * The CPU time used so far (user and system, seconds) and the RSS of a process, from ps: a
 * cross-check of the server's own numbers, and the only ones for the dist bundle.
 */
export function psSample(pid: number): { cpuSeconds: number; rssBytes: number } | null {
  try {
    const out = execFileSync('ps', ['-o', 'time=,rss=', '-p', String(pid)], { encoding: 'utf8' }).trim();
    const [time, rss] = out.split(/\s+/);
    if (!time || !rss) return null;
    // [[hh:]mm:]ss.cc
    const cpuSeconds = time.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
    if (Number.isNaN(cpuSeconds) || Number.isNaN(Number(rss))) return null;
    return { cpuSeconds, rssBytes: Number(rss) * 1024 };
  } catch {
    return null;
  }
}
