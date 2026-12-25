// Crash safety (SPEC 9 and 12). The server runs from the source in a child process (tsx), so it
// can be stopped for real; the players are SDK clients.
// - Killed with SIGKILL in the middle of a game: the rows written stop at most about a second
//   before the kill, and the next start on the same data marks the game interrupted (crash),
//   saves the results its stored rows replay to (so the bonus file pays them), dates its end by
//   its last row, gives its sessions the study's onInterrupted outcome and writes the archive
//   bundle; every stored row still replays exactly.
// - Stopped with SIGTERM while a game runs longer than the drain allows: the game is interrupted
//   with its results, every row is written, and the bundle is there before the process exits.
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { ColyseusSDK } from '@colyseus/sdk';
import { ROOMS, type GameSnapshot, type GameTicket, type SessionView } from '@river/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { checkGame } from '../../src/cli/replay.js';
import { exportStudy } from '../../src/export/index.js';
import { DESKTOP, freshId, newTab } from '../helpers/participants.js';
import { TEST_ADMIN_TOKEN, type TestDirs } from '../helpers/server.js';
import { ApiClient } from '../helpers/sessions.js';
import { eventually, watch, within, type Joined } from '../rooms/helpers.js';
import { integrityDirs, integrityPort, quickStudy } from './helpers.js';

const PORT = integrityPort('crash');
const URL = `http://localhost:${PORT}`;
const SERVER_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const STUDY = 'i-crash';
const TICK_RATE = 30;
/** The writer flushes once a second; allow a little more for a busy machine. */
const MOST_LOST_SECONDS = 1.5;
const TEST_MS = 180_000;

interface Child {
  process: ChildProcess;
  output: string[];
  exited: Promise<number | null>;
}

