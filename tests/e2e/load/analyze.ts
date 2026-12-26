// Turns a load run's raw lines into the report: the server's per-second metrics lines
// (apps/server/src/metrics.ts), ps samples, the drivers' per-second lines and results, and what the
// database holds after the run. Checked against SPEC 13 "Load": tick time p99 under 5 ms, no
// missed ticks, memory flat. Pure, tested in analyze.test.ts.
import type { DriverDone, DriverSecond } from './driver.js';
import type { ParticipantResult } from './participant.js';
import type { PlayClientResult } from './play-client.js';
import { countAbove, merge, percentile, slope, summarize, type SparseHist, type Summary } from './stats.js';

export interface MemoryNumbers {
  rss: number;
  heapUsed: number;
  heapTotal: number;
  external: number;
  arrayBuffers: number;
}

export interface ServerSecond {
  kind: 'second';
  at: number;
  up: number;
  seconds: number;
  games: number;
  ticks: number;
  catchUp: number;
  lateTicks: number;
  /**
   * Of lateTicks, those the server's own work explains more than a period of (apps/server/src/
   * metrics.ts, LoopTimeline: the part of the lateness not spent waiting in poll, no more than the
   * CPU used meanwhile less what catching up after a stall took); the rest came late
   * because the system did not run the process on time. Absent in runs before it was measured,
   * which count every late tick.
   */
  lateTicksBusy?: number;
  burstMax: number;
  tickUs: SparseHist;
  stepUs: SparseHist;
  sendUs: SparseHist;
  lateUs: SparseHist;
  loopDelayMs: { p50: number; p99: number; max: number; mean: number } | null;
  elu: number;
  cpuMs: { user: number; system: number };
  mem: MemoryNumbers;
  gc: { count: number; ms: number; max: number };
  out: { bytes: number; frames: number; sockets: number; buffered: number; bufferedMax: number };
  flush: { count: number; ms: number; max: number; rows: number };
  write: { count: number; ms: number; max: number; rows: number };
  /** Rows of the connections table (absent in runs before it was measured). */
  connections?: { count: number; ms: number; max: number };
}

export interface GcLine {
  kind: 'gc';
  at: number;
  done: boolean;
  mem?: MemoryNumbers;
}

export interface PsSample {
  at: number;
  cpuSeconds: number;
  rssBytes: number;
}

export interface DbStats {
  games: Array<{ id: string; status: string; endReason: string | null; createdAt: number; endedAt: number | null; humans: number; bots: number }>;
  rows: Array<{ gameId: string; events: number; positions: number }>;
  sessions: Array<{ outcome: string | null; reason: string | null; count: number }>;
  connections: Array<{ place: string; kind: string; count: number }>;
  fileBytes: { db: number; wal: number; shm: number };
  /** Bytes by table and index from dbstat, when the SQLite build has it. */
  objects: Array<{ name: string; bytes: number }> | null;
  archiveBytes: number;
  archiveGames: number;
}

export interface RunInfo {
  rooms: number;
  clients: number;
  rampSeconds: number;
  drivers: number;
  bundle: string;
  port: number;
  startedAt: number;
  endedAt: number;
  loadBefore: number[];
  /** Cores' worth of CPU the machine used just before the run. */
  busyCoresBefore: number;
  loadAfter: number[];
  machine: string;
  gameSeconds: number;
}

/** A second at which the runner saw a database backup being taken (DATA_DIR/backups/.taking-*). */
export interface BackupSample {
  at: number;
  taking: boolean;
}

/** The play site run beside the research server (`--play <n>`): its clients, its own metrics and its database. */
export interface PlayInputs {
  clients: number;
  rules: string;
  preset: string;
  /** The play file's own limits (the load test raises them so that every client gets a game). */
  shipped: { games: number; allGames: number; loopDelayMs: number };
  gameSeconds: number;
  results: PlayClientResult[];
  stateGapUs: SparseHist;
  /** The play site's per-second metrics (empty with the dist bundle). */
  server: ServerSecond[];
  db: { games: number; byStatus: Record<string, number> } | null;
  problems: string[];
  warnings: string[];
}

