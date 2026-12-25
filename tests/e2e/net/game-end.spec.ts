// The end of a game through a dropped connection (ROOMS.md "The end"): "A dropped connection that
// reconnects while the room is still open gets end." Two scripted players on net-queue (test-short,
// 30 s) each through their own proxy at 150 +- 50 ms. A third of a second before the end, A's game
// connection is cut and its new connections are refused for 2 s, so A is away for about 3 s (well
// under the 15 s that make an outcome dropped). B gets end and leaves at once, as the scripted
// client does (a person leaves when pressing Continue on the result).
//
// Expected: A's reconnection gets end (the room stays open while a seat may still come back), and
// A's outcome is completed. Found: the room closes as soon as B has left, because only connected
// people keep it open; A's reconnection fails and its join finds the room gone (522), so a browser
// shows "The game could not be reached" instead of the result.
import { expect, test } from '@playwright/test';
import { loadStudy } from '@river/shared/node';
import { Participant, type StudyRules } from './participant.js';
import { ChaosProxy, SPEC_LINK } from './proxy.js';
import { netPort, openDb, startServer, type RunningServer } from './server.js';

const SERVER_PORT = netPort(0);
const PROXY_A = netPort(1);
const PROXY_B = netPort(2);
const STUDY = 'net-queue';

let server: RunningServer;
let proxyA: ChaosProxy;
let proxyB: ChaosProxy;
let rules: StudyRules;

test.beforeAll(async () => {
  server = await startServer({ port: SERVER_PORT });
  proxyA = new ChaosProxy(PROXY_A, { host: '127.0.0.1', port: SERVER_PORT }, SPEC_LINK);
  proxyB = new ChaosProxy(PROXY_B, { host: '127.0.0.1', port: SERVER_PORT }, SPEC_LINK);
  await proxyA.start();
  await proxyB.start();
  const loaded = loadStudy(STUDY, server.configDir);
  const condition = [...loaded.conditions.values()][0]!;
  rules = { study: loaded.study, rules: { settings: condition.settings, map: condition.map } };
});

test.afterAll(async () => {
  await proxyA?.stop();
  await proxyB?.stop();
  const code = await server?.stop();
  expect(server.problems().map((l) => l.text)).toEqual([]);
  expect(code).toBe(0);
});

test('a player whose connection drops just before the end still gets the end', async () => {
  const a = new Participant(proxyA.url, STUDY, rules, { name: 'A', pressEvery: { min: 200, max: 500 } });
  const b = new Participant(proxyB.url, STUDY, rules, { name: 'B', pressEvery: { min: 200, max: 500 } });
  const { settings } = rules.rules;
  const endTick = (settings.rounds.countdownSeconds + settings.rounds.durationSeconds) * settings.tickRate;
  let cutAt: number | null = null;
  const watch = setInterval(() => {
    const last = a.trace.game.stateLog.at(-1);
    if (cutAt === null && last && last.tick >= endTick - 10) {
      cutAt = Date.now();
      proxyA.refuse(2000);
      proxyA.cut((c) => c.ws, 'just before the end');
    }
  }, 5);
  const [va, vb] = await Promise.all([a.run(), b.run()]);
  clearInterval(watch);
  expect(cutAt, 'the cut happened').not.toBeNull();

  const db = openDb(server.dataDir);
  const outcome = (id: string | null) => (db.prepare('SELECT outcome FROM sessions WHERE id = ?').get(id) as { outcome: string }).outcome;
  const outcomes = { A: outcome(a.trace.sessionId), B: outcome(b.trace.sessionId) };
  db.close();
  test.info().annotations.push({
    type: 'A after the cut',
    description: JSON.stringify({ drops: a.trace.game.drops, leaves: a.trace.game.leaves, joinErrors: a.trace.game.joinErrors, gone: a.trace.game.gone, end: a.trace.game.end }),
  });

  expect(va.step).toBe('done');
  expect(vb.step).toBe('done');
  expect(outcomes).toEqual({ A: 'completed', B: 'completed' });
  expect(b.trace.game.end?.reason).toBe('time');
  // The finding: A never got end; its rejoin found the room gone.
  expect.soft(a.trace.game.gone, 'A found the room gone').toBe(0);
  expect(a.trace.game.end, 'A got the end of the game after reconnecting').not.toBeNull();
});
