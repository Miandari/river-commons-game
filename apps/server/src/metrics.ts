// Opt-in measuring for the load test (tests/e2e/load, SPEC 13 "Load"). Off unless RIVER_METRICS=1;
// then `metrics` records each game tick (time in the engine, time sending, how late it started
// against the fixed loop's schedule and, for a tick over a period late, whether the server's own
// work explains it or the system did not run the process on time, catch-up ticks), event-loop
// delay and use, GC pauses, CPU,
// memory, outbound WebSocket bytes, and the time spent writing rows to the database (the turns of
// the game writers' timer, each game's write, and the connection rows written on their own), and
// appends one JSON line a second to RIVER_METRICS_FILE (default ./river-metrics.jsonl). Durations
// are kept as sparse histograms, so the load runner can merge any window exactly. With RIVER_METRICS off, `metrics` is null and each
// call site costs one null check.
//
// SIGUSR2 (only while measuring, and only with node --expose-gc) runs a full GC and writes a `gc`
// line with the memory after it, so a run can compare the live heap before and after its games.
import { appendFileSync } from 'node:fs';
import { monitorEventLoopDelay, performance, PerformanceObserver, type EventLoopUtilization } from 'node:perf_hooks';
import type { WebSocketClient } from '@colyseus/ws-transport';
import type { ServerDeps } from './deps.js';

/**
 * Microsecond histogram: 1 µs buckets below 1 ms, 10 µs to 10 ms, 100 µs to 100 ms, 1 ms to 10 s
 * (larger values land in the last bucket). Sparse JSON: [[bucket, count], ...].
 */
export class Histogram {
  static readonly BUCKETS = 1000 + 900 + 900 + 9900 + 1;
  private readonly counts = new Uint32Array(Histogram.BUCKETS);
  count = 0;
  max = 0;
  sum = 0;

  static bucketOf(us: number): number {
    if (!(us > 0)) return 0;
    if (us < 1000) return Math.floor(us);
    if (us < 10_000) return 1000 + Math.floor((us - 1000) / 10);
    if (us < 100_000) return 1900 + Math.floor((us - 10_000) / 100);
    return Math.min(Histogram.BUCKETS - 1, 2800 + Math.floor((us - 100_000) / 1000));
  }

  /** The upper edge of a bucket, µs. */
  static upperOf(bucket: number): number {
    if (bucket < 1000) return bucket + 1;
    if (bucket < 1900) return 1000 + (bucket - 1000 + 1) * 10;
    if (bucket < 2800) return 10_000 + (bucket - 1900 + 1) * 100;
    return 100_000 + (bucket - 2800 + 1) * 1000;
  }

  add(us: number): void {
    this.counts[Histogram.bucketOf(us)]! += 1;
    this.count += 1;
    this.sum += us;
    if (us > this.max) this.max = us;
  }

  toJSON(): { n: number; sum: number; max: number; b: Array<[number, number]> } {
    const b: Array<[number, number]> = [];
    for (let i = 0; i < this.counts.length; i++) if (this.counts[i]) b.push([i, this.counts[i]!]);
    return { n: this.count, sum: Math.round(this.sum), max: Math.round(this.max), b };
  }

  reset(): void {
    this.counts.fill(0);
    this.count = 0;
    this.max = 0;
    this.sum = 0;
  }
}

/** How a tick started, against its due time. */
export type TickStart = 'on-time' | 'late-system' | 'late-server';

/**
 * The event loop's idle time (spent waiting in poll for I/O or a timer) and the process's CPU time
 * at recent moments, to tell why a tick started late. While the loop waits in poll past a tick's
 * due time, the system did not run the process on time. While it runs something, the lateness is
 * the server's own work only as far as the process used the CPU meanwhile: a thread the system
 * took the CPU from, or one blocked in the system, waits like one in poll. Nor is the CPU spent
 * catching up after a stall: running ticks that were themselves late because of the system, and
 * what ran between such a tick and the next (the messages and rows that piled up meanwhile), work
 * a process the system had run on time would have done before. A piece of work between two ticks
 * that took more than a period is the server's all the same: on its own it makes ticks late.
 */
export class LoopTimeline {
  /**
   * Samples are at least MIN_GAP_MS apart, so this keeps at least 8 s: a stall's catch-up runs
   * ticks back to back, a sample a millisecond, for as long as the stall lasted.
   */
  private static readonly SIZE = 8192;
  /** Samples closer together than this are one: the times hardly change within a turn of the loop. */
  private static readonly MIN_GAP_MS = 1;
  private readonly at = new Float64Array(LoopTimeline.SIZE);
  private readonly idle = new Float64Array(LoopTimeline.SIZE);
  private readonly cpu = new Float64Array(LoopTimeline.SIZE);
  /** CPU spent catching up after stalls, in all, at each sample. */
  private readonly caughtUp = new Float64Array(LoopTimeline.SIZE);
  private next = 0;
  private filled = 0;
  private caughtUpTotal = 0;
  /** The CPU time when the tick now running started, if it was late because of the system. */
  private catchUpFrom: number | null = null;
  /** The CPU time when the last tick ended, if it was late because of the system. */
  private caughtUpTo: number | null = null;