export interface Inputs {
  run: RunInfo;
  play?: PlayInputs;
  backups?: BackupSample[];
  server: ServerSecond[];
  gc: GcLine[];
  ps: PsSample[];
  driverSeconds: DriverSecond[];
  drivers: DriverDone[];
  db: DbStats | null;
  problems: string[];
  warnings: string[];
}

/** Targets, from SPEC 13 and the reading of "memory flat" written in the report. */
export const TARGETS = {
  tickP99Ms: 5,
  /** Steady-state heap growth allowed, MB a minute (GC makes the heap saw up and down). */
  heapSlopeMbPerMin: 2,
  /** Live heap after a full GC at the end, against the one before the games, MB. */
  heapAfterGcGrowthMb: 16,
};

const MB = 1024 * 1024;
const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const mean = (values: readonly number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0);
const max = (values: readonly number[]) => values.reduce((a, b) => Math.max(a, b), 0);

export interface WindowNumbers {
  seconds: number;
  gamesMin: number;
  gamesMax: number;
  ticks: number;
  tick: Summary;
  step: Summary;
  send: Summary;
  lateness: Summary;
  ticksOver5Ms: number;
  lateTicks: number;
  lateTicksBusy: number;
  catchUpTicks: number;
  burstMax: number;
  loopDelayMs: { p99Mean: number; p99Max: number; max: number };
  elu: { mean: number; max: number };
  cpuPercent: { mean: number; max: number };
  gc: { count: number; msPerSecond: number; maxPauseMs: number };
  outbound: { bytesPerSocketPerSecond: number; framesPerSocketPerSecond: number; mbitPerSecond: number; socketsMean: number; bufferedMaxBytes: number };
  flush: { perSecondMsMean: number; perSecondMsMax: number; rowsPerSecond: number; maxMs: number };
  writeMaxMs: number;
  connectionRows: { perSecond: number; msPerSecond: number; maxMs: number };
}

export function windowNumbers(lines: readonly ServerSecond[]): WindowNumbers {
  const tick = merge(lines.map((l) => l.tickUs));
  const cpu = lines.map((l) => ((l.cpuMs.user + l.cpuMs.system) / (l.seconds * 1000)) * 100);
  const sockets = lines.map((l) => l.out.sockets);
  return {
    seconds: lines.length,
    gamesMin: lines.length ? Math.min(...lines.map((l) => l.games)) : 0,
    gamesMax: max(lines.map((l) => l.games)),
    ticks: tick.n,
    tick: summarize(tick),
    step: summarize(merge(lines.map((l) => l.stepUs))),
    send: summarize(merge(lines.map((l) => l.sendUs))),
    lateness: summarize(merge(lines.map((l) => l.lateUs))),
    ticksOver5Ms: countAbove(tick, TARGETS.tickP99Ms * 1000),
    lateTicks: lines.reduce((s, l) => s + l.lateTicks, 0),
    lateTicksBusy: lines.reduce((s, l) => s + (l.lateTicksBusy ?? l.lateTicks), 0),
    catchUpTicks: lines.reduce((s, l) => s + l.catchUp, 0),
    burstMax: max(lines.map((l) => l.burstMax)),
    loopDelayMs: {
      p99Mean: r2(mean(lines.flatMap((l) => (l.loopDelayMs ? [l.loopDelayMs.p99] : [])))),
      p99Max: r2(max(lines.flatMap((l) => (l.loopDelayMs ? [l.loopDelayMs.p99] : [])))),
      max: r2(max(lines.flatMap((l) => (l.loopDelayMs ? [l.loopDelayMs.max] : [])))),
    },
    elu: { mean: r3(mean(lines.map((l) => l.elu))), max: r3(max(lines.map((l) => l.elu))) },
    cpuPercent: { mean: r1(mean(cpu)), max: r1(max(cpu)) },
    gc: {
      count: lines.reduce((s, l) => s + l.gc.count, 0),
      msPerSecond: r2(mean(lines.map((l) => l.gc.ms))),
      maxPauseMs: r2(max(lines.map((l) => l.gc.max))),
    },
    outbound: {
      bytesPerSocketPerSecond: Math.round(mean(lines.map((l) => (l.out.sockets ? l.out.bytes / l.out.sockets / l.seconds : 0)))),
      framesPerSocketPerSecond: r1(mean(lines.map((l) => (l.out.sockets ? l.out.frames / l.out.sockets / l.seconds : 0)))),
      mbitPerSecond: r1(mean(lines.map((l) => (l.out.bytes * 8) / MB / l.seconds))),
      socketsMean: r1(mean(sockets)),
      bufferedMaxBytes: max(lines.map((l) => l.out.bufferedMax)),
    },
    flush: {
      perSecondMsMean: r2(mean(lines.map((l) => l.flush.ms))),
      perSecondMsMax: r2(max(lines.map((l) => l.flush.ms))),
      rowsPerSecond: Math.round(mean(lines.map((l) => l.flush.rows))),
      maxMs: r2(max(lines.map((l) => l.flush.max))),
    },
    writeMaxMs: r2(max(lines.map((l) => l.write.max))),
    connectionRows: {
      perSecond: r1(mean(lines.map((l) => l.connections?.count ?? 0))),
      msPerSecond: r2(mean(lines.map((l) => l.connections?.ms ?? 0))),
      maxMs: r2(max(lines.map((l) => l.connections?.max ?? 0))),
    },
  };
}

