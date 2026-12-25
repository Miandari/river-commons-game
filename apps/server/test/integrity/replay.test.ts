// Every game the server stores can be played again from the database alone, and the replay gives
// exactly the stored events, positions and results (the replay checker, src/cli/replay.ts). Each
// scenario plays a real game through the queue and the game room with SDK clients: presses, drops
// and reconnections, a person who never joins, a tab takeover, computer players, people running
// out of health, punishment and two rounds. Then a copy of the database is tampered with, to show
// that the checker notices each kind of change.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';
import Database from 'better-sqlite3';
import { createGame, expandSettings, playToEnd, type BotConfig, type GameState, type PrivateView, type SettingsInput } from '@river/engine';
import { loadMap } from '@river/engine/node';
import type { GameEnd, GameSnapshot } from '@river/shared';
import { parse, stringify } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkGame, checkGames, type GameCheck } from '../../src/cli/replay.js';
import { eventually, joinGame, startRoomServer, stopRoomServer, within, type RoomServer } from '../rooms/helpers.js';
import { FIXTURES, integrityDirs, integrityPort, join, openInNewTab, Player, pressWhile, quickStudy, seat, seatAndJoin } from './helpers.js';

const PORT = String(integrityPort('replay'));
const GAME_MS = 60_000;
const TEST_MS = 150_000;

/**
 * Conditions whose games must take a set course with people who never press a key, so each gets
 * a seed when the test starts (no orange may land under a person who should run out).
 */
const SEEDED: Record<string, { condition: SettingsInput; course: (out: ReadonlySet<number>, state: GameState) => boolean }> = {
  /** Two people run out and watch while a greedy computer player eats and plays on to the end. */
  'integ-starve-watch': {
    condition: {
      group: { size: 3, min: 3 },
      rounds: { durationSeconds: 8, countdownSeconds: 1 },
      oranges: { initial: 30, interval: { min: 0.3, max: 0.3 } },
      starvation: { startHealth: 4, maxHealth: 30, whenOut: 'watch' },
      bots: { seats: [{ seat: 3, policy: 'greedy' }] },
    },
    course: (out, state) => out.has(1) && out.has(2) && !out.has(3) && state.endReason === 'time',
  },
  /** A person runs out and goes on to the questions at once; a greedy computer player plays on. */
  'integ-starve-leave': {
    condition: {
      group: { size: 2, min: 2 },
      rounds: { durationSeconds: 8, countdownSeconds: 1 },
      oranges: { initial: 30, interval: { min: 0.3, max: 0.3 } },
      starvation: { startHealth: 3, maxHealth: 30, whenOut: 'leave' },
      bots: { seats: [{ seat: 2, policy: 'greedy' }] },
    },
    course: (out, state) => out.has(1) && !out.has(2) && state.endReason === 'time',
  },
};

function seededCondition(id: string, configDir: string): Record<string, unknown> {
  const { condition, course } = SEEDED[id]!;
  const settings = expandSettings({ ...condition, id });
  const map = loadMap(settings.map, configDir);
  const seats = Array.from({ length: settings.group.size }, (_, i) => {
    const own = settings.bots.seats.find((b) => b.seat === i + 1);
    return own ? { seat: i + 1, bot: { policy: own.policy } } : { seat: i + 1 };
  });
  for (let seed = 1; seed <= 1000; seed++) {
    const state = createGame(settings, map, seats, seed);
    const out = new Set<number>();
    playToEnd(state, { onStep: (r) => r.events.forEach((e) => e.event === 'death' && e.seat !== null && out.add(e.seat)) });
    if (course(out, state)) return { id, label: id, ...condition, seed };
  }
  throw new Error(`No seed in 1 to 1000 gives ${id} its course.`);
}

/** The fill-in computer player of i-fill-hungry: a cleaner that eats when its health is under 25. */
const HUNGRY_FILL_BOT = { policy: 'cleaner', hungerBelow: 25 } satisfies BotConfig;

/**
 * integ-fill with a seed under which the hungry fill-in player's game goes another way than the
 * same player's without hungerBelow, as the checker replays it from a database that kept only the
 * policy. Without a seed it is up to chance whether the two part ways in a 10-second game, and
 * then the checker has nothing to notice. The person on seat 1 presses nothing, so the seed alone
 * decides the course.
 */
