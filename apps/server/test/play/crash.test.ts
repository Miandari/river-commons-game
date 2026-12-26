// A play site killed with SIGKILL during a solo game and a friends' game (docs/PLAY.md section 5):
// the next start recovers both games as interrupted, releases a play session that was waiting for
// a launch, and rebuilds each result from the database, without names. The server runs from the
// source in a child process so it can be killed for real.
import { spawn, type ChildProcess } from 'node:child_process';
import { rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { ColyseusSDK } from '@colyseus/sdk';
import type { ColyseusTestServer } from '@colyseus/testing';
import type { GameSnapshot, LobbyStarted, LobbyView } from '@river/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { TEST_ADMIN_TOKEN } from '../helpers/server.js';
import { playDirs, PlayBrowser } from './helpers.js';

/** The play tests' own port (2680 to 2689 belong to them). */
const PORT = Number(process.env.PLAY_PORT_BASE ?? 2680);
const URL = `http://127.0.0.1:${PORT}`;
const SERVER_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const dirs = playDirs();
let child: ChildProcess | null = null;

afterAll(async () => {
  if (child && child.exitCode === null) {
    child.kill('SIGKILL');
    await new Promise((resolve) => child!.once('exit', resolve));
  }
  for (const dir of Object.values(dirs)) rmSync(dir, { recursive: true, force: true });
});

async function start(): Promise<{ process: ChildProcess; output: string[] }> {
  const proc = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: SERVER_DIR,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      SITE: 'play',
      PORT: String(PORT),
      DATA_DIR: dirs.data,
      CONFIG_DIR: dirs.config,
      CLIENT_DIR: dirs.client,
      ADMIN_TOKEN: TEST_ADMIN_TOKEN,
      DRAIN_SECONDS: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const output: string[] = [];
  proc.stdout!.on('data', (chunk: Buffer) => output.push(chunk.toString()));
  proc.stderr!.on('data', (chunk: Buffer) => output.push(chunk.toString()));
  for (const until = Date.now() + 60_000; ; ) {
    if (proc.exitCode !== null) throw new Error(`The play site stopped while starting:\n${output.join('')}`);
    if (await fetch(`${URL}/api/health`).then((r) => r.ok, () => false)) break;
    if (Date.now() > until) throw new Error(`The play site did not answer within 60 s:\n${output.join('')}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  child = proc;
  return { process: proc, output };
}

describe('a play site killed mid-game', () => {
  it('recovers the games as interrupted, releases waiting play sessions, and rebuilds results without names', async () => {
    const first = await start();
    const sdk = new ColyseusSDK(URL);
    const site = { url: URL, colyseus: { sdk } as unknown as ColyseusTestServer };

    const solo = new PlayBrowser(site);
    await solo.visit();
    const soloPlace = (await solo.solo('eaters', 'long')).body.place;
    const soloGame = await solo.game(soloPlace);
    await soloGame.inbox.first<GameSnapshot>('state', (s) => s.phase === 'playing');

    const kim = new PlayBrowser(site);
    await kim.visit();
    const made = (await kim.create({ size: 2, rules: 'long', fill: null })).body.place;
    const code = made.at === 'lobby' ? made.code : '';
    const kimLobby = await kim.lobby();
    kimLobby.room.send('name', { name: 'Kim' });
    const sam = new PlayBrowser(site);
    await sam.visit();
    await sam.join(code, 'Sam');
    const samLobby = await sam.lobby();
    samLobby.room.send('ready', { ready: true });
    await kimLobby.inbox.first<LobbyView>('lobby', (v) => v.canStart && v.places.length === 2);
    kimLobby.room.send('start', {});
    const started = await kimLobby.inbox.first<LobbyStarted>('started');
    const friendsGame = await kim.game({ at: 'game', mode: 'friends', ...started });
    await friendsGame.inbox.first<GameSnapshot>('state', (s) => s.phase === 'playing');
    // A second of play, so that the writers have flushed some rows.
    await new Promise((resolve) => setTimeout(resolve, 2500));

    first.process.kill('SIGKILL');
    await new Promise((resolve) => first.process.once('exit', resolve));

    // As a crash between a session and its launch would leave it: a play session still waiting.
    const file = join(dirs.data, 'river.sqlite');
    const write = new Database(file);
    write
      .prepare(
        `INSERT INTO sessions (id, study_id, platform, participant_id, platform_ids_json, condition_id, step, step_at, tab, device_json, device_problems_json, queue_arrived_at, created_at, updated_at)
         VALUES ('s-00000000000000aa', 'play', 'play', 's-00000000000000aa', '{}', 'play-long', 'waiting', 1, 'tab-x', '{}', '[]', 1, 1, 1)`,
      )
      .run();
    write.close();

    const second = await start();
    const read = new Database(file, { readonly: true });
    try {
      const games = read.prepare("SELECT id, status, interrupt_reason FROM games WHERE study_id = 'play' ORDER BY id").all();
      expect(games).toEqual([
        { id: expect.any(String), status: 'interrupted', interrupt_reason: 'crash' },
        { id: expect.any(String), status: 'interrupted', interrupt_reason: 'crash' },
      ]);
      expect(read.prepare("SELECT step, outcome, outcome_reason FROM sessions WHERE id = 's-00000000000000aa'").get()).toEqual({ step: 'done', outcome: 'no_group', outcome_reason: 'released' });
      expect(read.prepare("SELECT COUNT(*) FROM sessions WHERE study_id = 'play' AND outcome = 'interrupted'").pluck().get()).toBe(3);
    } finally {
      read.close();
    }
    expect(second.output.join('')).toContain('Released 1 play session(s) whose game never started');

    const soloBack = await solo.visit();
    expect(soloBack.body.place).toMatchObject({ at: 'result', again: { preset: 'eaters', rules: 'long' }, result: { mode: 'solo', endReason: 'interrupted', you: 1 } });
    const kimBack = await kim.visit();
    expect(kimBack.body.place).toMatchObject({ at: 'home', lastResult: { mode: 'friends', you: 1, endReason: 'interrupted' } });
    if (kimBack.body.place.at !== 'home') throw new Error('not home');
    expect(kimBack.body.place.lastResult!.players.map((p) => p.name)).toEqual([null, null]);
    // The lobby is gone with the old process.
    expect((await sam.join(code)).body).toMatchObject({ error: 'no_lobby' });

    second.process.kill('SIGTERM');
    expect(await new Promise((resolve) => second.process.once('exit', resolve))).toBe(0);
  }, 180_000);
});
