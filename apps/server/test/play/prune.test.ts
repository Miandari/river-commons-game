// How long play games keep their full record (docs/PLAY.md section 6): pruning by days and by
// keepGames, in batches of at most 2,000 rows; what stays; visitors not seen; the replay
// checker's note and the archive's skip for pruned games.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { bundleDir } from '../../src/archive/paths.js';
import { ArchiveTables } from '../../src/archive/tables.js';
import { memoryLogger } from '../../src/log.js';
import { PlayPruner } from '../../src/play/prune.js';
import { checkGame } from '../../src/replay.js';
import { tempDir } from '../helpers/config.js';
import { flush, playHarness, Tab, type PlayHarness } from './harness.js';
import { withLongRule } from './helpers.js';

const DAY = 86_400_000;
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** A solo game that ended, with `events` events, some positions, connections, steps, a token and a bundle. */
async function playedGame(h: PlayHarness, dataDir: string, events = 50): Promise<string> {
  const tab = new Tab(h, `203.0.113.${h.rooms.launches + 1}`);
  const place = await tab.solo('eaters', 'points');
  const gameId: string = place.game.gameId;
  const sqlite = h.db.sqlite;
  const sessionId = h.db.sessions.byGame(gameId)[0]!.id;
  sqlite
    .prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
       INSERT INTO events (game_id, round, tick, t, player_id, seat, event, x, y, value, extra) SELECT ?, 1, i, i / 30.0, '', NULL, 'spawn', 1, 1, NULL, NULL FROM n`,
    )
    .run(events, gameId);
  sqlite
    .prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 30)
       INSERT INTO positions (game_id, round, tick, t, player_id, seat, x, y, dir, alive, connected, health) SELECT ?, 1, i, i / 30.0, ?, 1, 1, 1, '', 1, 1, NULL FROM n`,
    )
    .run(gameId, `${gameId}-p1`);
  h.db.connections.add({ sessionId, gameId, place: 'game', kind: 'connect', at: h.clock.now(), detail: null });
  h.rooms.last().end();
  await flush();
  const dir = bundleDir(dataDir, gameId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'game.json'), '{}');
  new ArchiveTables(sqlite).addArchive({ gameId, dir: `archive/${gameId}`, events, positions: 30, bytes: 1000, writtenAt: h.clock.now() }, [], h.clock.now());
  return gameId;
}

function counts(h: PlayHarness, gameId: string) {
  const one = (sql: string) => h.db.sqlite.prepare(sql).pluck().get(...Array.from({ length: sql.split('?').length - 1 }, () => gameId)) as number;
  return {
    events: one('SELECT COUNT(*) FROM events WHERE game_id = ?'),
    positions: one('SELECT COUNT(*) FROM positions WHERE game_id = ?'),
    connections: one('SELECT COUNT(*) FROM connections WHERE game_id = ? OR session_id IN (SELECT id FROM sessions WHERE game_id = ?)'),
    steps: one('SELECT COUNT(*) FROM steps WHERE session_id IN (SELECT id FROM sessions WHERE game_id = ?)'),
    tokens: one('SELECT COUNT(*) FROM session_tokens WHERE session_id IN (SELECT id FROM sessions WHERE game_id = ?)'),
    archives: one('SELECT COUNT(*) FROM archives WHERE game_id = ?'),
    games: one('SELECT COUNT(*) FROM games WHERE id = ?'),
    players: one('SELECT COUNT(*) FROM players WHERE game_id = ?'),
    sessions: one('SELECT COUNT(*) FROM sessions WHERE game_id = ?'),
    playGames: one('SELECT COUNT(*) FROM play_games WHERE game_id = ?'),
    playSeats: one('SELECT COUNT(*) FROM play_seats WHERE game_id = ?'),
  };
}

function pruner(h: PlayHarness, dataDir: string, data = { keepDays: 30, keepGames: 3000 }) {
  return new PlayPruner({ db: h.db, tables: h.tables, dataDir, data, log: memoryLogger(), now: h.clock.now, pause: async () => {} });
}