/**
 * The seconds with (nearly) every game of the run ticking: at least 95% of the rooms asked for, or
 * of the most that ran at once if fewer ever did (a group that runs out of health ends early).
 */
export function steadyWindow(lines: readonly ServerSecond[], rooms: number): ServerSecond[] {
  const most = max(lines.map((l) => l.games));
  const need = Math.ceil(Math.min(rooms, most) * 0.95);
  // Drop the first and last second of the window: games start and end inside them.
  const inside = lines.filter((l) => l.games >= need);
  return inside.length > 4 ? inside.slice(1, -1) : inside;
}

/** Tick time and lateness by how many games were running, for where it bends. */
export function byGames(lines: readonly ServerSecond[], step: number): Array<{ games: string; seconds: number; tickP50Ms: number; tickP99Ms: number; tickMaxMs: number; lateP99Ms: number; lateTicks: number; elu: number; cpuPercent: number }> {
  const groups = new Map<number, ServerSecond[]>();
  for (const l of lines) {
    if (l.games === 0) continue;
    const key = Math.floor((l.games - 1) / step);
    groups.set(key, [...(groups.get(key) ?? []), l]);
  }
  return [...groups.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([key, ls]) => {
      const tick = merge(ls.map((l) => l.tickUs));
      const late = merge(ls.map((l) => l.lateUs));
      return {
        games: `${key * step + 1}-${(key + 1) * step}`,
        seconds: ls.length,
        tickP50Ms: percentile(tick, 50) / 1000,
        tickP99Ms: percentile(tick, 99) / 1000,
        tickMaxMs: tick.max / 1000,
        lateP99Ms: percentile(late, 99) / 1000,
        lateTicks: ls.reduce((s, l) => s + l.lateTicks, 0),
        elu: r3(mean(ls.map((l) => l.elu))),
        cpuPercent: r1(mean(ls.map((l) => ((l.cpuMs.user + l.cpuMs.system) / (l.seconds * 1000)) * 100))),
      };
    });
}

export function memoryNumbers(server: readonly ServerSecond[], steady: readonly ServerSecond[], gc: readonly GcLine[]) {
  const done = gc.filter((g) => g.done && g.mem);
  const first = done[0]?.mem ?? null;
  const last = done.length > 1 ? done[done.length - 1]!.mem! : null;
  const t0 = steady[0]?.at ?? 0;
  const perMinute = (pick: (l: ServerSecond) => number) => r2(slope(steady.map((l) => [(l.at - t0) / 60_000, pick(l) / MB] as const)));
  return {
    rssMb: {
      start: r1((server[0]?.mem.rss ?? 0) / MB),
      steadyStart: r1((steady[0]?.mem.rss ?? 0) / MB),
      steadyEnd: r1((steady[steady.length - 1]?.mem.rss ?? 0) / MB),
      peak: r1(max(server.map((l) => l.mem.rss)) / MB),
      end: r1((server[server.length - 1]?.mem.rss ?? 0) / MB),
    },
    heapUsedMb: {
      steadyMean: r1(mean(steady.map((l) => l.mem.heapUsed)) / MB),
      peak: r1(max(server.map((l) => l.mem.heapUsed)) / MB),
    },
    steadySlopeMbPerMin: { heapUsed: perMinute((l) => l.mem.heapUsed), rss: perMinute((l) => l.mem.rss), external: perMinute((l) => l.mem.external + l.mem.arrayBuffers) },
    heapAfterFullGcMb: { before: first ? r1(first.heapUsed / MB) : null, after: last ? r1(last.heapUsed / MB) : null },
    rssAfterFullGcMb: { before: first ? r1(first.rss / MB) : null, after: last ? r1(last.rss / MB) : null },
  };
}