function hungryFillCondition(configDir: string): Record<string, unknown> {
  const id = 'integ-fill-hungry';
  const condition = parse(readFileSync(joinPath(FIXTURES, 'conditions', 'integ-fill.yaml'), 'utf8')) as SettingsInput;
  const settings = expandSettings({ ...condition, id });
  const map = loadMap(settings.map, configDir);
  const botPath = (bot: BotConfig, seed: number): string[] => {
    const state = createGame(settings, map, [{ seat: 1 }, { seat: 2, bot }], seed);
    const path: string[] = [];
    playToEnd(state, { onStep: (r) => r.positions.forEach((p) => p.seat === 2 && path.push(`${p.x} ${p.y}`)) });
    return path;
  };
  // Apart for at least a second of the game (ten position samples), not just a step.
  const apart = (a: string[], b: string[]) => a.filter((at, i) => at !== b[i]).length >= 10;
  for (let seed = 1; seed <= 1000; seed++) {
    if (apart(botPath(HUNGRY_FILL_BOT, seed), botPath({ policy: HUNGRY_FILL_BOT.policy }, seed))) return { ...condition, id, label: id, seed };
  }
  throw new Error(`No seed in 1 to 1000 makes the hungry fill-in player of ${id} play differently.`);
}

const STUDIES = {
  'i-starve-watch': quickStudy('integ-starve-watch'),
  'i-plain': quickStudy('integ-plain'),
  'i-takeover': quickStudy('integ-plain'),
  'i-hide': quickStudy('integ-hide'),
  'i-bots': quickStudy('integ-bots'),
  'i-starve': quickStudy('integ-starve'),
  'i-starve-leave': quickStudy('integ-starve-leave'),
  'i-punish': quickStudy('integ-punish'),
  'i-rounds': quickStudy('integ-rounds'),
  'i-fill': quickStudy('integ-fill', { waiting: { maxWaitSeconds: 1, readySeconds: 5, onShortfall: 'fill_bots', fillBot: { policy: 'greedy' } } }),
  'i-fill-hungry': quickStudy('integ-fill-hungry', {
    waiting: { maxWaitSeconds: 1, readySeconds: 5, onShortfall: 'fill_bots', fillBot: HUNGRY_FILL_BOT },
  }),
};

let server: RoomServer;
let scratch: string;
beforeAll(async () => {
  scratch = mkdtempSync(joinPath(tmpdir(), 'river-integrity-'));
  const dirs = integrityDirs(STUDIES);
  for (const id of Object.keys(SEEDED)) writeFileSync(joinPath(dirs.config, 'conditions', `${id}.yaml`), stringify(seededCondition(id, dirs.config)));
  writeFileSync(joinPath(dirs.config, 'conditions', 'integ-fill-hungry.yaml'), stringify(hungryFillCondition(dirs.config)));
  server = await startRoomServer({ dirs, env: { PORT } });
});
afterAll(async () => {
  await stopRoomServer(server);
  rmSync(scratch, { recursive: true, force: true });
});

const ended = (p: Player) => p.joined.inbox.first<GameEnd>('end', () => true, GAME_MS);
const playing = (p: Player) => p.joined.inbox.first<GameSnapshot>('state', (s) => s.phase === 'playing');

/** Waits until the game is over and its archive bundle is written, then checks it. */
async function checked(gameId: string): Promise<GameCheck> {
  const sqlite = server.deps.db.sqlite;
  await eventually(() => sqlite.prepare<[string], number>("SELECT COUNT(*) FROM games WHERE id = ? AND status <> 'running'").pluck().get(gameId) === 1, GAME_MS);
  await eventually(() => sqlite.prepare<[string], number>('SELECT COUNT(*) FROM archives WHERE game_id = ?').pluck().get(gameId) === 1);
  return checkGame(sqlite, gameId, server.dirs.data);
}

function expectExact(check: GameCheck): void {
  expect({ missing: check.missing, problems: check.problems }).toEqual({ missing: [], problems: [] });
  expect(check.ok).toBe(true);
  expect(check.rows.replayedEvents).toBe(check.rows.events);
  expect(check.rows.replayedPositions).toBe(check.rows.positions);
}

const eventNames = (gameId: string, seat: number) =>
  server.deps.db.rows
    .events(gameId)
    .filter((e) => e.seat === seat)
    .map((e) => e.event);

