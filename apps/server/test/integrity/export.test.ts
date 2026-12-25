// Export truth: what an export says about each game is what the database and the engine's summary
// hold. Real games are played through the rooms (two people, a computer player, two rounds), the
// study is exported, and the files are checked: counts per game, positions 10 a second without
// gaps, the settings hash and code version of every game. Then the 2023-format files are loaded
// with river-commons/analysis/common.py (when Python, pandas and that folder are on this machine)
// and the numbers it computes are compared with the database's.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { GameSummary } from '@river/engine';
import type { GameEnd } from '@river/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkGames } from '../../src/cli/replay.js';
import { exportStudy } from '../../src/export/index.js';
import { readCsv } from '../data/read.js';
import { eventually, startRoomServer, stopRoomServer, type RoomServer } from '../rooms/helpers.js';
import { integrityDirs, integrityPort, quickStudy, seatAndJoin, type Player } from './helpers.js';

const PORT = String(integrityPort('export'));
const GAME_MS = 60_000;
const ANALYSIS = join(homedir(), 'Work', 'river-commons', 'analysis');
const CHECK_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'analysis_check.py');

const STUDIES = {
  'i-ex-plain': { study: quickStudy('integ-plain'), people: 2 },
  'i-ex-bots': { study: quickStudy('integ-bots'), people: 2 },
  'i-ex-rounds': { study: quickStudy('integ-rounds'), people: 2 },
} as const;
type ExportStudy = keyof typeof STUDIES;

