import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { botInputs, createGame, step, type GameEvent, type PositionRow, type StepResult } from '@river/engine';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Catalog } from '../../src/config/catalog.js';
import { syncCatalog } from '../../src/config/sync.js';
import { Db } from '../../src/db/index.js';
import { GameWriters } from '../../src/db/writer.js';
import { memoryLogger } from '../../src/log.js';
import { makeConfigDir, tempDir } from '../helpers/config.js';

let configDir: string;
let catalog: Catalog;
const dirs: string[] = [];
beforeAll(() => {
  configDir = makeConfigDir();
  const loaded = Catalog.load(configDir);
  if (!loaded.ok) throw new Error(loaded.report.problems.join('\n'));
  catalog = loaded.catalog;
});
afterAll(() => {
  for (const dir of [configDir, ...dirs]) rmSync(dir, { recursive: true, force: true });
});
afterEach(() => {
  vi.useRealTimers();
});

/** A database on disk (WAL, as in production) with the catalog saved and `games` game rows. */
function setup(games: number, condition = 'test-short'): { db: Db; gameIds: string[] } {
  const dir = tempDir('writer');
  dirs.push(dir);
  const db = Db.open(join(dir, 'river.sqlite'));
  syncCatalog(db, catalog, 0);
  const { settings, map } = catalog.rules('t-prolific', condition);
  const gameIds = Array.from({ length: games }, () => db.games.create({ studyId: 't-prolific', conditionId: condition, roomId: null, settings, map, seed: 1, at: 0 }, []));
  return { db, gameIds };
}

/** Every tick's rows of a real game: four human-like bots on the default 2024 rules. */
function recordedGame(ticks: number): StepResult[] {
  const { settings, map } = catalog.condition('starvation-2024')!;
  const seats = [1, 2, 3, 4].map((seat) => ({ seat, bot: { policy: 'human_like' } }));
  const state = createGame(settings, map, seats, 11, { gameId: 'recorded' });
  return Array.from({ length: ticks }, () => step(state, botInputs(state)));
}

/** The rows of one tick, for another game id. */
function forGame(result: StepResult, gameId: string): { events: GameEvent[]; positions: PositionRow[] } {
  return {
    events: result.events.map((e) => ({ ...e, game_id: gameId, player_id: e.player_id && e.player_id.replace('recorded', gameId) })),
    positions: result.positions.map((p) => ({ ...p, game_id: gameId, player_id: p.player_id.replace('recorded', gameId) })),
  };
}

