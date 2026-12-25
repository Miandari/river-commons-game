// The waiting room through a bad network (SPEC 9 "Waiting", SPEC 13 "Network"), with scripted
// clients through the chaos proxy at 150 +- 50 ms each way, on net-queue (a session starts at the
// waiting step; two seats; 10 s ready checks):
//
// - the place in line (the arrival time) is kept through a cut the SDK reconnects from, and through
//   a longer loss after which the browser joins again with a new connection; the waited time keeps
//   counting from the first arrival;
// - a ready check survives a stall of 2.5 s that holds the confirmation, and one of 3 s that holds
//   the ready check itself;
// - a confirmation lost in a cut: after the reconnection the server says the participant has not
//   confirmed (so a client that confirms again gets seated).
import { expect, test } from '@playwright/test';
import { loadStudy } from '@river/shared/node';
import type { AdminOverview, ReadyCheck } from '@river/shared';
import { Participant, type StudyRules } from './participant.js';
import { ChaosProxy, SPEC_LINK } from './proxy.js';
import { admin, netPort, openDb, startServer, type RunningServer } from './server.js';

const SERVER_PORT = netPort(2);
const PROXY_PORT = netPort(3);
const STUDY = 'net-queue';

let server: RunningServer;
let proxy: ChaosProxy;
let rules: StudyRules;

test.beforeAll(async () => {
  server = await startServer({ port: SERVER_PORT });
  proxy = new ChaosProxy(PROXY_PORT, { host: '127.0.0.1', port: SERVER_PORT }, SPEC_LINK);
  await proxy.start();
  const loaded = loadStudy(STUDY, server.configDir);
  const condition = [...loaded.conditions.values()][0]!;
  rules = { study: loaded.study, rules: { settings: condition.settings, map: condition.map } };
});

