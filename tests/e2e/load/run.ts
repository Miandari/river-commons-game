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
//   LOAD_ROOMS=100 LOAD_RAMP=90 npm run load        (the same options from the environment)
//   npm run load -- --study load-quick --rooms 2 --ramp 4      (a 20-second check of the test itself)
//
// Writes into --out (default: a new folder under LOAD_TMP or the system's temporary folder):
// report.json, inputs.json (all it is made from; reanalyze.ts makes the report again),
// metrics.jsonl (the server's seconds), clients.jsonl (the drivers' seconds), results.json (every
// client), server.log, and the run's config and data folders. Exits 1 when a target is missed or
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
import { ROLES } from './policy.js';
import { assembleConfig, buildMetricsBundle, HERE, psSample, REPO, startServer, tempDir, type BundleKind } from './server.js';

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
  },
});

const rooms = Number(values.rooms);
const rampSeconds = Number(values.ramp);
const perDriver = Number(values['per-driver']);
const port = Number(values.port);
const bundle = values.bundle as BundleKind;
if (![rooms, rampSeconds, perDriver, port].every((n) => Number.isInteger(n) && n > 0) || !['metrics', 'dist'].includes(bundle)) {
  console.error('Usage: npm run load -- [--rooms N] [--ramp seconds] [--per-driver N] [--port N] [--bundle metrics|dist] [--out dir]');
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
say(`${rooms} rooms, ${clients} clients over ${rampSeconds} s, ${driverCount} driver processes, ${bundle} bundle, port ${port}`);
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

const progress = setInterval(() => {
  const latest = new Map<number, DriverSecond>();
  for (const s of driverSeconds) latest.set(s.driver, s);
  const stages = { opened: 0, seated: 0, playing: 0, ended: 0, done: 0 };
  for (const s of latest.values()) for (const k of Object.keys(stages) as Array<keyof typeof stages>) stages[k] += s.stages[k];
  const last = metricsFile ? lastServerSecond(metricsFile) : null;
  const server = last ? ` | server: ${last.games} games, ${last.out.sockets} sockets, elu ${last.elu}, tick max ${(last.tickUs.max / 1000).toFixed(2)} ms, late ticks ${last.lateTicks} (${last.lateTicksBusy ?? last.lateTicks} busy), rss ${Math.round(last.mem.rss / 1048576)} MB` : '';
  say(`clients: ${stages.opened} opening, ${stages.seated} seated, ${stages.playing} playing, ${stages.ended} after the game, ${stages.done} done${server}`);
}, 15_000);

const limit = setTimeout(
  () => {
    say('the run took too long; stopping the drivers');
    for (const c of children) c.kill('SIGTERM');
  },
  (rampSeconds + GAME_SECONDS + 600) * 1000,
);
await finished;
clearTimeout(limit);
clearInterval(progress);
const endedAt = Date.now();
say(`every driver is done (${done.reduce((s, d) => s + d.results.length, 0)} clients); waiting ${values['gc-wait']} s for the rooms to close`);

await sleep(Number(values['gc-wait']) * 1000);
server.fullGc();
await sleep(2000);
clearInterval(psTimer);
const exitCode = await server.stop();
say(`server stopped with ${exitCode}`);

// ---------------------------------------------------------------- the report

const lines = metricsFile && existsSync(metricsFile) ? readFileSync(metricsFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { kind: string }) : [];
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
};
// Everything the report is made from, so it can be made again (npx tsx tests/e2e/load/reanalyze.ts <dir>).
writeFileSync(join(out, 'inputs.json'), JSON.stringify(inputs));
writeFileSync(join(out, 'results.json'), `${JSON.stringify(done.flatMap((d) => d.results))}\n`);
writeFileSync(join(out, 'clients.jsonl'), driverSeconds.map((s) => JSON.stringify(s)).join('\n') + '\n');
const report = analyze(inputs);
writeFileSync(join(out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(summaryText(report, out));
process.exit(report.pass ? 0 : 1);

// ---------------------------------------------------------------- helpers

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