  constructor(
    private readonly idleNow: () => number = () => performance.eventLoopUtilization().idle,
    private readonly cpuNow: () => number = () => {
      const { user, system } = process.cpuUsage();
      return (user + system) / 1000;
    },
  ) {}

  /**
   * A tick starts now (performance.now() ms), `lateMs` after it was due. Late is more than a
   * period; the server's when its own work explains more than a period of the lateness. Call
   * `tickEnded()` when the tick is done.
   */
  tickStarted(now: number, lateMs: number, periodMs: number): TickStart {
    if (this.caughtUpTo !== null) {
      const between = this.cpuNow() - this.caughtUpTo;
      if (between <= periodMs) this.caughtUpTotal += Math.max(0, between);
      this.caughtUpTo = null;
    }
    let start: TickStart = 'on-time';
    if (lateMs > periodMs) start = this.ownWork(now, lateMs) > periodMs ? 'late-server' : 'late-system';
    this.sample(now);
    this.catchUpFrom = start === 'late-system' ? this.cpuNow() : null;
    return start;
  }

  tickEnded(): void {
    if (this.catchUpFrom === null) return;
    const cpu = this.cpuNow();
    this.caughtUpTotal += Math.max(0, cpu - this.catchUpFrom);
    this.catchUpFrom = null;
    this.caughtUpTo = cpu;
  }

  /** Notes the times now (performance.now() ms). */
  sample(now: number): void {
    const last = (this.next + LoopTimeline.SIZE - 1) % LoopTimeline.SIZE;
    if (this.filled && now - this.at[last]! < LoopTimeline.MIN_GAP_MS) return;
    this.at[this.next] = now;
    this.idle[this.next] = this.idleNow();
    this.cpu[this.next] = this.cpuNow();
    this.caughtUp[this.next] = this.caughtUpTotal;
    this.next = (this.next + 1) % LoopTimeline.SIZE;
    this.filled = Math.min(LoopTimeline.SIZE, this.filled + 1);
  }

  /**
   * The most of the `ms` up to now that the server's own work can explain: the time not spent
   * waiting in poll since the last sample at or before `now - ms` (counting all of the time between
   * that sample and `now - ms` as idle), and no more than the CPU the process used since that
   * sample, less what it spent catching up after stalls. When no sample goes back that far, the
   * time before the oldest one all counts as the server's.
   */
  ownWork(now: number, ms: number): number {
    if (this.filled === 0) return ms;
    const from = now - ms;
    const i = this.lastSampleAtOrBefore(from);
    const base = i ?? this.slot(this.filled);
    const unknown = i === null ? this.at[base]! - from : 0;
    const start = Math.max(from, this.at[base]!);
    const waited = Math.max(0, this.idleNow() - this.idle[base]! - (start - this.at[base]!));
    const cpu = this.cpuNow() - this.cpu[base]! - (this.caughtUpTotal - this.caughtUp[base]!);
    return Math.max(0, unknown + Math.min(now - start - waited, cpu));
  }

  /** The ring position of the k-th newest sample (1 is the newest). */
  private slot(k: number): number {
    return (this.next + LoopTimeline.SIZE - k) % LoopTimeline.SIZE;
  }

  /** The newest sample at or before `time` (the samples are in time order), or null. */
  private lastSampleAtOrBefore(time: number): number | null {
    // Binary search over k, from the newest (1) to the oldest (filled).
    let lo = 1;
    let hi = this.filled;
    if (this.at[this.slot(hi)]! > time) return null;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.at[this.slot(mid)]! <= time) hi = mid;
      else lo = mid + 1;
    }
    return this.slot(lo);
  }
}

interface Sums {
  count: number;
  ms: number;
  max: number;
  rows: number;
}

const zero = (): Sums => ({ count: 0, ms: 0, max: 0, rows: 0 });
const LOOP_DELAY_RESOLUTION_MS = 10;