test.afterAll(async () => {
  await proxy?.stop();
  const code = await server?.stop();
  expect(server.problems().map((l) => l.text)).toEqual([]);
  expect(code).toBe(0);
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function person(name: string): Participant {
  // Each test seats its own pair; they stop at the game step (the game itself is another file's).
  return new Participant(proxy.url, STUDY, rules, { name, pressEvery: { min: 200, max: 400 }, stopAt: 'game' });
}

async function until<T>(what: string, check: () => T | null | undefined | false | Promise<T | null | undefined | false>, ms = 30_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await sleep(20);
  }
}

async function member(sessionId: string) {
  const overview = await admin<AdminOverview>(server.url, '/api/admin/overview');
  return overview.queues.flatMap((q) => q.members).find((m) => m.sessionId === sessionId) ?? null;
}

test('the place in line is kept through a cut and through a new connection', async () => {
  const a = person('A');
  const running = a.run();
  const firstStatus = await until('A in the queue', () => a.trace.queue.statuses[0]);
  const sessionId = a.trace.sessionId!;
  const before = await until('A in the admin queue', () => member(sessionId).then((m) => m?.connected && m));
  const arrivedAt = before.arrivedAt;
  // The SDK reconnects by itself only a room joined at least 5 s ago (its minUptime).
  await sleep(5500);

  // A cut the SDK reconnects from by itself.
  const queueSocket = a.queueConnection!;
  expect(proxy.cut((c) => c.sessionId === queueSocket, 'queue cut')).toBe(1);
  await until('A reconnected', () => a.trace.queue.reconnects >= 1);
  const statusesAfterCut = a.trace.queue.statuses.length;
  const afterCut = await until('a status after the reconnection', () => a.trace.queue.statuses[statusesAfterCut]);
  // The admin view of the queues is published once a second.
  const m1 = await until('A connected again in the admin queue', () => member(sessionId).then((m) => m?.connected && m), 5000);
  expect(m1.arrivedAt).toBe(arrivedAt);
  expect(afterCut.status.waitedSeconds).toBeGreaterThanOrEqual(Math.floor((afterCut.at - firstStatus.at) / 1000) + firstStatus.status.waitedSeconds - 1);

  // A loss the SDK does not get back from: 3 s away, then a new connection with the token.
  const id = a.loseQueueFor(3000)!;
  proxy.cut((c) => c.sessionId === id, 'queue loss');
  await until('A gone from the room', () => a.trace.queue.leaves.length >= 1);
  const away = await until('A shown as not connected', () => member(sessionId).then((m) => m && !m.connected && m));
  expect(away.arrivedAt).toBe(arrivedAt);
  await until('A joined again', () => a.trace.queue.joins >= 2 && a.queueConnection);
  const statusesAfterRejoin = a.trace.queue.statuses.length;
  const afterRejoin = await until('a status after the new join', () => a.trace.queue.statuses[statusesAfterRejoin]);
  const m2 = await until('A connected again', () => member(sessionId).then((m) => m?.connected && m));
  expect(m2.arrivedAt).toBe(arrivedAt);
  expect(afterRejoin.status.waitedSeconds).toBeGreaterThanOrEqual(Math.floor((afterRejoin.at - firstStatus.at) / 1000) + firstStatus.status.waitedSeconds - 1);

  // A is still first: a newcomer makes a pair with A.
  const b = person('B');
  const runB = b.run();
  const [va, vb] = await Promise.all([running, runB]);
  expect(va.step).toBe('game');
  expect(vb.step).toBe('game');
  expect(a.trace.queue.seated?.gameId).toBe(b.trace.queue.seated?.gameId);

  const db = openDb(server.dataDir);
  const row = db.prepare('SELECT queue_arrived_at AS at FROM sessions WHERE id = ?').get(sessionId) as { at: number };
  db.close();
  expect(row.at).toBe(arrivedAt);
});

test('a ready check survives a 2.5 s stall that holds the confirmation', async () => {
  const a = person('A');
  const b = person('B');
  let stalledAt = 0;
  a.onReadyCheck = (check, connection) => {
    if (stalledAt || check.youConfirmed) return;
    // 'ready' was just sent and is in the proxy: hold everything A sends for 2.5 s.
    stalledAt = Date.now();
    proxy.stall(2500, (c) => c.sessionId === connection, 'up');
  };
  const [va, vb] = await Promise.all([a.run(), b.run()]);
  expect(stalledAt).toBeGreaterThan(0);
  expect(va.step).toBe('game');
  expect(vb.step).toBe('game');
  expect(a.trace.queue.missed + b.trace.queue.missed).toBe(0);
  expect(a.trace.queue.seated!.gameId).toBe(b.trace.queue.seated!.gameId);
  // The game could only start once the held confirmation arrived.
  const seatedAt = a.trace.steps.find((s) => s.step === 'game')!.at;
  expect(seatedAt - stalledAt).toBeGreaterThan(2400);
});

test('a ready check survives a 3.5 s stall that holds the ready check itself', async () => {
  const a = person('A');
  const b = person('B');
  const runA = a.run();
  await until('A in the queue', () => a.trace.queue.statuses[0]);
  const runB = b.run();
  // B is joining the queue room (a matchmaking request and a WebSocket away, more than 300 ms):
  // from now on, everything A receives is held for 3.5 s, its ready check included.
  await until('B joining the queue', () => b.trace.queue.joins >= 1);
  const stalledAt = Date.now();
  expect(proxy.stall(3500, (c) => c.sessionId === a.queueConnection, 'down')).toBe(1);
  let checkEndsAt: number | null = null;
  void until('the ready check in the admin queue', () =>
    admin<AdminOverview>(server.url, '/api/admin/overview').then((o) => o.queues.find((q) => q.readyCheck)?.readyCheck ?? null),
  ).then((check) => (checkEndsAt = check.endsAt));
  const [va, vb] = await Promise.all([runA, runB]);
  expect(va.step).toBe('game');
  expect(vb.step).toBe('game');
  expect(a.trace.queue.missed + b.trace.queue.missed).toBe(0);
  const first = a.trace.queue.readyChecks[0]!;
  expect(first.at - stalledAt).toBeGreaterThan(3000);
  // What A was told against the time that was really left (for the report).
  const realLeft = checkEndsAt ? (checkEndsAt - first.at) / 1000 : null;
  test.info().annotations.push({
    type: 'ready check held by a stall',
    description: `A got its first ready check ${Math.round(first.at - stalledAt)} ms after the stall began; it said ${first.check.secondsLeft} s left, ${realLeft === null ? '?' : realLeft.toFixed(1)} s were left`,
  });
});

test('a confirmation lost in a cut: after reconnecting, the server says it was not confirmed', async () => {
  const a = person('A');
  const b = person('B');
  let cut = false;
  const afterCut: ReadyCheck[] = [];
  a.onReadyCheck = (check, connection) => {
    if (cut) {
      afterCut.push(check);
      return;
    }
    if (check.youConfirmed) return;
    // 'ready' is in the proxy, 100 to 200 ms from the server: the cut loses it.
    cut = true;
    proxy.cut((c) => c.sessionId === connection, 'lose the confirmation');
  };
  const [va, vb] = await Promise.all([a.run(), b.run()]);
  expect(cut).toBe(true);
  expect(afterCut.length).toBeGreaterThan(0);
  // The first word after the reconnection: not confirmed. The scripted client confirms again.
  expect(afterCut[0]!.youConfirmed).toBe(false);
  expect(a.trace.queue.readySent).toBeGreaterThanOrEqual(2);
  expect(va.step).toBe('game');
  expect(vb.step).toBe('game');
});