const python = (() => {
  if (!existsSync(join(ANALYSIS, 'common.py'))) return false;
  try {
    execFileSync('python3', ['-c', 'import numpy, pandas'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

let server: RoomServer;
let out: string;
/** Set when a check fails: the export is then kept for a look, and its folder printed. */
let keep = false;
beforeEach(({ onTestFailed }) => onTestFailed(() => void (keep = true)));
beforeAll(async () => {
  out = mkdtempSync(join(tmpdir(), 'river-integrity-export-'));
  const studies = Object.fromEntries(Object.entries(STUDIES).map(([id, s]) => [id, s.study]));
  server = await startRoomServer({ dirs: integrityDirs(studies), env: { PORT } });
  // One game of each study, side by side; the people cross into the river and back.
  await Promise.all(
    Object.entries(STUDIES).map(async ([study, s]) => {
      const players = await seatAndJoin(server, study, s.people);
      const done = crossRiver(players);
      await Promise.all(players.map((p) => p.joined.inbox.first<GameEnd>('end', () => true, GAME_MS)));
      done.stop();
      await done.finished;
    }),
  );
  await eventually(() => server.deps.db.sqlite.prepare<[], number>("SELECT COUNT(*) FROM games WHERE status = 'running'").pluck().get() === 0, GAME_MS);
  for (const study of Object.keys(STUDIES)) await exportStudy(server.deps.db.sqlite, study, join(out, study), { includePrivate: false });
}, 180_000);
afterAll(async () => {
  await stopRoomServer(server);
  if (keep) console.log(`The export is kept in ${out}`);
  else rmSync(out, { recursive: true, force: true });
});

/** Up into the river and back down, again and again, with a step sideways now and then. */
function crossRiver(players: readonly Player[]): { stop(): void; finished: Promise<void> } {
  const pattern = [...Array<'up'>(10).fill('up'), 'right', ...Array<'down'>(5).fill('down'), 'left'] as const;
  let running = true;
  const finished = (async () => {
    for (let i = 0; running; i++) {
      for (const [n, p] of players.entries()) p.press(pattern[(i + n * 3) % pattern.length]!);
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  })();
  return { stop: () => (running = false), finished };
}

interface DbGame {
  id: string;
  rounds: number;
  settingsHash: string;
  codeVersion: string;
  summary: GameSummary;
  /** World units a second at most. */
  speed: number;
  tickRate: number;
}

function dbGames(study: string): DbGame[] {
  return server.deps.db.games.withStatus('ended').filter((g) => g.studyId === study).map((g) => ({
    id: g.id,
    rounds: g.settings.rounds.count,
    settingsHash: g.settingsHash,
    codeVersion: g.codeVersion,
    summary: g.summary!,
    speed: g.settings.movement.speed,
    tickRate: g.settings.tickRate,
  }));
}

/**
 * How far a row's position may be from the exact path at the row's time: a move row has where the
 * player was before the tick's step, and times are rounded to the millisecond.
 */
function rowSlack(game: DbGame): number {
  return game.speed * (1 / game.tickRate + 0.001);
}

/**
 * How far common.py's position at second `s` can be from the exact path when it interpolates
 * between rows at `times` (in time order), each at most `slack` off the path. A player moves at
 * most `speed` units a second, so between rows at t0 and t1 the straight line is at most
 * 2 speed (t1 - t0) a (1 - a) off, a being how far s is from t0 to t1. Before the first row and
 * after the last, the position is held, at most speed |s - t| off.
 */
function interpolationBound(times: readonly number[], s: number, speed: number, slack: number): number {
  if (!times.length) return Infinity;
  const next = times.findIndex((t) => t >= s);
  if (next === 0) return speed * (times[0]! - s) + slack;
  if (next === -1) return speed * (s - times.at(-1)!) + slack;
  const t0 = times[next - 1]!;
  const t1 = times[next]!;
  const a = (s - t0) / (t1 - t0);
  return 2 * speed * (t1 - t0) * a * (1 - a) + slack;
}

/** The 2023-format id of each round of a game, and the database's counts in it. */
function dbCounts(game: DbGame): Map<string, Record<string, number>> {
  const rows = server.deps.db.sqlite
    .prepare<[string], { round: number; event: string; n: number }>('SELECT round, event, COUNT(*) AS n FROM events WHERE game_id = ? GROUP BY round, event')
    .all(game.id);
  const counts = new Map<string, Record<string, number>>();
  for (let round = 1; round <= game.summary.roundsPlayed; round++) {
    const id = game.rounds > 1 ? `${game.id}-r${round}` : game.id;
    const n = (event: string) => rows.find((r) => r.round === round && r.event === event)?.n ?? 0;
    counts.set(id, { oranges: n('orange_appears'), trash: n('trash_appears'), eaten: n('eat'), cleaned: n('clean'), deaths: n('death') });
  }
  return counts;
}

describe.each(Object.keys(STUDIES) as ExportStudy[])('the export of %s', (study) => {
  it('has the database counts for every game, in the 2023-format file and in rounds.csv', () => {
    const dir = join(out, study);
    const events = readCsv(join(dir, `events_${study}.csv.gz`)).rows;
    const rounds = readCsv(join(dir, 'rounds.csv')).rows;
    const games = dbGames(study);
    expect(games).toHaveLength(1);
    for (const game of games) {
      for (const [id, counts] of dbCounts(game)) {
        const mine = events.filter((e) => e.game_id === id);
        const n = (event: string) => mine.filter((e) => e.event === event).length;
        expect({ oranges: n('orange_appears'), trash: n('trash_appears'), eaten: n('eat'), cleaned: n('clean'), deaths: n('death') }).toEqual(counts);
        const row = rounds.find((r) => r.game_id === id)!;
        expect({ trash: Number(row.trash_appeared), cleaned: Number(row.trash_cleaned), oranges: Number(row.oranges_appeared), eaten: Number(row.oranges_eaten) }).toEqual({
          trash: counts.trash,
          cleaned: counts.cleaned,
          oranges: counts.oranges,
          eaten: counts.eaten,
        });
      }
      // The engine's summary counts the same eaten oranges and cleaned trash.
      const total = (k: 'eaten' | 'cleaned') => [...dbCounts(game).values()].reduce((s, c) => s + c[k]!, 0);
      expect(game.summary.players.reduce((s, p) => s + p.eaten, 0)).toBe(total('eaten'));
      expect(game.summary.players.reduce((s, p) => s + p.cleaned, 0)).toBe(total('cleaned'));
    }
  });

  it('has positions 10 a second without gaps for every player, as many as the database', () => {
    const dir = join(out, study);
    const positions = readCsv(join(dir, `positions_${study}.csv.gz`)).rows;
    for (const game of dbGames(study)) {
      const mine = positions.filter((p) => p.game_id === game.id);
      expect(mine.length).toBe(server.deps.db.rows.positions(game.id).length);
      for (let round = 1; round <= game.summary.roundsPlayed; round++) {
        for (const p of game.summary.players) {
          const times = mine.filter((r) => Number(r.round) === round && Number(r.seat) === p.seat).map((r) => Number(r.t));
          expect(times.length).toBeGreaterThan(10);
          const steps = times.slice(1).map((t, i) => Math.round((t - times[i]!) * 1000));
          expect(new Set(steps)).toEqual(new Set([100]));
        }
      }
    }
  });

  it('puts every row of the 2023-format file that has a position on the 10 Hz path', () => {
    const dir = join(out, study);
    const events = readCsv(join(dir, `events_${study}.csv.gz`)).rows;
    const rounds = readCsv(join(dir, 'rounds.csv')).rows;
    const positions = readCsv(join(dir, `positions_${study}.csv.gz`)).rows;
    for (const game of dbGames(study)) {
      const paths = new Map<string, { t: number; x: number; y: number }[]>();
      for (const p of positions) {
        if (p.game_id !== game.id) continue;
        const key = `${p.round}/${p.player_id}`;
        if (!paths.has(key)) paths.set(key, []);
        paths.get(key)!.push({ t: Number(p.t), x: Number(p.x), y: Number(p.y) });
      }
      let checked = 0;
      for (const round of rounds.filter((r) => r.game === game.id)) {
        for (const e of events) {
          if (e.game_id !== round.game_id || !e.player_id || e.x === '') continue;
          const path = paths.get(`${round.round}/${e.player_id}`)!;
          const t = Number(e.t);
          const after = path.findIndex((p) => p.t >= t);
          // From the samples either side, the player can have moved at most speed x time.
          for (const p of [path[after - 1], path[after]]) {
            if (!p) continue;
            const off = Math.hypot(p.x - Number(e.x), p.y - Number(e.y)) - game.speed * Math.abs(p.t - t);
            expect(off, `${e.event} of ${e.player_id} at ${e.t} s in ${round.game_id}`).toBeLessThanOrEqual(rowSlack(game) + 1e-6);
          }
          checked++;
        }
      }
      expect(checked).toBeGreaterThan(20);
    }
  });

  it('saves the settings hash and the code version with every game', () => {
    const dir = join(out, study);
    const games = readCsv(join(dir, 'games.csv')).rows;
    for (const game of dbGames(study)) {
      const row = games.find((g) => g.game_id === game.id)!;
      expect(row.settings_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.settings_hash).toBe(game.settingsHash);
      expect(row.code_version).toMatch(/^\d+\.\d+\.\d+\+[0-9a-f]{8,}$/);
      expect(row.code_version).toBe(game.codeVersion);
      const settings = JSON.parse(readFileSync(join(dir, 'settings', `${row.condition_id}.json`), 'utf8')) as { settingsHash: string };
      expect(settings.settingsHash).toBe(game.settingsHash);
    }
  });

  it('replays exactly', () => {
    const checks = checkGames(server.deps.db.sqlite).filter((c) => c.studyId === study);
    expect(checks.map((c) => [c.ok, c.problems])).toEqual(checks.map(() => [true, []]));
  });

  it.skipIf(!python)('gives river-commons/analysis/common.py the numbers the database holds', () => {
    const text = execFileSync('python3', ['-B', CHECK_SCRIPT, join(out, study), study, ANALYSIS], { encoding: 'utf8' });
    const computed = JSON.parse(text) as Array<{
      game_id: string;
      oranges: number;
      trash: number;
      eaten: number;
      cleaned: number;
      deaths: number;
      tracked: number;
      headcount: number[];
      headcount_positions: number[];
      river_y: number;
      /** common.py's rows' times, its position each second, and the exact one (null when out). */
      players: Array<{ player_id: string; times: number[]; y: number[]; exact: Array<number | null> }>;
    }>;
    const [game] = dbGames(study);
    const expected = new Map(dbGames(study).flatMap((g) => [...dbCounts(g)]));
    expect(computed.map((c) => c.game_id).sort()).toEqual([...expected.keys()].sort());
    for (const c of computed) {
      expect({ oranges: c.oranges, trash: c.trash, eaten: c.eaten, cleaned: c.cleaned, deaths: c.deaths }).toEqual(expected.get(c.game_id));
      // Everyone moved often enough for common.py to follow them (it leaves out a player with
      // fewer than five rows).
      expect(c.tracked).toBe(game!.summary.players.length);
      // People in the river: common.py takes positions from the presses and interpolates between
      // them; the 10 Hz samples are the exact path. Each second, its position for each player is
      // the exact one, give or take what interpolating can be off; so the two counts differ only
      // by players that close to the river's edge. (A mean over a short round moves by a whole
      // person-second for each, so comparing means needed a tolerance that timing could exceed.)
      const slack = rowSlack(game!);
      let nearEdge = 0;
      for (const p of c.players) {
        expect(p.times.every((t, i) => i === 0 || t > p.times[i - 1]!), `${p.player_id}'s rows are in time order`).toBe(true);
        p.y.forEach((y, s) => {
          const exact = p.exact[s];
          expect(exact, `${p.player_id} has an exact position at ${s} s`).not.toBeNull();
          const bound = interpolationBound(p.times, s, game!.speed, slack);
          expect(Math.abs(y - exact!), `common.py's position of ${p.player_id} at ${s} s in ${c.game_id} (exact y ${exact})`).toBeLessThanOrEqual(bound + 1e-6);
          if (y > c.river_y !== exact! > c.river_y) nearEdge++;
        });
      }
      c.headcount.forEach((n, s) => {
        expect(n, `common.py's count at ${s} s is of its positions`).toBe(c.players.filter((p) => p.y[s]! > c.river_y).length);
        expect(c.headcount_positions[s], `the 10 Hz count at ${s} s`).toBe(c.players.filter((p) => p.exact[s]! > c.river_y).length);
      });
      const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / Math.max(1, xs.length);
      console.log(
        `${c.game_id}: people in the river ${mean(c.headcount).toFixed(3)} (common.py) and ${mean(c.headcount_positions).toFixed(3)} (positions), ` +
          `${c.tracked} players tracked; ${nearEdge} player-seconds counted differently, all close enough to the river's edge`,
      );
    }
  });
});
