// The load test (SPEC 13 "Load"): `npm run load` from the repository root.
//
// Starts the production server bundle on its own port with a fresh data folder, then ramps real
// @colyseus/sdk clients (driver.ts, several processes) to `--rooms` concurrent four-player games of
// the brief's default rules, each a full five-minute game. Every client goes through the session
// API and the queue like a participant, plays at a person's pace, answers the questions after and
// reads its completion code. The server measures itself (apps/server/src/metrics.ts, RIVER_METRICS=1);
// the clients count what they receive. At the end the database is read, and the numbers are
// checked against the targets: tick time p99 under 5 ms, no missed ticks (none missing at the
// clients, and none over a tick late while the server was busy; see analyze.ts), memory flat.
//
//   npm run load -- [--study load-prolific] [--rooms 50] [--ramp 60] [--per-driver 50] [--port 2670]
//                   [--bundle metrics|dist] [--out <dir>] [--gc-wait 20] [--backup-minutes 0] [--entry <bundle>]
//                   [--play 0] [--play-port 2698] [--play-rules points] [--play-preset people_like]
//   LOAD_ROOMS=100 LOAD_RAMP=90 npm run load        (the same options from the environment)
//   npm run load -- --study load-quick --rooms 2 --ramp 4      (a 20-second check of the test itself)
//
// --play <n> also starts a play site (SITE=play, docs/PLAY.md) from the same bundle on --play-port,
// with the shipped config/play/ and its limits raised to fit n games, and runs n visitors through a
// whole game with three computer players each (--play-preset, under --play-rules: points, health,
// or quick, 15 seconds, for checking the test) over the same ramp, while the research rooms run
// (play-client.ts, play-driver.ts). The research targets must still hold; the report adds the play
// site's own numbers, its event-loop delay against limits.loopDelayMs, and whether every visitor
// got a whole game and its result. For example: npm run load -- --play 100.
//   npm run load -- --study load-quick --rooms 2 --ramp 4 --play 4 --play-rules quick   (a check of that)
//
// Writes into --out (default: a new folder under LOAD_TMP or the system's temporary folder):
// report.json, inputs.json (all it is made from; reanalyze.ts makes the report again),
// metrics.jsonl (the server's seconds), clients.jsonl (the drivers' seconds), results.json (every
// client), server.log, and the run's config and data folders; with --play also play-metrics.jsonl,
// play-results.json, play-server.log and play-data/. Exits 1 when a target is missed or
// a client did not finish. It says how busy the machine was before it started: the numbers are
// only worth something on a quiet machine. Unit tests of its parts: vitest.config.ts here.
import { fork, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { cpus, loadavg } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadStudy } from '@river/shared/node';
import { analyze, type BackupSample, type DbStats, type GcLine, type Inputs, type PsSample, type ServerSecond } from './analyze.js';
import { summaryText } from './summary.js';
import type { DriverDone, DriverSecond, DriverStart } from './driver.js';
import type { PlayDriverDone, PlayDriverSecond, PlayDriverStart } from './play-driver.js';
import { ROLES } from './policy.js';
import { assembleConfig, buildMetricsBundle, HERE, psSample, REPO, startServer, tempDir, writeLoadPlayFile, type BundleKind, type LoadServer } from './server.js';

// Each option may also come from the environment (LOAD_ROOMS, LOAD_RAMP, ...). The root script
// `npm run load` ends in `--`, so the flags after one `--` reach this script.
const env = (name: string, fallback?: string) => process.env[`LOAD_${name.toUpperCase().replace('-', '_')}`] ?? fallback;
const { values } = parseArgs({
  options: {
    study: { type: 'string', default: env('study', 'load-prolific') },
    rooms: { type: 'string', default: env('rooms', '50') },
    ramp: { type: 'string', default: env('ramp', '60') },
    'per-driver': { type: 'string', default: env('per-driver', '50') },
    port: { type: 'string', default: env('port', '2670') },
    bundle: { type: 'string', default: env('bundle', 'metrics') },
    out: { type: 'string', default: env('out') },
    'gc-wait': { type: 'string', default: env('gc-wait', '20') },
    'backup-minutes': { type: 'string', default: env('backup-minutes', '0') },
    entry: { type: 'string', default: env('entry') },
    play: { type: 'string', default: env('play', '0') },
    'play-port': { type: 'string', default: env('play-port', '2698') },
    'play-rules': { type: 'string', default: env('play-rules', 'points') },
    'play-preset': { type: 'string', default: env('play-preset', 'people_like') },
  },
});