export class Metrics {
  private readonly started = performance.now();
  private readonly tickUs = new Histogram();
  private readonly stepUs = new Histogram();
  private readonly sendUs = new Histogram();
  private readonly lateUs = new Histogram();
  private ticks = 0;
  private catchUp = 0;
  /** Ticks that started more than one tick period after they were due. */
  private lateTicks = 0;
  /** Of those, the ones the server's own work explains more than a period of (LoopTimeline). */
  private lateTicksBusy = 0;
  private readonly timeline = new LoopTimeline();
  private burstMax = 0;
  private readonly games = new Set<string>();
  private tickStartedAt = 0;
  private tickSteppedAt = 0;
  private periodMs = 1000 / 30;

  private flushes = zero();
  private writes = zero();
  private connectionRows = zero();
  private bytes = 0;
  private frames = 0;
  private readonly sockets = new Set<WebSocketClient>();
  private gc = { count: 0, ms: 0, max: 0 };

  private readonly loopDelay = monitorEventLoopDelay({ resolution: LOOP_DELAY_RESOLUTION_MS });
  private elu: EventLoopUtilization = performance.eventLoopUtilization();
  private cpu = process.cpuUsage();
  private lastAt = performance.now();
  private readonly timer: NodeJS.Timeout;

  constructor(private readonly file: string) {
    this.loopDelay.enable();
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        this.gc.count += 1;
        this.gc.ms += entry.duration;
        if (entry.duration > this.gc.max) this.gc.max = entry.duration;
      }
    }).observe({ entryTypes: ['gc'] });
    void this.countOutbound();
    this.timer = setInterval(() => this.second(), 1000).unref();
    process.on('exit', () => this.second());
    process.on('SIGUSR2', () => this.afterFullGc());
    this.write({ kind: 'start', at: Date.now(), pid: process.pid, node: process.version, gc: typeof globalThis.gc === 'function' });
  }

  // ---------------------------------------------------------------- called by the rooms

  /** FixedLoop, right before it runs a tick: how late the tick is (ms) and its place in this wake. */
  tickDue(lateMs: number, ran: number, rate: number): void {
    const now = performance.now();
    this.tickStartedAt = now;
    this.periodMs = 1000 / rate;
    this.lateUs.add(lateMs * 1000);
    // More than a period of it from the server's own work is a tick the server missed; the rest
    // is the system not running the process on time (a busy machine).
    const start = this.timeline.tickStarted(now, lateMs, this.periodMs);
    if (start !== 'on-time') this.lateTicks += 1;
    if (start === 'late-server') this.lateTicksBusy += 1;
    if (ran > 0) this.catchUp += 1;
    if (ran + 1 > this.burstMax) this.burstMax = ran + 1;
  }

  /** GameRoom.tick, after the engine step and the views (before anything is sent). */
  tickStepped(): void {
    this.tickSteppedAt = performance.now();
  }

  /** GameRoom.tick, at its end. */
  tickEnd(gameKey: string): void {
    const end = performance.now();
    this.timeline.tickEnded();
    this.ticks += 1;
    this.games.add(gameKey);
    this.tickUs.add((end - this.tickStartedAt) * 1000);
    this.stepUs.add((this.tickSteppedAt - this.tickStartedAt) * 1000);
    this.sendUs.add((end - this.tickSteppedAt) * 1000);
  }

  /**
   * Times every turn of the game writers' timer (`flush`: the writers whose turn it is), every
   * database write of one game's rows (`write`: events, positions and the game's connection rows,
   * one transaction), and every row of the connections table written on its own (`connections`:
   * pages, the queue, a game that is over), all on the same thread.
   */
  watch(deps: ServerDeps): void {
    const writers = deps.writers;
    const flushTurn = writers.flushTurn.bind(writers);
    writers.flushTurn = () => {
      const t = performance.now();
      const rows = flushTurn();
      add(this.flushes, performance.now() - t, rows);
      return rows;
    };
    const repo = deps.db.rows as { write: typeof deps.db.rows.write };
    const write = repo.write;
    repo.write = (events, positions, connections = []) => {
      const t = performance.now();
      write(events, positions, connections);
      add(this.writes, performance.now() - t, events.length + positions.length + connections.length);
    };
    const connections = deps.db.connections;
    const addConnection = connections.add.bind(connections);
    connections.add = (row) => {
      const t = performance.now();
      addConnection(row);
      add(this.connectionRows, performance.now() - t, 1);
    };
  }

  // ---------------------------------------------------------------- inside

  /**
   * Counts what every WebSocket connection sends (payload bytes and frames). Imported here, so
   * that the load test can use Histogram without loading the transport.
   */
  private async countOutbound(): Promise<void> {
    const { WebSocketClient } = await import('@colyseus/ws-transport');
    const proto = WebSocketClient.prototype;
    const raw = proto.raw;
    const self = this;
    proto.raw = function (this: WebSocketClient, ...args: Parameters<typeof raw>) {
      self.bytes += args[0].byteLength;
      self.frames += 1;
      self.sockets.add(this);
      return raw.apply(this, args);
    };
  }

  private second(): void {
    const now = performance.now();
    const seconds = (now - this.lastAt) / 1000;
    this.lastAt = now;
    const elu = performance.eventLoopUtilization(this.elu);
    this.elu = performance.eventLoopUtilization();
    const cpu = process.cpuUsage(this.cpu);
    this.cpu = process.cpuUsage();
    const mem = process.memoryUsage();
    let buffered = 0;
    let bufferedMax = 0;
    for (const socket of this.sockets) {
      const amount = (socket.ref as { bufferedAmount?: number }).bufferedAmount ?? 0;
      buffered += amount;
      if (amount > bufferedMax) bufferedMax = amount;
    }
    // The histogram holds whole timer intervals; the lag is what goes beyond the sampling timer.
    const lag = (ns: number) => Math.max(0, Math.round((ns / 1e6 - LOOP_DELAY_RESOLUTION_MS) * 1000) / 1000);
    this.write({
      kind: 'second',
      at: Date.now(),
      up: Math.round((now - this.started) / 100) / 10,
      seconds: Math.round(seconds * 1000) / 1000,
      games: this.games.size,
      ticks: this.ticks,
      catchUp: this.catchUp,
      lateTicks: this.lateTicks,
      lateTicksBusy: this.lateTicksBusy,
      burstMax: this.burstMax,
      tickUs: this.tickUs.toJSON(),
      stepUs: this.stepUs.toJSON(),
      sendUs: this.sendUs.toJSON(),
      lateUs: this.lateUs.toJSON(),
      loopDelayMs: this.loopDelay.count
        ? { p50: lag(this.loopDelay.percentile(50)), p99: lag(this.loopDelay.percentile(99)), max: lag(this.loopDelay.max), mean: lag(this.loopDelay.mean) }
        : null,
      elu: Math.round(elu.utilization * 1000) / 1000,
      cpuMs: { user: Math.round(cpu.user / 1000), system: Math.round(cpu.system / 1000) },
      mem: { rss: mem.rss, heapUsed: mem.heapUsed, heapTotal: mem.heapTotal, external: mem.external, arrayBuffers: mem.arrayBuffers },
      gc: { count: this.gc.count, ms: round(this.gc.ms), max: round(this.gc.max) },
      out: { bytes: this.bytes, frames: this.frames, sockets: this.sockets.size, buffered, bufferedMax },
      flush: { count: this.flushes.count, ms: round(this.flushes.ms), max: round(this.flushes.max), rows: this.flushes.rows },
      write: { count: this.writes.count, ms: round(this.writes.ms), max: round(this.writes.max), rows: this.writes.rows },
      connections: { count: this.connectionRows.count, ms: round(this.connectionRows.ms), max: round(this.connectionRows.max) },
    });
    for (const h of [this.tickUs, this.stepUs, this.sendUs, this.lateUs]) h.reset();
    this.ticks = this.catchUp = this.lateTicks = this.lateTicksBusy = this.burstMax = 0;
    this.games.clear();
    this.loopDelay.reset();
    this.gc = { count: 0, ms: 0, max: 0 };
    this.flushes = zero();
    this.writes = zero();
    this.connectionRows = zero();
    this.bytes = this.frames = 0;
    this.sockets.clear();
  }

  private afterFullGc(): void {
    const gc = (globalThis as { gc?: () => void }).gc;
    if (!gc) return this.write({ kind: 'gc', at: Date.now(), done: false });
    gc();
    const mem = process.memoryUsage();
    this.write({ kind: 'gc', at: Date.now(), done: true, mem: { rss: mem.rss, heapUsed: mem.heapUsed, heapTotal: mem.heapTotal, external: mem.external, arrayBuffers: mem.arrayBuffers } });
  }

  private write(line: Record<string, unknown>): void {
    try {
      appendFileSync(this.file, `${JSON.stringify(line)}\n`);
    } catch {
      // Measuring must never stop the server.
    }
  }
}

function add(sums: Sums, ms: number, rows: number): void {
  sums.count += 1;
  sums.ms += ms;
  sums.rows += rows;
  if (ms > sums.max) sums.max = ms;
}

const round = (ms: number) => Math.round(ms * 1000) / 1000;

/** Measuring is on only when asked for. */
export function createMetrics(env: NodeJS.ProcessEnv): Metrics | null {
  if (env.RIVER_METRICS !== '1') return null;
  return new Metrics(env.RIVER_METRICS_FILE || 'river-metrics.jsonl');
}

export const metrics: Metrics | null = createMetrics(process.env);