describe('a game writer', () => {
  it('keeps rows in memory until it flushes, then writes them all, in order', () => {
    const { db, gameIds } = setup(1);
    const [gameId] = gameIds as [string];
    const writers = new GameWriters(db.rows, { log: memoryLogger() });
    const writer = writers.open(gameId);
    const ticks = recordedGame(90).map((r) => forGame(r, gameId));
    for (const tick of ticks) writer.add(tick);
    const total = ticks.reduce((n, t) => n + t.events.length + t.positions.length, 0);
    expect(writer.pending).toBe(total);
    expect(db.rows.count(gameId)).toBe(0);

    expect(writer.flush()).toBe(total);
    expect(writer.pending).toBe(0);
    expect(db.rows.events(gameId)).toEqual(ticks.flatMap((t) => t.events));
    expect(db.rows.positions(gameId)).toEqual(ticks.flatMap((t) => t.positions));
    expect(writer.flush()).toBe(0);
    writers.closeAll();
  });

  it('writes everything waiting at least once a second', () => {
    vi.useFakeTimers();
    const { db, gameIds } = setup(2);
    const writers = new GameWriters(db.rows, { log: memoryLogger() });
    const recorded = recordedGame(31);
    for (const gameId of gameIds) writers.open(gameId).add(forGame(recorded[0]!, gameId));
    const first = recorded[0]!.events.length + recorded[0]!.positions.length;
    vi.advanceTimersByTime(1000);
    expect(gameIds.map((id) => db.rows.count(id))).toEqual([first, first]);

    for (const r of recorded.slice(1)) writers.open(gameIds[0]!).add(forGame(r, gameIds[0]!));
    vi.advanceTimersByTime(1000);
    expect(db.rows.count(gameIds[0]!)).toBe(recorded.reduce((n, r) => n + r.events.length + r.positions.length, 0));
    writers.closeAll();
  });

  it('spreads the flushes over the second: each turn of the timer writes only its share of the games', () => {
    vi.useFakeTimers();
    const games = 25;
    const { db, gameIds } = setup(games);
    const writers = new GameWriters(db.rows, { log: memoryLogger() });
    const recorded = recordedGame(30);
    const written = () => gameIds.filter((id) => db.rows.count(id) > 0).length;
    for (let tick = 0; tick < recorded.length; tick++) for (const id of gameIds) writers.open(id).add(forGame(recorded[tick]!, id));
    // Ten turns a second, each with two or three of the 25 games.
    const perTurn: number[] = [];
    for (let turn = 0; turn < 10; turn++) {
      const before = written();
      vi.advanceTimersByTime(100);
      perTurn.push(written() - before);
    }
    expect(perTurn.reduce((a, b) => a + b, 0)).toBe(games);
    expect(Math.max(...perTurn)).toBe(3);
    expect(Math.min(...perTurn)).toBe(2);
    // A game that ends leaves its turn, and the next game takes the turn with the fewest.
    const closing = writers.open(gameIds[0]!);
    closing.close();
    const { gameIds: [late] } = setup(1);
    expect(writers.open(late!).turn).toBe(closing.turn);
    writers.closeAll();
  });

  it("writes the game's connection rows with its events and positions, in one transaction", () => {
    const { db, gameIds } = setup(1);
    const [gameId] = gameIds as [string];
    const writers = new GameWriters(db.rows, { log: memoryLogger() });
    const writer = writers.open(gameId);
    const [r] = recordedGame(1);
    const row = (kind: string, at: number) => ({ sessionId: null, gameId, place: 'game' as const, kind, at, detail: { tab: 't-1' } });
    writer.add(forGame(r!, gameId));
    writer.addConnection(row('connect', 5));
    writer.addConnection(row('ping', 6));
    const kinds = () => db.sqlite.prepare<[string], string>('SELECT kind FROM connections WHERE game_id = ? ORDER BY id').pluck().all(gameId);
    expect(kinds()).toEqual([]);
    expect(writer.pending).toBe(r!.events.length + r!.positions.length + 2);

    // A write that fails keeps every row, the connection rows too, and nothing is half written.
    const lock = new (db.sqlite.constructor as typeof import('better-sqlite3'))(db.sqlite.name, { timeout: 0 });
    lock.exec('BEGIN EXCLUSIVE');
    db.sqlite.pragma('busy_timeout = 0');
    expect(writer.flush()).toBe(0);
    lock.exec('ROLLBACK');
    lock.close();
    expect(db.rows.count(gameId)).toBe(0);
    expect(kinds()).toEqual([]);

    expect(writer.flush()).toBe(r!.events.length + r!.positions.length + 2);
    expect(kinds()).toEqual(['connect', 'ping']);
    writer.addConnection(row('disconnect', 7));
    writer.close();
    expect(kinds()).toEqual(['connect', 'ping', 'disconnect']);
    expect(() => writer.addConnection(row('late', 8))).toThrow(`The writer for game ${gameId} is closed.`);
  });

  it('flushes at once when many rows are waiting', () => {
    const { db, gameIds } = setup(1);
    const writers = new GameWriters(db.rows, { log: memoryLogger(), maxPending: 50 });
    const writer = writers.open(gameIds[0]!);
    for (const r of recordedGame(300)) {
      writer.add(forGame(r, gameIds[0]!));
      expect(writer.pending).toBeLessThan(50 + 20);
    }
    expect(db.rows.count(gameIds[0]!)).toBeGreaterThan(0);
    writers.closeAll();
  });

  it('writes what is left when closed, and takes no rows after', () => {
    const { db, gameIds } = setup(2);
    const writers = new GameWriters(db.rows, { log: memoryLogger() });
    const [r] = recordedGame(1);
    for (const id of gameIds) writers.open(id).add(forGame(r!, id));
    const one = writers.open(gameIds[0]!);
    one.close();
    expect(writers.openCount).toBe(1);
    expect(db.rows.count(gameIds[0]!)).toBeGreaterThan(0);
    expect(() => one.add(forGame(r!, gameIds[0]!))).toThrow(`The writer for game ${gameIds[0]} is closed.`);
    writers.closeAll();
    expect(writers.openCount).toBe(0);
    expect(db.rows.count(gameIds[1]!)).toBeGreaterThan(0);
  });

  it('keeps rows it could not write and writes them once it can', () => {
    const { db, gameIds } = setup(1);
    const log = memoryLogger();
    const writers = new GameWriters(db.rows, { log });
    const writer = writers.open(gameIds[0]!);
    const [r] = recordedGame(1);
    const rows = forGame(r!, gameIds[0]!);
    writer.add(rows);
    const lock = new (db.sqlite.constructor as typeof import('better-sqlite3'))(db.sqlite.name, { timeout: 0 });
    lock.exec('BEGIN EXCLUSIVE');
    db.sqlite.pragma('busy_timeout = 0');
    expect(writer.flush()).toBe(0);
    expect(writer.flush()).toBe(0);
    expect(log.lines.filter((l) => l.level === 'error')).toHaveLength(1);
    lock.exec('ROLLBACK');
    lock.close();
    expect(writer.flush()).toBe(rows.events.length + rows.positions.length);
    expect(log.lines.at(-1)).toMatchObject({ level: 'info', message: `Rows for game ${gameIds[0]} are being written again` });
    writers.closeAll();
  });
});