export function clientNumbers(drivers: readonly DriverDone[], driverSeconds: readonly DriverSecond[], run: RunInfo) {
  const results: ParticipantResult[] = drivers.flatMap((d) => d.results);
  const hist = (name: keyof DriverDone['hist']) => merge(drivers.map((d) => d.hist[name]));
  const count = <T extends string | null>(values: readonly T[]) => {
    const out: Record<string, number> = {};
    for (const v of values) out[String(v)] = (out[String(v)] ?? 0) + 1;
    return out;
  };
  const played = results.filter((r) => r.states > 0);
  const errors = count(results.flatMap((r) => r.errors.map((e) => e.replace(/\d+ ms/g, 'N ms').replace(/[a-zA-Z0-9_-]{9,}/g, 'ID').slice(0, 120))));
  const seconds = driverSeconds.length ? (max(driverSeconds.map((s) => s.at)) - Math.min(...driverSeconds.map((s) => s.at))) / 1000 : 0;
  const gameSeconds = played.reduce((s, r) => s + (r.lastStateAt! - r.firstStateAt!) / 1000, 0);
  const bytesIn = drivers.reduce((s, d) => s + d.bytesIn, 0);
  return {
    participants: results.length,
    outcomes: count(results.map((r) => r.outcome)),
    codes: count(results.map((r) => r.code)),
    endReasons: count(results.map((r) => r.endReason)),
    aliveAtEnd: results.filter((r) => r.alive === true).length,
    withErrors: results.filter((r) => r.errors.length > 0).length,
    errors,
    statesPerSecond: { mean: r2(mean(played.map((r) => r.stateRate))), min: r2(played.length ? Math.min(...played.map((r) => r.stateRate)) : 0) },
    stateGap: summarize(hist('stateGapUs')),
    statesOver100Ms: countAbove(hist('stateGapUs'), 100_000),
    delivery: summarize(hist('deliveryUs')),
    rtt: summarize(hist('rttUs')),
    http: summarize(hist('httpUs')),
    toSeated: summarize(hist('toSeatedUs')),
    toFirstState: summarize(hist('toFirstStateUs')),
    missingTicks: results.reduce((s, r) => s + r.missingTicks, 0),
    outOfOrder: results.reduce((s, r) => s + r.outOfOrder, 0),
    drops: results.reduce((s, r) => s + r.drops, 0),
    reconnects: results.reduce((s, r) => s + r.reconnects, 0),
    rejoins: results.reduce((s, r) => s + r.rejoins, 0),
    pressesPerSecond: r2(gameSeconds ? results.reduce((s, r) => s + r.presses, 0) / gameSeconds : 0),
    httpStatuses: results.reduce<Record<string, number>>((out, r) => {
      for (const [k, v] of Object.entries(r.http.statuses)) out[k] = (out[k] ?? 0) + v;
      return out;
    }, {}),
    httpRetried: results.reduce((s, r) => s + r.http.retried, 0),
    bytesInPerClientPerSecond: Math.round(gameSeconds ? bytesIn / gameSeconds : 0),
    drivers: {
      count: run.drivers,
      seconds: r1(seconds),
      loopDelayP99MaxMs: r2(max(driverSeconds.map((s) => s.loopDelayP99Ms))),
      loopDelayMaxMs: r2(max(driverSeconds.map((s) => s.loopDelayMaxMs))),
      eluMax: r3(max(driverSeconds.map((s) => s.elu))),
      cpuPercentMax: r1(max(driverSeconds.map((s) => s.cpuMs / 10))),
    },
  };
}