describe('pruning play games', () => {
  it('removes the full record of games that ended more than keepDays ago, and keeps their rows', async () => {
    const h = playHarness();
    const data = tempDir('prune');
    dirs.push(data);
    const old = await playedGame(h, data);
    h.clock.advance(20 * DAY);
    const recent = await playedGame(h, data);
    const before = counts(h, old);
    expect(before).toMatchObject({ events: 50, positions: 30, archives: 1 });
    expect(before.connections).toBeGreaterThan(0);
    expect(before.steps).toBeGreaterThan(0);
    expect(before.tokens).toBeGreaterThan(0);
    const daily = h.db.sqlite.prepare('SELECT * FROM play_daily').all();

    h.clock.advance(11 * DAY);
    const report = await pruner(h, data).run();
    expect(report.games).toBe(1);
    expect(counts(h, old)).toEqual({ events: 0, positions: 0, connections: 0, steps: 0, tokens: 0, archives: 0, games: 1, players: 4, sessions: 1, playGames: 1, playSeats: 4 });
    expect(existsSync(bundleDir(data, old))).toBe(false);
    expect(h.tables.game(old)!.prunedAt).toBe(h.clock.now());
    expect(counts(h, recent)).toMatchObject({ events: 50, archives: 1 });
    expect(existsSync(bundleDir(data, recent))).toBe(true);
    // The counts stay, and game ids never repeat.
    expect(h.db.sqlite.prepare('SELECT * FROM play_daily').all()).toEqual(daily);
    const next = await playedGame(h, data);
    expect(next).toBe('play-0003');
    // The replay checker skips it with a note; the archive never writes its bundle again.
    const check = checkGame(h.db.sqlite, old);
    expect(check).toMatchObject({ ok: true, notes: [expect.stringContaining('the full record of this play game was pruned')] });
    h.db.sqlite.prepare('DELETE FROM archives WHERE game_id = ?').run(next);
    expect(new ArchiveTables(h.db.sqlite).unarchivedGames()).toEqual([next]);
    // A second run finds nothing more.
    expect((await pruner(h, data).run()).games).toBe(0);
  });

  it('keeps the full record of the newest keepGames games only', async () => {
    const h = playHarness({ play: withLongRule({ limits: { perAddress: { games: 3, lobbies: 8, startsPerHour: 60, codeTries: 200, wrongCodes: 10, newVisitorsPerHour: 100 } } }) });
    const data = tempDir('prune');
    dirs.push(data);
    const ids = [];
    for (let i = 0; i < 3; i++) {
      ids.push(await playedGame(h, data));
      h.clock.advance(1000);
    }
    const report = await pruner(h, data, { keepDays: 30, keepGames: 2 }).run();
    expect(report.games).toBe(1);
    expect(counts(h, ids[0]!).events).toBe(0);
    expect(counts(h, ids[1]!).events).toBe(50);
    expect(counts(h, ids[2]!).events).toBe(50);
  });

  it('deletes in batches of at most 2,000 rows, each in its own transaction', async () => {
    const h = playHarness();
    const data = tempDir('prune');
    dirs.push(data);
    const gameId = await playedGame(h, data, 4500);
    h.clock.advance(31 * DAY);
    const sizes: number[] = [];
    const spy = h.db.sqlite.prepare('SELECT COUNT(*) FROM events WHERE game_id = ?').pluck();
    let last = spy.get(gameId) as number;
    const p = new PlayPruner({
      db: h.db,
      tables: h.tables,
      dataDir: data,
      data: { keepDays: 30, keepGames: 3000 },
      log: memoryLogger(),
      now: h.clock.now,
      pause: async () => {
        const now = spy.get(gameId) as number;
        if (now !== last) sizes.push(last - now);
        last = now;
      },
    });
    const report = await p.run();
    expect(sizes).toEqual([2000, 2000, 500]);
    expect(report.rows).toBeGreaterThanOrEqual(4500);
    expect(report.longestBatchMs).toBeGreaterThanOrEqual(0);
  });

  it('keeps the full record of a game with no play_games row, which it could not mark as pruned', async () => {
    const h = playHarness();
    const data = tempDir('prune');
    dirs.push(data);
    const unknown = await playedGame(h, data);
    const known = await playedGame(h, data);
    h.db.sqlite.prepare('DELETE FROM play_seats WHERE game_id = ?').run(unknown);
    h.db.sqlite.prepare('DELETE FROM play_games WHERE game_id = ?').run(unknown);
    h.clock.advance(31 * DAY);
    const report = await pruner(h, data, { keepDays: 30, keepGames: 1 }).run();
    expect(report.games).toBe(1);
    expect(counts(h, known).events).toBe(0);
    expect(counts(h, unknown)).toMatchObject({ events: 50, positions: 30, archives: 1 });
    expect(existsSync(bundleDir(data, unknown))).toBe(true);
    expect(checkGame(h.db.sqlite, unknown).notes.join(' ')).not.toContain('pruned');
    expect(new ArchiveTables(h.db.sqlite).unarchivedGames()).toEqual([]);
    // And so on every later pass.
    expect((await pruner(h, data, { keepDays: 30, keepGames: 1 }).run()).games).toBe(0);
  });

  it('forgets visitors not seen for keepDays; their seats keep the games', async () => {
    const h = playHarness();
    const data = tempDir('prune');
    dirs.push(data);
    const gameId = await playedGame(h, data);
    h.clock.advance(31 * DAY);
    const report = await pruner(h, data).run();
    expect(report.visitors).toBe(1);
    expect(h.db.sqlite.prepare('SELECT COUNT(*) FROM play_visitors').pluck().get()).toBe(0);
    expect(h.db.sqlite.prepare('SELECT visitor_id FROM play_seats WHERE game_id = ? AND seat = 1').pluck().get(gameId)).toBeNull();
  });
});