describe('a stored game replays exactly', () => {
  it.concurrent(
    'with presses, a dropped connection that comes back, and a hidden tab',
    async () => {
      const [a, b] = await seatAndJoin(server, 'i-plain', 2);
      await playing(a!);
      let done = false;
      const presses = pressWhile([a!, b!], () => done);
      // A drops without a goodbye; the SDK reconnects by itself.
      const back = new Promise<void>((resolve) => a!.joined.room.onReconnect(() => resolve()));
      void a!.joined.room.leave(false);
      await within(back, 'The reconnection');
      // A game still running replays exactly up to its last stored row.
      await eventually(() => server.deps.db.rows.events(a!.ticket.gameId).some((e) => e.event === 'reconnect'));
      const midway = checkGame(server.deps.db.sqlite, a!.ticket.gameId);
      expect({ status: midway.status, problems: midway.problems, missing: midway.missing }).toEqual({ status: 'running', problems: [], missing: [] });
      b!.joined.room.send('visibility', { hidden: true });
      await b!.joined.inbox.next('state');
      b!.joined.room.send('visibility', { hidden: false });
      await Promise.all([ended(a!), ended(b!)]);
      done = true;
      await presses;

      const check = await checked(a!.ticket.gameId);
      expectExact(check);
      expect(eventNames(a!.ticket.gameId, a!.seat)).toEqual(expect.arrayContaining(['join', 'disconnect', 'reconnect', 'move']));
      expect(eventNames(a!.ticket.gameId, b!.seat)).toEqual(expect.arrayContaining(['tab_hidden', 'tab_visible']));
    },
    TEST_MS,
  );

  it.concurrent(
    'when an away player is hidden, a person leaves and comes back, and another tab takes the seat',
    async () => {
      const group = await seat(server, 'i-hide', 2);
      const [a, b] = await Promise.all(group.map((s) => join(server, s)));
      await playing(a!);
      let done = false;
      const presses = pressWhile([b!], () => done);
      // A leaves on purpose, is off the field while away, and joins again from the same tab.
      a!.press('up');
      await a!.joined.inbox.first<PrivateView>('self', (s) => s.lastSeq >= 1);
      await a!.joined.room.leave();
      await b!.joined.inbox.next<GameSnapshot>('state', (s) => s.players.some((p) => p.seat === a!.seat && !p.onField));
      const rejoined = new Player(a!.ticket, await joinGame(server, group[0]!.participant, group[0]!.ticket), a!.sessionId);
      rejoined.resumeAbove(1);
      rejoined.press('right');
      await rejoined.joined.inbox.first<PrivateView>('self', (s) => s.lastSeq >= 2);
      done = true;
      await presses;
      // B's connection is taken over by a second connection from the same tab (a reload).
      const reload = await joinGame(server, group[1]!.participant, group[1]!.ticket);
      await b!.joined.inbox.first('notice', (n) => n.kind === 'taken_over');
      await Promise.all([ended(rejoined), reload.inbox.first<GameEnd>('end', () => true, GAME_MS)]);

      const check = await checked(a!.ticket.gameId);
      expectExact(check);
      expect(eventNames(a!.ticket.gameId, a!.seat)).toEqual(expect.arrayContaining(['join', 'leave', 'reconnect']));
    },
    TEST_MS,
  );

  it.concurrent(
    'with a computer player on its condition seat',
    async () => {
      const players = await seatAndJoin(server, 'i-bots', 2);
      await playing(players[0]!);
      let done = false;
      const presses = pressWhile(players, () => done, 250);
      await Promise.all(players.map(ended));
      done = true;
      await presses;
      const check = await checked(players[0]!.ticket.gameId);
      expectExact(check);
      expect(check.assumed).toEqual([]);
      expect(eventNames(players[0]!.ticket.gameId, 3)).toContain('move');
    },
    TEST_MS,
  );

  it.concurrent(
    'when everyone runs out of health, one of them without ever joining',
    async () => {
      const [first, never] = await seat(server, 'i-starve', 2);
      const a = await join(server, first!);
      await playing(a);
      let done = false;
      const presses = pressWhile([a], () => done, 400);
      expect(await ended(a)).toMatchObject({ reason: 'all_out' });
      done = true;
      await presses;
      const gameId = a.ticket.gameId;
      const check = await checked(gameId);
      expectExact(check);
      expect(check.counts.deaths).toBe(2);
      expect(eventNames(gameId, never!.ticket.seat)).not.toContain('join');
    },
    TEST_MS,
  );

  it.concurrent(
    'when people run out and watch while a computer player plays on, pressing keys that do nothing',
    async () => {
      const [first, never] = await seat(server, 'i-starve-watch', 2);
      const a = await join(server, first!);
      await a.joined.inbox.first<PrivateView>('self', (s) => s.health === 0, GAME_MS);
      for (const dir of ['up', 'left', 'down'] as const) a.press(dir);
      expect(await ended(a)).toMatchObject({ reason: 'time' });
      const gameId = a.ticket.gameId;
      const check = await checked(gameId);
      expectExact(check);
      expect(check.counts.deaths).toBe(2);
      expect(eventNames(gameId, never!.ticket.seat)).not.toContain('join');
      const ignored = server.deps.db.rows.events(gameId).filter((e) => e.event === 'move' && e.extra?.ignored === 'out');
      expect(ignored.map((e) => e.value)).toEqual(['up', 'left', 'down']);
    },
    TEST_MS,
  );

  it.concurrent(
    'when a person who runs out goes on at once and a computer player plays on',
    async () => {
      const [a] = await seatAndJoin(server, 'i-starve-leave', 1);
      await a!.joined.inbox.first('out', () => true, GAME_MS);
      await ended(a!);
      const check = await checked(a!.ticket.gameId);
      expectExact(check);
      expect(check.counts.deaths).toBeGreaterThanOrEqual(1);
    },
    TEST_MS,
  );

  it.concurrent(
    'with punishment: hits, misses, freezes and their health and point costs',
    async () => {
      const players = await seatAndJoin(server, 'i-punish', 2);
      await playing(players[0]!);
      let done = false;
      const punches = (async () => {
        for (let i = 0; !done; i++) {
          for (const p of players) p.punish();
          if (i % 5 === 0) players[i % 2]!.press(i % 4 === 0 ? 'left' : 'right');
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
      })();
      await Promise.all(players.map(ended));
      done = true;
      await punches;
      const gameId = players[0]!.ticket.gameId;
      const check = await checked(gameId);
      expectExact(check);
      const names = server.deps.db.rows.events(gameId).map((e) => e.event);
      expect(check.counts.punishments).toBeGreaterThan(0);
      expect(names).toEqual(expect.arrayContaining(['punish', 'punish_miss', 'freeze_end', 'health']));
    },
    TEST_MS,
  );

  it.concurrent(
    'over two rounds, with presses during the break',
    async () => {
      const players = await seatAndJoin(server, 'i-rounds', 2);
      let done = false;
      const presses = pressWhile(players, () => done, 150);
      await Promise.all(players.map(ended));
      done = true;
      await presses;
      const gameId = players[0]!.ticket.gameId;
      const check = await checked(gameId);
      expectExact(check);
      const events = server.deps.db.rows.events(gameId);
      expect(events.filter((e) => e.event === 'round_start').map((e) => e.value)).toEqual([1, 2]);
      expect(events.some((e) => e.event === 'move' && e.extra?.ignored === 'break')).toBe(true);
    },
    TEST_MS,
  );

  it.concurrent(
    'with a computer player the queue adds (fill_bots) that has only a policy',
    async () => {
      const [a] = await seatAndJoin(server, 'i-fill', 1);
      let done = false;
      const presses = pressWhile([a!], () => done, 250);
      await ended(a!);
      done = true;
      await presses;
      const check = await checked(a!.ticket.gameId);
      expectExact(check);
      // The fill-in player's settings are saved with its seat, so nothing is taken for granted.
      expect(check.assumed).toEqual([]);
    },
    TEST_MS,
  );

  // Fixed (data-integrity, fill bot settings): each computer player's full settings (policy,
  // hungerBelow, params) are saved with its seat (players.bot_json), so a game with a fill-in
  // player that eats when hungry replays from the database alone.
  it(
    'with a computer player the queue adds that eats when hungry (hungerBelow)',
    async () => {
      const [a] = await seatAndJoin(server, 'i-fill-hungry', 1);
      await ended(a!);
      const gameId = a!.ticket.gameId;
      const check = await checked(gameId);
      expectExact(check);
      expect(check.assumed).toEqual([]);
      expect(server.deps.db.games.players(gameId).find((p) => p.isBot)?.bot).toEqual(HUNGRY_FILL_BOT);
    },
    TEST_MS,
  );
});

describe('a tab takeover in the game', () => {
  // Fixed (data-integrity, takeover logged as leave): the old tab's connection is released as a
  // `disconnect` with reason `taken_over` (then `reconnect`), never as `leave`, which docs/DATA.md
  // defines as "a person left the game for good".
  it(
    'is not logged as the person leaving the game for good, and the game still replays exactly',
    async () => {
      const group = await seat(server, 'i-takeover', 2);
      const [a, b] = await Promise.all(group.map((s) => join(server, s)));
      await playing(a!);
      const fresh = await openInNewTab(server, 'i-takeover', group[0]!);
      await a!.joined.inbox.first('notice', (n) => n.kind === 'taken_over');
      // A browser's new tab joins the game a moment later, after the old connection has closed.
      const closed = () =>
        server.deps.db.connections.forSession(a!.sessionId).some((c) => c.place === 'game' && c.kind === 'disconnect' && c.detail?.reason === 'taken_over');
      await eventually(closed);
      const newTab = new Player(fresh.ticket, await joinGame(server, fresh.participant, fresh.ticket), fresh.participant.sessionId);
      await Promise.all([ended(newTab), ended(b!)]);
      const gameId = a!.ticket.gameId;
      expectExact(await checked(gameId));
      expect(eventNames(gameId, a!.seat)).toEqual(expect.arrayContaining(['join', 'disconnect', 'reconnect']));
      expect(eventNames(gameId, a!.seat)).not.toContain('leave');
      const gap = server.deps.db.rows.events(gameId).find((e) => e.seat === a!.seat && e.event === 'disconnect');
      expect(gap?.extra).toEqual({ code: 4000, reason: 'taken_over' });
    },
    TEST_MS,
  );
});

describe('the checker', () => {
  /** A copy of the database to tamper with. */
  async function copy(): Promise<Database.Database> {
    const file = joinPath(scratch, `copy-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`);
    await server.deps.db.sqlite.backup(file);
    return new Database(file);
  }

  async function plainGame(): Promise<string> {
    const games = await eventually(
      () => server.deps.db.sqlite.prepare<[], string>("SELECT id FROM games WHERE condition_id = 'integ-plain' AND status = 'ended'").pluck().all(),
      TEST_MS,
    );
    return games[0]!;
  }

  it('finds every game and passes all of them', async () => {
    const gameId = await plainGame();
    const all = checkGames(server.deps.db.sqlite);
    expect(all.map((c) => c.gameId)).toContain(gameId);
    expect(all.filter((c) => !c.ok).map((c) => c.studyId)).toEqual([]);
    expect(checkGames(server.deps.db.sqlite, gameId)).toHaveLength(1);
  }, TEST_MS);

  it("says what it assumed for a fill-in computer player in a database from before its settings were saved", async () => {
    const gameId = server.deps.db.sqlite.prepare<[], string>("SELECT id FROM games WHERE study_id = 'i-fill-hungry' AND status = 'ended'").pluck().get()!;
    const db = await copy();
    db.prepare('UPDATE players SET bot_json = NULL WHERE game_id = ?').run(gameId);
    const check = checkGame(db, gameId);
    db.close();
    expect(check.assumed).toEqual([expect.stringMatching(/^seat 2 is a computer player the queue added \(policy cleaner\).*without hungerBelow or params$/)]);
    // That player eats when hungry, so the replay without it goes another way.
    expect(check.ok).toBe(false);
  }, TEST_MS);

  it('notices a changed key press: the positions after it no longer follow', async () => {
    const gameId = await plainGame();
    const db = await copy();
    const press = db
      .prepare<[string], { id: number; value: string }>(
        "SELECT id, value FROM events WHERE game_id = ? AND event = 'move' AND json_extract(extra, '$.queued') = 0 AND json_extract(extra, '$.ignored') IS NULL ORDER BY id LIMIT 1",
      )
      .get(gameId)!;
    db.prepare('UPDATE events SET value = ? WHERE id = ?').run(press.value === 'up' ? 'down' : 'up', press.id);
    const check = checkGame(db, gameId);
    db.close();
    expect(check.ok).toBe(false);
    expect(check.problems.some((p) => p.startsWith('position') || p.startsWith('event'))).toBe(true);
  }, TEST_MS);

  it('notices a lost position row, a moved orange, a wrong hash, wrong results and missing seats', async () => {
    const gameId = await plainGame();
    const db = await copy();
    db.prepare('DELETE FROM positions WHERE id = (SELECT id FROM positions WHERE game_id = ? ORDER BY id LIMIT 1 OFFSET 40)').run(gameId);
    db.prepare("UPDATE events SET x = x + 1 WHERE id = (SELECT id FROM events WHERE game_id = ? AND event = 'orange_appears' ORDER BY id LIMIT 1)").run(gameId);
    db.prepare("UPDATE games SET settings_hash = 'abc' WHERE id = ?").run(gameId);
    db.prepare('UPDATE players SET total = total + 5 WHERE game_id = ? AND seat = 1').run(gameId);
    const check = checkGame(db, gameId);
    expect(check.problems.join('\n')).toMatch(/positions jump/);
    expect(check.problems.join('\n')).toMatch(/orange_appears/);
    expect(check.problems.join('\n')).toMatch(/settings_hash/);
    expect(check.problems.join('\n')).toMatch(/players seat 1: total/);

    db.prepare('DELETE FROM players WHERE game_id = ?').run(gameId);
    const noSeats = checkGame(db, gameId);
    db.close();
    expect(noSeats.missing.join('\n')).toMatch(/the seats/);
    expect(noSeats.ok).toBe(false);
  }, TEST_MS);
});