export function dbNumbers(db: DbStats, gameSeconds: number) {
  const ended = db.games.filter((g) => g.endedAt !== null);
  const durations = ended.map((g) => (g.endedAt! - g.createdAt) / 1000);
  const events = db.rows.map((r) => r.events);
  const positions = db.rows.map((r) => r.positions);
  const games = Math.max(1, db.games.length);
  const total = db.fileBytes.db + db.fileBytes.wal;
  const rowObjects = db.objects?.filter((o) => /^(events|positions)$|^(idx|sqlite_autoindex)_(events|positions)/.test(o.name)) ?? null;
  const reasons: Record<string, number> = {};
  for (const g of db.games) reasons[`${g.status}/${g.endReason ?? '-'}`] = (reasons[`${g.status}/${g.endReason ?? '-'}`] ?? 0) + 1;
  return {
    games: db.games.length,
    statusAndReason: reasons,
    wallSeconds: { nominal: gameSeconds, mean: r2(mean(durations)), min: r2(durations.length ? Math.min(...durations) : 0), max: r2(max(durations)) },
    rowsPerGame: { events: Math.round(mean(events)), positions: Math.round(mean(positions)) },
    fileMb: r1(total / MB),
    bytesPerGame: Math.round(total / games),
    rowTablesBytesPerGame: rowObjects ? Math.round(rowObjects.reduce((s, o) => s + o.bytes, 0) / games) : null,
    objectsMb: db.objects?.map((o) => ({ name: o.name, mb: r2(o.bytes / MB) })).filter((o) => o.mb >= 0.01) ?? null,
    archiveBytesPerGame: db.archiveGames ? Math.round(db.archiveBytes / db.archiveGames) : 0,
    archiveGames: db.archiveGames,
    sessions: db.sessions,
    connections: db.connections,
  };
}

/**
 * The play site's part of the report: did every visitor get a game and its result, how its own
 * ticks and event loop did, and in how many seconds the loop-delay guard (limits.loopDelayMs) would
 * have refused new games had the load test not raised it.
 */
export function playNumbers(play: PlayInputs) {
  const count = (values: readonly (string | null)[]) => {
    const out: Record<string, number> = {};
    for (const v of values) out[String(v)] = (out[String(v)] ?? 0) + 1;
    return out;
  };
  const results = play.results;
  const running = play.server.filter((l) => l.games > 0);
  const w = windowNumbers(running);
  const withResult = results.filter((r) => r.resultEndReason === 'time').length;
  const refused = results.filter((r) => r.refused !== null);
  const overGuard = running.filter((l) => (l.loopDelayMs?.p99 ?? 0) > play.shipped.loopDelayMs).length;
  return {
    clients: play.clients,
    rules: play.rules,
    preset: play.preset,
    gameSeconds: play.gameSeconds,
    shipped: play.shipped,
    games: { mostAtOnce: w.gamesMax, endReasons: count(results.map((r) => r.endReason)), resultEndReasons: count(results.map((r) => r.resultEndReason)), refused: count(refused.map((r) => r.refused)) },
    withErrors: results.filter((r) => r.errors.length > 0).length,
    errors: count(results.flatMap((r) => r.errors.map((e) => e.replace(/\d+ ms/g, 'N ms').replace(/[a-zA-Z0-9_-]{9,}/g, 'ID').slice(0, 120)))),
    clientSide: {
      stateGap: summarize(play.stateGapUs),
      statesOver100Ms: countAbove(play.stateGapUs, 100_000),
      missingTicks: results.reduce((s, r) => s + r.missingTicks, 0),
      httpStatuses: results.reduce<Record<string, number>>((out, r) => {
        for (const [k, v] of Object.entries(r.http.statuses)) out[k] = (out[k] ?? 0) + v;
        return out;
      }, {}),
    },
    server: running.length
      ? {
          seconds: running.length,
          tick: w.tick,
          lateTicks: w.lateTicks,
          lateTicksBusy: w.lateTicksBusy,
          loopDelayMs: w.loopDelayMs,
          secondsOverLoopGuard: overGuard,
          cpuPercent: w.cpuPercent,
          rssPeakMb: r1(max(play.server.map((l) => l.mem.rss)) / MB),
        }
      : null,
    db: play.db,
    log: { problems: play.problems.slice(0, 20), problemCount: play.problems.length, warningCount: play.warnings.length },
    target: {
      clients: play.clients,
      withResult,
      problems: play.problems.length,
      pass: results.length === play.clients && withResult === play.clients && play.problems.length === 0,
    },
  };
}