/** Starts the server from the source on the test's port and waits until it answers. */
async function startChild(dirs: TestDirs, env: Record<string, string> = {}): Promise<Child> {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: SERVER_DIR,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(PORT),
      DATA_DIR: dirs.data,
      CONFIG_DIR: dirs.config,
      CLIENT_DIR: dirs.client,
      ADMIN_TOKEN: TEST_ADMIN_TOKEN,
      BACKUP_MINUTES: '0',
      DRAIN_SECONDS: '0',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const output: string[] = [];
  child.stdout!.on('data', (chunk: Buffer) => output.push(chunk.toString()));
  child.stderr!.on('data', (chunk: Buffer) => output.push(chunk.toString()));
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
  let gone = false;
  void exited.then(() => (gone = true));
  for (const until = Date.now() + 60_000; ; ) {
    if (gone) throw new Error(`The server stopped while starting:\n${output.join('')}`);
    if (await fetch(`${URL}/api/health`).then((r) => r.ok, () => false)) break;
    if (Date.now() > until) throw new Error(`The server did not answer within 60 s:\n${output.join('')}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return { process: child, output, exited };
}

const prolificQuery = () => `?PROLIFIC_PID=${freshId()}&STUDY_ID=${freshId()}&SESSION_ID=${freshId()}`;

interface Person {
  token: string;
  tab: string;
  sessionId: string;
}

/** Two people open the link, wait, confirm the ready check and join their game. */
async function twoPlaying(api: ApiClient, sdk: ColyseusSDK): Promise<{ people: Person[]; games: Joined[]; gameId: string }> {
  const people = await Promise.all(
    [0, 1].map(async () => {
      const tab = newTab();
      const opened = await api.open({ study: STUDY, query: prolificQuery(), device: DESKTOP, tab });
      expect(opened.status).toBe(201);
      return { token: opened.body.token, tab, sessionId: opened.body.session.sessionId };
    }),
  );
  const queues = await Promise.all(people.map(async (p) => watch(await sdk.joinOrCreate(ROOMS.queue, { token: p.token, tab: p.tab }))));
  await Promise.all(queues.map((q) => q.inbox.first('ready_check')));
  for (const q of queues) q.room.send('ready', {});
  const tickets = await Promise.all(queues.map((q) => q.inbox.first<GameTicket>('seated')));
  await Promise.all(queues.map((q) => q.room.leave()));
  const games = await Promise.all(people.map(async (p, i) => watch(await sdk.joinById(tickets[i]!.roomId, { token: p.token, tab: p.tab }))));
  await games[0]!.inbox.first<GameSnapshot>('state', (s) => s.phase === 'playing');
  return { people, games, gameId: tickets[0]!.gameId };
}

/** Both press keys for about `ms`. */
async function play(games: readonly Joined[], ms: number): Promise<void> {
  const dirs = ['up', 'left', 'down', 'right'] as const;
  let seq = 0;
  for (const until = Date.now() + ms; Date.now() < until; ) {
    seq += 1;
    for (const g of games) g.room.send('dir', { seq, dir: dirs[seq % 4]! });
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

function lastStoredTick(db: Database.Database, gameId: string): number {
  return db
    .prepare<[string, string], number>('SELECT MAX(tick) FROM (SELECT tick FROM events WHERE game_id = ? UNION ALL SELECT tick FROM positions WHERE game_id = ?)')
    .pluck()
    .get(gameId, gameId)!;
}

let dirs: TestDirs | undefined;
let child: Child | undefined;
afterEach(async () => {
  if (child && child.process.exitCode === null) {
    child.process.kill('SIGKILL');
    await child.exited;
  }
  for (const dir of Object.values(dirs ?? {})) rmSync(dir, { recursive: true, force: true });
});

describe('a server killed in the middle of a game', () => {
  it(
    'loses at most about a second of rows, and the next start marks the game interrupted and moves everyone on',
    async () => {
      dirs = integrityDirs({ [STUDY]: quickStudy('integ-crash', { onInterrupted: 'dropped' }) });
      child = await startChild(dirs);
      const api = new ApiClient(URL);
      const { people, games, gameId } = await twoPlaying(api, new ColyseusSDK(URL));

      // A few seconds of play, then the kill, at a moment anywhere between two of the writer's
      // once-a-second flushes.
      await play(games, 5000 + Math.random() * 1000);
      for (const g of games) g.room.reconnection.enabled = false;
      const seen = Math.max(...games.map((g) => g.inbox.last<GameSnapshot>('state')!.tick));
      const killedAt = Date.now();
      child.process.kill('SIGKILL');
      await within(child.exited, 'The kill');

      // What the database holds: rows up to at most about a second before the kill.
      const file = join(dirs.data, 'river.sqlite');
      const db = new Database(file, { readonly: true });
      const game = db.prepare<[string], { status: string; created_at: number }>('SELECT status, created_at FROM games WHERE id = ?').get(gameId)!;
      const lastTick = lastStoredTick(db, gameId);
      db.close();
      expect(game.status).toBe('running');
      // The engine's tick at the kill is at least the last one a client saw; the clock says about how far it was.
      const tickAtKill = Math.max(seen, Math.floor(((killedAt - game.created_at) / 1000) * TICK_RATE));
      const lostSeconds = (tickAtKill - lastTick) / TICK_RATE;
      console.log(`kill: last tick a client saw ${seen}, tick at the kill about ${tickAtKill}, last tick stored ${lastTick}: ${lostSeconds.toFixed(2)} s of rows lost`);
      expect(lastTick).toBeGreaterThan(TICK_RATE * 3);
      expect(lostSeconds).toBeLessThanOrEqual(MOST_LOST_SECONDS);

      // The next start, on the same data.
      child = await startChild(dirs);
      const after = new Database(file, { readonly: true });
      try {
        const row = after
          .prepare<[string], { status: string; end_reason: string; interrupt_reason: string; summary_json: string | null; ended_at: number }>(
            'SELECT status, end_reason, interrupt_reason, summary_json, ended_at FROM games WHERE id = ?',
          )
          .get(gameId)!;
        expect(row).toMatchObject({ status: 'interrupted', end_reason: 'interrupted', interrupt_reason: 'crash' });
        // The results the stored rows add up to, replayed from the stored inputs.
        expect(row.summary_json).not.toBeNull();
        const players = after.prepare<[string], { total: number | null; eaten: number | null }>('SELECT total, eaten FROM players WHERE game_id = ? ORDER BY seat').all(gameId);
        expect(players.every((p) => p.total !== null && p.eaten !== null)).toBe(true);
        // It ended when its last row was written, not when the server started again.
        expect(row.ended_at).toBeLessThanOrEqual(killedAt);
        expect(row.ended_at).toBeGreaterThan(killedAt - (MOST_LOST_SECONDS + 1) * 1000);
        const sessions = after.prepare<[string], { step: string; outcome: string; ended_at: number }>('SELECT step, outcome, ended_at FROM sessions WHERE game_id = ?').all(gameId);
        expect(sessions).toEqual([
          { step: 'done', outcome: 'interrupted', ended_at: row.ended_at },
          { step: 'done', outcome: 'interrupted', ended_at: row.ended_at },
        ]);
        // The bundle is written soon after the start, with every row the database kept.
        await eventually(() => after.prepare<[string], number>('SELECT COUNT(*) FROM archives WHERE game_id = ?').pluck().get(gameId) === 1);
        const check = checkGame(after, gameId, dirs.data);
        expect({ missing: check.missing, problems: check.problems }).toEqual({ missing: [], problems: [] });
        expect(check.ok).toBe(true);
        expect(check.last).toMatchObject({ round: 1, tick: lastTick });

        // The Prolific bonus file pays them for what they earned.
        const out = join(dirs.data, 'export-after-crash');
        await exportStudy(after, STUDY, out, { includePrivate: true });
        const bonus = readFileSync(join(out, 'private', 'prolific_bonus.csv'), 'utf8').split('\n').filter((line) => line !== '');
        const earned = players.filter((p) => p.total! > 0).length;
        expect(bonus).toHaveLength(earned);
      } finally {
        after.close();
      }

      // Each person sees the done screen with the study's onInterrupted code (dropped here).
      for (const p of people) {
        const view = await api.view(p.token, p.tab);
        expect(view.status).toBe(200);
        const done = view.body as Extract<SessionView, { step: 'done' }>;
        expect(done.step).toBe('done');
        expect(done.finish).toMatchObject({ outcome: 'interrupted', shownAs: 'dropped', code: 'IDROP', title: 'The game had to stop' });
      }
      for (const g of games) await g.room.leave().catch(() => undefined);
    },
    TEST_MS,
  );
});

describe('a server stopped while a game runs longer than the drain allows', () => {
  it(
    'interrupts the game with its results, writes every row and the bundle, then exits',
    async () => {
      dirs = integrityDirs({ [STUDY]: quickStudy('integ-crash') });
      child = await startChild(dirs, { DRAIN_SECONDS: '2' });
      const api = new ApiClient(URL);
      const { people, games, gameId } = await twoPlaying(api, new ColyseusSDK(URL));
      await play(games, 3000);
      const notices = games.map((g) => g.inbox.first('notice', (n) => n.kind === 'interrupted'));
      const seenBefore = Math.max(...games.map((g) => g.inbox.last<GameSnapshot>('state')!.tick));
      child.process.kill('SIGTERM');
      await within(Promise.all(notices), 'The interrupted notice');
      const seenLast = Math.max(...games.map((g) => g.inbox.last<GameSnapshot>('state')!.tick));
      for (const g of games) g.room.reconnection.enabled = false;
      expect(await within(child.exited, 'The exit')).toBe(0);

      const db = new Database(join(dirs.data, 'river.sqlite'), { readonly: true });
      try {
        const row = db
          .prepare<[string], { status: string; end_reason: string; summary_json: string | null }>('SELECT status, end_reason, summary_json FROM games WHERE id = ?')
          .get(gameId)!;
        expect(row).toMatchObject({ status: 'interrupted', end_reason: 'interrupted' });
        expect(row.summary_json).not.toBeNull();
        // The game ran on through the drain, and its rows reach the last tick a client saw (a tick
        // with no event between two position samples leaves no row: samples come every 3 ticks).
        const lastTick = lastStoredTick(db, gameId);
        expect(lastTick).toBeGreaterThanOrEqual(seenLast - (TICK_RATE / 10 - 1));
        expect(lastTick).toBeGreaterThan(seenBefore);
        const sessions = db.prepare<[string], { step: string; outcome: string }>('SELECT step, outcome FROM sessions WHERE game_id = ?').all(gameId);
        expect(sessions.map((s) => s.outcome)).toEqual(['interrupted', 'interrupted']);
        expect(db.prepare<[string], number>('SELECT COUNT(*) FROM archives WHERE game_id = ?').pluck().get(gameId)).toBe(1);
        const check = checkGame(db, gameId, dirs.data);
        expect({ missing: check.missing, problems: check.problems }).toEqual({ missing: [], problems: [] });
      } finally {
        db.close();
      }

      // The next start finds nothing to recover, and the done screen shows the onInterrupted code.
      child = await startChild(dirs);
      for (const p of people) {
        const done = (await api.view(p.token, p.tab)).body as Extract<SessionView, { step: 'done' }>;
        expect(done.finish).toMatchObject({ outcome: 'interrupted', shownAs: 'completed', code: 'IDONE' });
      }
      expect(child.output.join('')).not.toMatch(/Recovered from an unfinished run/);
    },
    TEST_MS,
  );
});
