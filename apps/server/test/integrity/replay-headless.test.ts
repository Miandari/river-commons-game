// The replay checker on whole games of every shipped condition, played headlessly at full length:
// the engine steps as the game room does (people's inputs in arrival order, then the bots'), with
// random presses, punish presses and connection changes mixed within ticks, and the rows go into
// the database through the server's own repositories. Every game must replay exactly, so the
// events table alone carries every input a replay needs. Fast: no rooms, no clocks.
import { botInputs, createGame, step, summarize, type ControlKind, type Direction, type GameState, type Input, type SeatSpec, type Settings } from '@river/engine';
import { listConditions, loadCondition } from '@river/engine/node';
import { rmSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { checkGame } from '../../src/cli/replay.js';
import { Db } from '../../src/db/index.js';
import { REPO_CONFIG } from '../helpers/config.js';
import { FIXTURES, integrityDirs } from './helpers.js';

/** A small seeded generator for the made-up people, apart from the game's own streams. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DIRECTIONS: readonly Direction[] = ['up', 'down', 'left', 'right'];

/** One tick of made-up people: presses, punish presses and connection changes, in a shuffled order. */
function peopleInputs(state: GameState, people: readonly number[], rand: () => number, seq: Map<number, number>, away: Set<number>, hidden: Set<number>): Input[] {
  const inputs: Input[] = [];
  const next = (seat: number) => {
    const n = (seq.get(seat) ?? 0) + 1;
    seq.set(seat, n);
    return n;
  };
  for (const seat of people) {
    if (state.tick === 0 && state.round === 1) {
      inputs.push({ seat, kind: 'control', control: 'join', extra: { tab: `tab-${seat}` } });
      continue;
    }
    const r = rand();
    if (r < 0.06) inputs.push({ seat, kind: 'dir', dir: DIRECTIONS[Math.floor(rand() * 4)]!, seq: next(seat) });
    else if (r < 0.08 && state.settings.punishment.enabled) inputs.push({ seat, kind: 'punish', seq: next(seat) });
    else if (r < 0.081) {
      const control: ControlKind = away.has(seat) ? 'reconnect' : rand() < 0.5 ? 'disconnect' : 'leave';
      if (away.has(seat)) away.delete(seat);
      else away.add(seat);
      inputs.push({ seat, kind: 'control', control, extra: control === 'reconnect' ? { tab: `tab-${seat}` } : { code: 1006 } });
    } else if (r < 0.082) {
      const control: ControlKind = hidden.has(seat) ? 'tab_visible' : 'tab_hidden';
      if (hidden.has(seat)) hidden.delete(seat);
      else hidden.add(seat);
      inputs.push({ seat, kind: 'control', control });
    }
  }
  for (let i = inputs.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [inputs[i], inputs[j]] = [inputs[j]!, inputs[i]!];
  }
  return inputs;
}

/** Plays a game as the game room does and stores it as the server does; returns its id. */
function playAndStore(db: Db, id: string, settings: Settings, map: Parameters<typeof createGame>[1], seats: SeatSpec[], seed: number, options: { stopAt?: number } = {}): string {
  const gameId = db.games.create(
    { id, studyId: 'headless', conditionId: settings.id, roomId: null, settings, map, seed, at: 0 },
    seats.map((s) => ({ seat: s.seat, sessionId: null, isBot: Boolean(s.bot), policy: s.bot?.policy ?? null, letter: String.fromCharCode(64 + s.seat) })),
  );
  const state = createGame(settings, map, seats, seed, { gameId });
  const people = seats.filter((s) => !s.bot).map((s) => s.seat);
  const rand = random(seed);
  const seq = new Map<number, number>();
  const away = new Set<number>();
  const hidden = new Set<number>();
  for (let ticks = 0; state.phase !== 'ended'; ticks++) {
    if (options.stopAt !== undefined && ticks >= options.stopAt) {
      db.games.interrupt(gameId, 1, summarize(state), 'drain');
      return gameId;
    }
    const inputs = peopleInputs(state, people, rand, seq, away, hidden);
    const result = step(state, [...inputs, ...botInputs(state)]);
    db.rows.write(result.events, result.positions);
  }
  db.games.finish(gameId, summarize(state), 1);
  return gameId;
}

function openDb(): Db {
  const db = Db.open(':memory:');
  // The games here belong to no study or condition row.
  db.sqlite.pragma('foreign_keys = OFF');
  return db;
}

const shipped = listConditions(REPO_CONFIG);

describe('a headless game of each shipped condition replays exactly', () => {
  it.each(shipped)('%s', (conditionId) => {
    const { settings, map } = loadCondition(conditionId, REPO_CONFIG);
    const seats: SeatSpec[] = Array.from({ length: settings.group.size }, (_, i) => {
      const own = settings.bots.seats.find((b) => b.seat === i + 1);
      if (!own) return { seat: i + 1 };
      const { seat: _seat, ...bot } = own;
      return { seat: i + 1, bot };
    });
    const db = openDb();
    const gameId = playAndStore(db, `headless-${conditionId}`, settings, map, seats, 1000 + shipped.indexOf(conditionId));
    const check = checkGame(db.sqlite, gameId);
    db.close();
    expect({ missing: check.missing, problems: check.problems }).toEqual({ missing: [], problems: [] });
    expect(check.rows.replayedEvents).toBe(check.rows.events);
    expect(check.rows.events).toBeGreaterThan(100);
  });
});

describe('headless games of the fixtures', () => {
  // The fixtures' maps and the repository's, in one config folder.
  const dirs = integrityDirs({});
  afterAll(() => {
    for (const dir of Object.values(dirs)) rmSync(dir, { recursive: true, force: true });
  });
  const fixtures = listConditions(FIXTURES).filter((id) => id !== 'integ-crash');
  it.each(fixtures)('%s replays exactly, and so does the same game stopped part way', (conditionId) => {
    const { settings, map } = loadCondition(conditionId, dirs.config);
    const seats: SeatSpec[] = Array.from({ length: settings.group.size }, (_, i) => {
      const own = settings.bots.seats.find((b) => b.seat === i + 1);
      if (!own) return { seat: i + 1 };
      const { seat: _seat, ...bot } = own;
      return { seat: i + 1, bot };
    });
    const db = openDb();
    const full = playAndStore(db, `full-${conditionId}`, settings, map, seats, 7);
    const ticks = db.sqlite.prepare<[string], number>('SELECT COUNT(DISTINCT round * 100000 + tick) FROM positions WHERE game_id = ?').pluck().get(full)!;
    const part = playAndStore(db, `part-${conditionId}`, settings, map, seats, 7, { stopAt: ticks + 7 });
    for (const id of [full, part]) {
      const check = checkGame(db.sqlite, id);
      expect({ id, missing: check.missing, problems: check.problems }).toEqual({ id, missing: [], problems: [] });
    }
    db.close();
  });
});