export function analyze(inputs: Inputs) {
  const { run } = inputs;
  const running = inputs.server.filter((l) => l.games > 0);
  const steady = steadyWindow(inputs.server, run.rooms);
  const steadyNumbers = windowNumbers(steady);
  const wholeNumbers = windowNumbers(running);
  const memory = memoryNumbers(inputs.server, steady, inputs.gc);
  const clients = clientNumbers(inputs.drivers, inputs.driverSeconds, run);
  const db = inputs.db ? dbNumbers(inputs.db, run.gameSeconds) : null;
  const heapGrowth = memory.heapAfterFullGcMb.before !== null && memory.heapAfterFullGcMb.after !== null ? r1(memory.heapAfterFullGcMb.after - memory.heapAfterFullGcMb.before) : null;
  const completed = clients.outcomes.completed ?? 0;
  const play = inputs.play ? playNumbers(inputs.play) : null;
  const targets = {
    tickP99: { targetMs: TARGETS.tickP99Ms, steadyMs: steadyNumbers.tick.p99Ms, wholeRunMs: wholeNumbers.tick.p99Ms, pass: steady.length > 0 && steadyNumbers.tick.p99Ms < TARGETS.tickP99Ms && wholeNumbers.tick.p99Ms < TARGETS.tickP99Ms },
    // A tick is missed when it never reaches the clients, or when it starts more than a tick late
    // because the server was busy. One late only because the system did not run the process on time
    // (its loop sat waiting in poll, or ran without the CPU, or caught up after a stall) is counted
    // and shown, but says nothing about the server.
    noMissedTicks: {
      lateTicks: wholeNumbers.lateTicks,
      lateTicksBusy: wholeNumbers.lateTicksBusy,
      catchUpTicks: wholeNumbers.catchUpTicks,
      clientMissingTicks: clients.missingTicks,
      latenessMaxMs: wholeNumbers.lateness.maxMs,
      pass: running.length > 0 && wholeNumbers.lateTicksBusy === 0 && clients.missingTicks === 0,
    },
    memoryFlat: {
      heapSlopeMbPerMin: memory.steadySlopeMbPerMin.heapUsed,
      rssSlopeMbPerMin: memory.steadySlopeMbPerMin.rss,
      heapAfterGcGrowthMb: heapGrowth,
      pass: steady.length > 0 && memory.steadySlopeMbPerMin.heapUsed <= TARGETS.heapSlopeMbPerMin && (heapGrowth === null || heapGrowth <= TARGETS.heapAfterGcGrowthMb),
    },
    everyoneDone: { participants: clients.participants, completed, pass: clients.participants === run.clients && completed === run.clients },
    fullLength: {
      games: db?.games ?? 0,
      byTime: db?.statusAndReason['ended/time'] ?? 0,
      pass: db !== null && db.games === run.rooms && (db.statusAndReason['ended/time'] ?? 0) === run.rooms,
    },
    serverLogClean: { problems: inputs.problems.length, pass: inputs.problems.length === 0 },
    ...(play ? { playDone: play.target } : {}),
  };
  const timeline = tenSeconds(inputs.server, inputs.driverSeconds);
  const backups = backupNumbers(running, inputs.backups ?? []);
  return {
    run,
    pass: Object.values(targets).every((t) => t.pass),
    targets,
    server: { steady: steadyNumbers, wholeRun: wholeNumbers, byGames: byGames(inputs.server, Math.max(5, Math.round(run.rooms / 10))), memory },
    ps: psNumbers(inputs.ps, steady),
    backups,
    clients,
    db,
    play,
    log: { problems: inputs.problems.slice(0, 30), problemCount: inputs.problems.length, warningCount: inputs.warnings.length, warnings: inputs.warnings.slice(0, 15) },
    timeline,
  };
}