const rooms = Number(values.rooms);
const rampSeconds = Number(values.ramp);
const perDriver = Number(values['per-driver']);
const port = Number(values.port);
const bundle = values.bundle as BundleKind;
const playClients = Number(values.play);
const playPort = Number(values['play-port']);
if (![rooms, rampSeconds, perDriver, port, playPort].every((n) => Number.isInteger(n) && n > 0) || !Number.isInteger(playClients) || playClients < 0 || !['metrics', 'dist'].includes(bundle)) {
  console.error('Usage: npm run load -- [--rooms N] [--ramp seconds] [--per-driver N] [--port N] [--bundle metrics|dist] [--out dir] [--play N] [--play-port N] [--play-rules id] [--play-preset id]');
  process.exit(2);
}
const clients = rooms * 4;
const driverCount = Math.ceil(clients / perDriver);
const out = values.out ?? tempDir('run');
mkdirSync(out, { recursive: true });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const say = (text: string) => console.log(`[load ${new Date().toISOString().slice(11, 19)}] ${text}`);

const loadBefore = loadavg().map((v) => Math.round(v * 100) / 100);
const busyBefore = await busyCores(2000);
say(`${rooms} rooms, ${clients} clients over ${rampSeconds} s, ${driverCount} driver processes, ${bundle} bundle, port ${port}${playClients ? `; a play site on port ${playPort} with ${playClients} visitors` : ''}`);
say(`before: load average ${loadBefore.join(' ')}, ${busyBefore} of ${cpus().length} cores busy; output in ${out}`);
if (busyBefore > cpus().length / 4) say('warning: the machine is busy; the numbers may say more about it than about the server');

const STUDY = values.study!;
const configDir = assembleConfig(join(out, 'config'));
const GAME_SECONDS = gameSeconds(STUDY, configDir);
const dataDir = join(out, 'data');
mkdirSync(dataDir, { recursive: true });
// --entry runs a bundle made elsewhere (an experiment) with the metrics on; it must contain metrics.ts.
const entry = values.entry ?? (bundle === 'metrics' ? await buildMetricsBundle(join(out, 'server')) : join(REPO, 'apps', 'server', 'dist', 'index.js'));
const metricsFile = bundle === 'metrics' || values.entry ? join(out, 'metrics.jsonl') : null;
const backupMinutes = Number(values['backup-minutes']);
// Backups go to DATA_DIR/backups only: GCS_BUCKET is never set here.
const server = await startServer({ port, entry, dataDir, configDir, logFile: join(out, 'server.log'), metricsFile, env: { BACKUP_MINUTES: String(backupMinutes), GCS_BUCKET: '' } });
say(`server ${server.pid} up at ${server.url}`);

// The play site beside it, from the same bundle, with its own data folder and metrics.
const playFile = playClients ? await writeLoadPlayFile(configDir, playClients, values['play-rules']!) : null;
const playDataDir = join(out, 'play-data');
const playMetricsFile = playClients && metricsFile ? join(out, 'play-metrics.jsonl') : null;
let playServer: LoadServer | null = null;
if (playClients) {
  mkdirSync(playDataDir, { recursive: true });
  playServer = await startServer({
    port: playPort,
    entry,
    dataDir: playDataDir,
    configDir,
    logFile: join(out, 'play-server.log'),
    metricsFile: playMetricsFile,
    env: { SITE: 'play', PUBLIC_URL: `http://127.0.0.1:${playPort}`, BACKUP_MINUTES: '0', GCS_BUCKET: '', DRAIN_SECONDS: '5' },
  });
  say(`play site ${playServer.pid} up at ${playServer.url} (${values['play-rules']} rules, games of ${playFile!.gameSeconds} s)`);
}

