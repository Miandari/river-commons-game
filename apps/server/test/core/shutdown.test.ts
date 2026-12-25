import { spawn } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { createGame, seatsFor, step } from '@river/engine';
import { describe, expect, it } from 'vitest';
import { workspaceRoot } from '../../src/config/env.js';
import { Db } from '../../src/db/index.js';
import { makeConfigDir, tempDir } from '../helpers/config.js';
import { makeClientDir, startTestServer, TEST_HOST } from '../helpers/server.js';
import { httpParticipant } from '../helpers/sessions.js';

const SERVER_DIR = join(workspaceRoot(process.cwd()), 'apps', 'server');

describe('starting the server', () => {
  it('says plainly when the port is taken', async () => {
    // Held on 127.0.0.1 alone, where test servers listen. On macOS a server on every address could
    // share this port, and the tests' requests to 127.0.0.1 would then reach the other program.
    const blocker = createNetServer().listen(0, TEST_HOST);
    await new Promise((resolve) => blocker.once('listening', resolve));
    const port = String((blocker.address() as AddressInfo).port);
    try {
      await expect(startTestServer({ env: { PORT: port } })).rejects.toThrow(`Port ${port} is already in use. Stop the other server or set PORT to another port.`);
    } finally {
      blocker.close();
    }
  });

  it('listens on the host it is given, and on every address without one', async () => {
    const local = await startTestServer();
    try {
      expect(local.server.httpServer.address()).toMatchObject({ address: '127.0.0.1', port: local.server.port });
      expect(local.url).toBe(`http://127.0.0.1:${local.server.port}`);
    } finally {
      await local.stop();
    }
    const everywhere = await startTestServer({ host: undefined });
    try {
      expect(['::', '0.0.0.0']).toContain((everywhere.server.httpServer.address() as AddressInfo).address);
      expect(everywhere.url).toBe(`http://127.0.0.1:${everywhere.server.port}`);
    } finally {
      await everywhere.stop();
    }
  });
});

describe('stopping the server', () => {
  it('turns new participants away, flushes every writer and closes the database', async () => {
    const test = await startTestServer();
    const { deps } = test;
    const p = await httpParticipant(test, 't-quick');
    const { settings, map } = deps.catalog.rules('t-quick', 'test-short');
    const gameId = deps.db.games.create({ studyId: 't-quick', conditionId: 'test-short', roomId: 'r', settings, map, seed: 5, at: deps.now() }, [
      { seat: 1, sessionId: p.sessionId, isBot: false, policy: null, letter: 'A' },
    ]);
    const state = createGame(settings, map, seatsFor(settings, 1), 5, { gameId });
    const writer = deps.writers.open(gameId);
    for (let i = 0; i < 20; i++) writer.add(step(state, []));
    const pending = writer.pending;
    expect(pending).toBeGreaterThan(0);

    const stopping = test.server.stop();
    expect(test.server.stop()).toBe(stopping);
    expect(deps.sessions.isAccepting).toBe(false);
    await stopping;
    expect(deps.db.open).toBe(false);
    expect(test.log.at(-1)).toEqual({ level: 'info', message: 'Stopped' });

    const db = Db.open(deps.env.dbFile);
    expect(db.rows.count(gameId)).toBe(pending);
    db.close();
    for (const dir of Object.values(test.dirs)) rmSync(dir, { recursive: true, force: true });
  });
});

/** The server as its own process (node with tsx), with its output and its exit. */
function spawnServer(env: Record<string, string>) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], { cwd: SERVER_DIR, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  const waiting: Array<{ text: string; resolve: () => void }> = [];
  const take = (chunk: Buffer) => {
    out += chunk.toString();
    for (const w of waiting.filter((w) => out.includes(w.text))) w.resolve();
  };
  child.stdout.on('data', take);
  child.stderr.on('data', take);
  const exit = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
  return {
    child,
    output: () => out,
    exit,
    /** Resolves once the output holds `text`. */
    waitFor: (text: string) => new Promise<void>((resolve) => (out.includes(text) ? resolve() : waiting.push({ text, resolve }))),
  };
}

describe('the server process', () => {
  it('stops in order on SIGTERM and exits with 0', async () => {
    const dirs = { config: makeConfigDir(), data: tempDir('data'), client: makeClientDir() };
    try {
      const server = spawnServer({ PORT: '0', DATA_DIR: dirs.data, CONFIG_DIR: dirs.config, CLIENT_DIR: dirs.client, DRAIN_SECONDS: '1', NODE_ENV: 'test' });
      await server.waitFor('Admin token for this run');
      expect(server.output()).toMatch(/listening on port \d+/);
      expect(server.output()).toContain('Study link for t-prolific: http://localhost:');
      server.child.kill('SIGTERM');
      expect(await server.exit).toBe(0);
      expect(server.output()).toContain('SIGTERM: shutting down');
      expect(server.output()).toContain('running games may finish for up to 1 seconds');
      expect(server.output().trimEnd().endsWith('Stopped')).toBe(true);
    } finally {
      for (const dir of Object.values(dirs)) rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses to start with a wrong environment variable, saying which', async () => {
    const server = spawnServer({ PORT: 'eighty', NODE_ENV: 'test' });
    expect(await server.exit).toBe(1);
    expect(server.output()).toContain('The server cannot start because of these environment variables:\n  - PORT: must be a whole number of the port');
  });

  it('refuses to start with config files that have problems, listing them', async () => {
    const config = makeConfigDir();
    const data = tempDir('data');
    try {
      writeFileSync(join(config, 'conditions', 'broken.yaml'), 'group: { size: zero }\n');
      const server = spawnServer({ PORT: '0', CONFIG_DIR: config, DATA_DIR: data, NODE_ENV: 'test' });
      expect(await server.exit).toBe(1);
      expect(server.output()).toContain('The server cannot start because the config files have problems.');
      expect(server.output()).toContain('conditions/broken.yaml: group.size');
    } finally {
      rmSync(config, { recursive: true, force: true });
      rmSync(data, { recursive: true, force: true });
    }
  });
});