/** The running seconds during a database backup against the others (null when none was seen). */
function backupNumbers(running: readonly ServerSecond[], samples: readonly BackupSample[]) {
  const taking = samples.filter((b) => b.taking).map((b) => b.at);
  if (taking.length === 0) return null;
  const during = running.filter((l) => taking.some((at) => Math.abs(at - l.at) <= 1000));
  const outside = running.filter((l) => !during.includes(l));
  const pick = (ls: ServerSecond[]) => {
    const w = windowNumbers(ls);
    return { seconds: w.seconds, lateTicks: w.lateTicks, latenessMaxMs: w.lateness.maxMs, loopDelayMaxMs: w.loopDelayMs.max, tickP99Ms: w.tick.p99Ms };
  };
  return { secondsSeen: taking.length, during: pick(during), outside: pick(outside) };
}

function psNumbers(ps: readonly PsSample[], steady: readonly ServerSecond[]) {
  if (ps.length < 2) return null;
  const from = steady[0]?.at ?? ps[0]!.at;
  const to = steady[steady.length - 1]?.at ?? ps[ps.length - 1]!.at;
  const inside = ps.filter((p) => p.at >= from && p.at <= to);
  const cpu: number[] = [];
  for (let i = 1; i < inside.length; i++) cpu.push(((inside[i]!.cpuSeconds - inside[i - 1]!.cpuSeconds) / ((inside[i]!.at - inside[i - 1]!.at) / 1000)) * 100);
  return { steadyCpuPercentMean: r1(mean(cpu)), steadyCpuPercentMax: r1(max(cpu)), rssPeakMb: r1(max(ps.map((p) => p.rssBytes)) / MB), rssEndMb: r1(ps[ps.length - 1]!.rssBytes / MB) };
}

/** Ten-second rows of the run, for the report's timeline. */
function tenSeconds(server: readonly ServerSecond[], driverSeconds: readonly DriverSecond[]) {
  if (server.length === 0) return [];
  const t0 = server[0]!.at;
  const rows = new Map<number, ServerSecond[]>();
  for (const l of server) rows.set(Math.floor((l.at - t0) / 10_000), [...(rows.get(Math.floor((l.at - t0) / 10_000)) ?? []), l]);
  return [...rows.entries()].map(([k, ls]) => {
    const tick = merge(ls.map((l) => l.tickUs));
    const late = merge(ls.map((l) => l.lateUs));
    const ds = driverSeconds.filter((d) => Math.floor((d.at - t0) / 10_000) === k);
    const last = ls[ls.length - 1]!;
    return {
      t: k * 10,
      games: max(ls.map((l) => l.games)),
      sockets: max(ls.map((l) => l.out.sockets)),
      tickP99Ms: percentile(tick, 99) / 1000,
      tickMaxMs: tick.max / 1000,
      lateP99Ms: percentile(late, 99) / 1000,
      lateTicks: ls.reduce((s, l) => s + l.lateTicks, 0),
      elu: r3(mean(ls.map((l) => l.elu))),
      cpuPercent: r1(mean(ls.map((l) => ((l.cpuMs.user + l.cpuMs.system) / (l.seconds * 1000)) * 100))),
      rssMb: r1(last.mem.rss / MB),
      heapMb: r1(last.mem.heapUsed / MB),
      outKBps: r1(mean(ls.map((l) => l.out.bytes / 1024 / l.seconds))),
      flushMsMax: r2(max(ls.map((l) => l.flush.max))),
      clientStatesPerSecond: Math.round(mean(groupSum(ds, (d) => d.states))),
      clientGapMaxMs: r1(max(ds.map((d) => d.gapMaxMs))),
      driverLagP99MaxMs: r2(max(ds.map((d) => d.loopDelayP99Ms))),
    };
  });
}

/** Sum over drivers for each second, then the values. */
function groupSum(lines: readonly DriverSecond[], pick: (d: DriverSecond) => number): number[] {
  const bySecond = new Map<number, number>();
  for (const d of lines) {
    const key = Math.floor(d.at / 1000);
    bySecond.set(key, (bySecond.get(key) ?? 0) + pick(d));
  }
  return [...bySecond.values()];
}