const ps: PsSample[] = [];
const backups: BackupSample[] = [];
const psTimer = setInterval(() => {
  const sample = psSample(server.pid);
  if (sample) ps.push({ at: Date.now(), ...sample });
  if (backupMinutes > 0) {
    const dir = join(dataDir, 'backups');
    backups.push({ at: Date.now(), taking: existsSync(dir) && readdirSync(dir).some((f) => f.startsWith('.taking-')) });
  }
}, 1000);

await sleep(3000);
server.fullGc();
await sleep(1000);

// ---------------------------------------------------------------- the clients

const startedAt = Date.now();
const t0 = startedAt + 2000;
const driverSeconds: DriverSecond[] = [];
const done: DriverDone[] = [];
const children: ChildProcess[] = [];
const finished = Promise.all(
  Array.from({ length: driverCount }, (_, driver) => {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.RIVER_METRICS;
    delete env.RIVER_METRICS_FILE;
    const child = fork(join(HERE, 'driver.ts'), [], { execArgv: ['--import', 'tsx'], env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    children.push(child);
    const start: DriverStart = {
      kind: 'start',
      driver,
      base: server.url,
      studyId: STUDY,
      configDir,
      clients: Array.from({ length: clients }, (_, index) => index)
        .filter((index) => index % driverCount === driver)
        .map((index) => ({ index, startAt: t0 + (index * rampSeconds * 1000) / clients, role: ROLES[index % ROLES.length]! })),
    };
    child.send(start);
    return new Promise<void>((resolve) => {
      child.on('message', (message: DriverSecond | DriverDone) => {
        if (message.kind === 'second') driverSeconds.push(message);
        else done.push(message);
      });
      child.once('exit', (code) => {
        if (code !== 0) say(`driver ${driver} exited with ${code}`);
        resolve();
      });
    });
  }),
);

// The play visitors, over the same ramp, in a driver process of their own.
const playSeconds: PlayDriverSecond[] = [];
let playDone: PlayDriverDone | null = null;
const playFinished: Promise<void> = playServer
  ? new Promise<void>((resolve) => {
      const env: NodeJS.ProcessEnv = { ...process.env };
      delete env.RIVER_METRICS;
      delete env.RIVER_METRICS_FILE;
      const child = fork(join(HERE, 'play-driver.ts'), [], { execArgv: ['--import', 'tsx'], env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
      children.push(child);
      const start: PlayDriverStart = {
        kind: 'start',
        base: playServer!.url,
        preset: values['play-preset']!,
        rules: values['play-rules']!,
        clients: Array.from({ length: playClients }, (_, index) => ({ index, startAt: t0 + (index * rampSeconds * 1000) / playClients, role: ROLES[index % ROLES.length]! })),
      };
      child.send(start);
      child.on('message', (message: PlayDriverSecond | PlayDriverDone) => {
        if (message.kind === 'play-second') playSeconds.push(message);
        else playDone = message;
      });
      child.once('exit', (code) => {
        if (code !== 0) say(`the play driver exited with ${code}`);
        resolve();
      });
    })
  : Promise.resolve();

const sayProgress = () => {
  const latest = new Map<number, DriverSecond>();
  for (const s of driverSeconds) latest.set(s.driver, s);
  const stages = { opened: 0, seated: 0, playing: 0, ended: 0, done: 0 };
  for (const s of latest.values()) for (const k of Object.keys(stages) as Array<keyof typeof stages>) stages[k] += s.stages[k];
  const last = metricsFile ? lastServerSecond(metricsFile) : null;
  const server = last ? ` | server: ${last.games} games, ${last.out.sockets} sockets, elu ${last.elu}, tick max ${(last.tickUs.max / 1000).toFixed(2)} ms, late ticks ${last.lateTicks} (${last.lateTicksBusy ?? last.lateTicks} busy), rss ${Math.round(last.mem.rss / 1048576)} MB` : '';
  say(`clients: ${stages.opened} opening, ${stages.seated} seated, ${stages.playing} playing, ${stages.ended} after the game, ${stages.done} done${server}`);
  sayPlayProgress();
};
const sayPlayProgress = () => {
  const play = playSeconds.at(-1);
  if (play) say(`play visitors: ${play.stages.opened} opening, ${play.stages.playing} playing, ${play.stages.ended} after the game, ${play.stages.done} done`);
};
const progress = setInterval(sayProgress, 15_000);

const limit = setTimeout(
  () => {
    say('the run took too long; stopping the drivers');
    for (const c of children) c.kill('SIGTERM');
  },
  (rampSeconds + Math.max(GAME_SECONDS, playFile?.gameSeconds ?? 0) + 600) * 1000,
);
await Promise.all([finished, playFinished]);
clearTimeout(limit);
clearInterval(progress);
// The play driver's last count, sent once every visitor is done, so the play line ends with all of them done.
sayPlayProgress();
const endedAt = Date.now();
say(`every driver is done (${done.reduce((s, d) => s + d.results.length, 0)} clients); waiting ${values['gc-wait']} s for the rooms to close`);

await sleep(Number(values['gc-wait']) * 1000);
server.fullGc();
await sleep(2000);
clearInterval(psTimer);
const exitCode = await server.stop();
say(`server stopped with ${exitCode}`);
const playExit = playServer ? await playServer.stop() : null;
if (playServer) say(`play site stopped with ${playExit}`);

// ---------------------------------------------------------------- the report

const lines = metricLines(metricsFile);
const inputs: Inputs = {
  backups,
  run: {
    rooms,
    clients,
    rampSeconds,
    drivers: driverCount,
    bundle: values.entry ? `entry ${values.entry}` : bundle,
    port,
    startedAt,
    endedAt,
    loadBefore,
    busyCoresBefore: busyBefore,
    loadAfter: loadavg().map((v) => Math.round(v * 100) / 100),
    machine: `${cpus()[0]?.model ?? 'unknown'} x${cpus().length}, ${process.version}`,
    gameSeconds: GAME_SECONDS,
  },
  server: lines.filter((l): l is ServerSecond => l.kind === 'second'),
  gc: lines.filter((l): l is GcLine => l.kind === 'gc'),
  ps,
  driverSeconds,
  drivers: done,
  db: readDb(dataDir),
  problems: server.problems,
  warnings: server.warnings,
  ...(playServer && playFile
    ? {
        play: {
          clients: playClients,
          rules: values['play-rules']!,
          preset: values['play-preset']!,
          shipped: playFile.shipped,
          gameSeconds: playFile.gameSeconds,
          results: (playDone as PlayDriverDone | null)?.results ?? [],
          stateGapUs: (playDone as PlayDriverDone | null)?.stateGapUs ?? { n: 0, sum: 0, max: 0, b: [] },
          server: metricLines(playMetricsFile).filter((l): l is ServerSecond => l.kind === 'second'),
          db: playDb(playDataDir),
          problems: playServer.problems,
          warnings: playServer.warnings,
        },
      }
    : {}),
};
// Everything the report is made from, so it can be made again (npx tsx tests/e2e/load/reanalyze.ts <dir>).
writeFileSync(join(out, 'inputs.json'), JSON.stringify(inputs));
writeFileSync(join(out, 'results.json'), `${JSON.stringify(done.flatMap((d) => d.results))}\n`);
if (inputs.play) writeFileSync(join(out, 'play-results.json'), `${JSON.stringify(inputs.play.results)}\n`);
writeFileSync(join(out, 'clients.jsonl'), driverSeconds.map((s) => JSON.stringify(s)).join('\n') + '\n');
const report = analyze(inputs);
writeFileSync(join(out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(summaryText(report, out));
process.exit(report.pass ? 0 : 1);

// ---------------------------------------------------------------- helpers

/** The lines of a metrics file, or none when there is no such file. */
function metricLines(file: string | null): Array<{ kind: string }> {
  return file && existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { kind: string }) : [];
}

/** The play site's games by status and end reason, read after it stopped. */
function playDb(dir: string): { games: number; byStatus: Record<string, number> } | null {
  const file = join(dir, 'river.sqlite');
  if (!existsSync(file)) return null;
  const require = createRequire(join(REPO, 'apps', 'server', 'package.json'));
  const Database = require('better-sqlite3') as typeof import('better-sqlite3');
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const rows = db.prepare("SELECT status || '/' || COALESCE(end_reason, '-') AS k, COUNT(*) AS n FROM games GROUP BY k").all() as Array<{ k: string; n: number }>;
    return { games: rows.reduce((s, r) => s + r.n, 0), byStatus: Object.fromEntries(rows.map((r) => [r.k, r.n])) };
  } finally {
    db.close();
  }
}

/** How many cores' worth of CPU the whole machine used over `ms` (from os.cpus() times). */
async function busyCores(ms: number): Promise<number> {
  const total = () => cpus().reduce((s, c) => ({ busy: s.busy + c.times.user + c.times.nice + c.times.sys + c.times.irq, all: s.all + c.times.user + c.times.nice + c.times.sys + c.times.irq + c.times.idle }), { busy: 0, all: 0 });
  const a = total();
  await sleep(ms);
  const b = total();
  return Math.round(((b.busy - a.busy) / (b.all - a.all)) * cpus().length * 10) / 10;
}

/** How long one game of the study's condition runs, countdowns and breaks included. */
function gameSeconds(study: string, dir: string): number {
  const condition = [...loadStudy(study, dir).conditions.values()][0]!;
  const { count, countdownSeconds, durationSeconds, breakSeconds } = condition.settings.rounds;
  return count * (countdownSeconds + durationSeconds) + (count - 1) * breakSeconds;
}

function lastServerSecond(file: string): ServerSecond | null {
  try {
    const text = readFileSync(file, 'utf8').trimEnd();
    const line = text.slice(text.lastIndexOf('\n') + 1);
    const parsed = JSON.parse(line) as ServerSecond;
    return parsed.kind === 'second' ? parsed : null;
  } catch {
    return null;
  }
}

/** What the database holds after the run (read with the server's better-sqlite3, after it stopped). */
function readDb(dir: string): DbStats | null {
  const file = join(dir, 'river.sqlite');
  if (!existsSync(file)) return null;
  const size = (f: string) => (existsSync(f) ? statSync(f).size : 0);
  const fileBytes = { db: size(file), wal: size(`${file}-wal`), shm: size(`${file}-shm`) };
  const require = createRequire(join(REPO, 'apps', 'server', 'package.json'));
  const Database = require('better-sqlite3') as typeof import('better-sqlite3');
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const games = db
      .prepare('SELECT id, status, end_reason AS endReason, created_at AS createdAt, ended_at AS endedAt, humans, bots FROM games ORDER BY id')
      .all() as DbStats['games'];
    const events = new Map((db.prepare('SELECT game_id AS g, COUNT(*) AS n FROM events GROUP BY game_id').all() as Array<{ g: string; n: number }>).map((r) => [r.g, r.n]));
    const positions = new Map((db.prepare('SELECT game_id AS g, COUNT(*) AS n FROM positions GROUP BY game_id').all() as Array<{ g: string; n: number }>).map((r) => [r.g, r.n]));
    const rows = games.map((g) => ({ gameId: g.id, events: events.get(g.id) ?? 0, positions: positions.get(g.id) ?? 0 }));
    const sessions = db.prepare('SELECT outcome, outcome_reason AS reason, COUNT(*) AS count FROM sessions GROUP BY outcome, outcome_reason').all() as DbStats['sessions'];
    const connections = db.prepare('SELECT place, kind, COUNT(*) AS count FROM connections GROUP BY place, kind ORDER BY count DESC').all() as DbStats['connections'];
    let objects: DbStats['objects'] = null;
    try {
      objects = db.prepare('SELECT name, SUM(pgsize) AS bytes FROM dbstat GROUP BY name ORDER BY bytes DESC').all() as Array<{ name: string; bytes: number }>;
    } catch {
      // this SQLite has no dbstat
    }
    const archive = join(dir, 'archive');
    let archiveBytes = 0;
    let archiveGames = 0;
    if (existsSync(archive)) {
      for (const game of readdirSync(archive)) {
        const folder = join(archive, game);
        if (!statSync(folder).isDirectory()) continue;
        archiveGames += 1;
        for (const f of readdirSync(folder)) archiveBytes += statSync(join(folder, f)).size;
      }
    }
    return { games, rows, sessions, connections, fileBytes, objects, archiveBytes, archiveGames };
  } finally {
    db.close();
  }
}