describe('writing 50 games at 30 ticks a second', () => {
  it('takes well under a millisecond per tick on average, and a turn of the timer far less than a tick', () => {
    const games = 50;
    const seconds = 20;
    const ticksPerSecond = 30;
    const { db, gameIds } = setup(games, 'starvation-2024');
    const writers = new GameWriters(db.rows, { log: memoryLogger() });
    const recorded = recordedGame(seconds * ticksPerSecond);
    const rows = gameIds.map((id) => recorded.map((r) => forGame(r, id)));
    const open = gameIds.map((id) => writers.open(id));

    // The writers' work, as the game loop's thread would feel it on a quiet machine: no more than
    // the wall-clock time, and no more than the CPU the process used meanwhile. The clock alone also
    // holds whatever the system did meanwhile: with the whole suite running at once on a busy
    // machine, a turn once took 32 ms on the clock, against 4 to 8 ms alone. (The CPU alone counts
    // the garbage collector's threads too.)
    const cpuMs = () => {
      const { user, system } = process.cpuUsage();
      return (user + system) / 1000;
    };
    const timed = (run: () => void) => {
      const wall = performance.now();
      const cpu = cpuMs();
      run();
      return { wall: performance.now() - wall, cpu: cpuMs() - cpu };
    };
    const work = (t: { wall: number; cpu: number }) => Math.min(t.wall, t.cpu);
    let spent = 0;
    let spentWall = 0;
    let longestTurn = 0;
    let longestTurnWall = 0;
    for (let tick = 0; tick < recorded.length; tick++) {
      const t = timed(() => {
        open.forEach((writer, g) => writer.add(rows[g]![tick]!));
        // The timer's turns, ten a second: every third tick.
        if (tick % 3 === 2) {
          const turn = timed(() => writers.flushTurn());
          longestTurn = Math.max(longestTurn, work(turn));
          longestTurnWall = Math.max(longestTurnWall, turn.wall);
        }
      });
      spent += work(t);
      spentWall += t.wall;
    }
    writers.closeAll();

    const perTick = spent / recorded.length;
    const written = gameIds.reduce((n, id) => n + db.rows.count(id), 0);
    console.log(
      `GameWriter: ${games} games, ${written} rows in ${Math.round(spent)} ms (${Math.round(spentWall)} on the clock): ` +
        `${perTick.toFixed(3)} ms per tick (all games), longest turn ${longestTurn.toFixed(2)} ms (${longestTurnWall.toFixed(2)} on the clock)`,
    );
    expect(written).toBe(rows.flat().reduce((n, t) => n + t.events.length + t.positions.length, 0));
    expect(perTick).toBeLessThan(1);
    // A turn writes 5 of the 50 games: a few milliseconds, against 33 ms between ticks.
    expect(longestTurn).toBeLessThan(20);
  });
});
