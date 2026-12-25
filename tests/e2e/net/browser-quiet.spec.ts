// A link that goes quiet without closing (a laptop asleep, Wi-Fi that passes nothing), in real
// browsers, each through its own proxy at 150 +- 50 ms (net-queue: the waiting room at once, then
// the 30 s test-short game), with the debug hook. While quiet nothing passes either way and no
// close gets through, so the browser and the server each find out only by their own checks. Then
// the link comes back, and either delivers everything it held, closes included, or resets every
// connection it held (proxy.ts, Release). Each test runs with both.
//
// These cover the client's watch for silent links (R10: apps/client/src/net/liveness.ts and its
// use in net/queue.ts and game/connection.ts). Without it a quiet link was noticed only by the
// browser's own TCP timeout, about 45 s in Chrome and minutes in Firefox, and they failed.
//
// - waiting room, quiet for 20 s: the page says the waiting room cannot be reached within about
//   5 s; the server stops counting it as here; a second participant who arrives meanwhile waits
//   alone; once the link is back the two are grouped, press Start and are seated;
// - game, quiet for 8 s: the Reconnecting card shows within about 3 s while the other player plays
//   on, the card goes once the link is back, the server applies key presses made after it, and both
//   finish with the completed code.
//
// The timing limits are wide (the machine running them is busy); the measured times are in each
// test's annotations.
import { expect, test, chromium, type Browser } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AdminOverview } from '@river/shared';
import { drive, NETWORK_NOISE, openPerson, type Person } from './browser.js';
import { debugClientDir, hasDebugHook } from './client-build.js';
import { ChaosProxy, SPEC_LINK, type Release } from './proxy.js';
import { admin, netPort, startServer, type RunningServer } from './server.js';

const SERVER_PORT = netPort(4);
const PROXY_A = netPort(5);
const PROXY_B = netPort(6);
const STUDY = 'net-queue';
const QUEUE_LOST = 'The waiting room cannot be reached right now. Trying again.';
const RELEASES: readonly Release[] = ['deliver', 'reset'];

let server: RunningServer;
let proxyA: ChaosProxy;
let proxyB: ChaosProxy;
let browser: Browser;

test.beforeAll(async () => {
  const clientDir = debugClientDir();
  expect(hasDebugHook(clientDir), `${clientDir} has the debug hook`).toBe(true);
  server = await startServer({ port: SERVER_PORT, clientDir });
  proxyA = new ChaosProxy(PROXY_A, { host: '127.0.0.1', port: SERVER_PORT }, SPEC_LINK);
  proxyB = new ChaosProxy(PROXY_B, { host: '127.0.0.1', port: SERVER_PORT }, SPEC_LINK);
  await proxyA.start();
  await proxyB.start();
  const gpu = process.platform === 'darwin' && process.env.NET_GL !== 'software' ? ['--use-angle=metal'] : [];
  browser = await chromium.launch({ headless: true, args: gpu });
});

test.afterEach(() => {
  // A test that failed while quiet must not leave the next one a quiet link.
  proxyA.release('reset');
});

test.afterAll(async () => {
  await browser?.close();
  await proxyA?.stop();
  await proxyB?.stop();
  const code = await server?.stop();
  expect(server.problems().map((l) => l.text)).toEqual([]);
  expect(code).toBe(0);
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(what: string, check: () => T | null | undefined | false | Promise<T | null | undefined | false>, ms: number): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out after ${ms / 1000} s waiting for ${what}`);
    await sleep(100);
  }
}

/** The members of this study's queue, as the admin overview shows them (asked of the server directly). */
async function queueMembers() {
  const overview = await admin<AdminOverview>(server.url, '/api/admin/overview');
  return overview.queues.filter((q) => q.studyId === STUDY).flatMap((q) => q.members);
}

function heading(person: Person) {
  return person.page.locator('h1');
}

/** The measured times go in the test's annotations, and to NET_REPORT_DIR when it is set. */
function report(name: string, result: object, quietAt: number): void {
  const proxy = proxyA.events.filter((e) => e.at >= quietAt - 1000).map((e) => `${((e.at - quietAt) / 1000).toFixed(1)}s ${e.kind} ${e.detail ?? ''}`);
  test.info().annotations.push({ type: name, description: JSON.stringify(result) }, { type: 'proxy A', description: proxy.join(' | ') });
  if (process.env.NET_REPORT_DIR) writeFileSync(join(process.env.NET_REPORT_DIR, `browser-quiet-${name.replace(/\W+/g, '-')}-${Date.now()}.json`), JSON.stringify({ result, proxy }, null, 2));
}

function timeline(person: Person, from: number): string {
  return person.screens.map((s) => `${((s.at - from) / 1000).toFixed(1)}s ${s.what}`).join(' | ');
}

for (const how of RELEASES) {
  test(`waiting room quiet for 20 s, then ${how}: said at once, and grouped with a newcomer once back`, async () => {
    test.setTimeout(180_000);
    const QUIET_MS = 20_000;
    const a = await openPerson(browser, 'A', proxyA.url, STUDY);
    const b = await openPerson(browser, 'B', proxyB.url, STUDY);
    try {
      const earlier = new Set((await queueMembers()).map((m) => m.sessionId));
      await a.page.goto(a.link);
      await expect(heading(a)).toHaveText('Waiting for other players', { timeout: 30_000 });
      await expect(a.page.getByText('1 of 2 players are here')).toBeVisible({ timeout: 15_000 });
      const memberA = await until('A in the queue, connected', async () => (await queueMembers()).find((m) => !earlier.has(m.sessionId) && m.connected), 15_000);
      await sleep(1500);

      const quietAt = Date.now();
      proxyA.goQuiet();
      await expect(a.page.getByText(QUEUE_LOST)).toBeVisible({ timeout: 20_000 });
      const lostMs = Date.now() - quietAt;
      // The server's own check (its pings go unanswered) lets go of A's connection; A keeps its place.
      await until('the server to count A as not connected', async () => (await queueMembers()).find((m) => m.sessionId === memberA.sessionId)?.connected === false, QUIET_MS);
      const serverMs = Date.now() - quietAt;

      // B arrives while A is still quiet, and waits alone: A is not counted as here.
      await b.page.goto(b.link);
      await expect(heading(b)).toHaveText('Waiting for other players', { timeout: 30_000 });
      await expect(b.page.getByText('1 of 2 players are here')).toBeVisible({ timeout: 15_000 });
      const releaseAt = quietAt + QUIET_MS;
      expect(Date.now(), 'B was in the waiting room before the link came back').toBeLessThan(releaseAt);
      while (Date.now() < releaseAt) {
        // No ready check comes while A cannot answer it.
        await expect(heading(b)).toHaveText('Waiting for other players', { timeout: 1000 });
        await sleep(250);
      }
      await expect(a.page.getByText(QUEUE_LOST)).toBeVisible();

      const held = proxyA.release(how);
      const backAt = Date.now();
      await Promise.all([a, b].map((p) => expect(heading(p)).toHaveText('Your group is ready', { timeout: 30_000 })));
      const groupedMs = Date.now() - backAt;
      await expect(a.page.getByText(QUEUE_LOST)).toHaveCount(0);
      for (const p of [a, b]) await p.page.getByRole('button', { name: 'Start', exact: true }).click();
      await Promise.all([a, b].map((p) => expect(p.page.locator('.rc-game')).toBeVisible({ timeout: 30_000 })));
      const seatedMs = Date.now() - backAt;

      report(`waiting ${how}`, { lostMs, serverMs, groupedMs, seatedMs, held }, quietAt);
      expect(lostMs, 'ms from the link going quiet to the page saying so').toBeLessThan(9000);
      for (const p of [a, b]) expect(p.errors.filter((e) => !NETWORK_NOISE.test(e)), `${p.name}: console errors and page errors`).toEqual([]);
    } finally {
      await a.context.close();
      await b.context.close();
    }
  });
}

for (const how of RELEASES) {
  test(`game quiet for 8 s, then ${how}: Reconnecting shows soon, the other plays on, play resumes, both complete`, async () => {
    test.setTimeout(180_000);
    const QUIET_MS = 8000;
    const a = await openPerson(browser, 'A', proxyA.url, STUDY);
    const b = await openPerson(browser, 'B', proxyB.url, STUDY);
    let quietAt = 0;
    let backAt = 0;
    let held = 0;
    const started = Date.now();
    const actions = (async () => {
      await until('A in the game', () => a.gameShownAt !== null, 120_000);
      // 2 s of countdown, then 2 s of play before the link goes quiet.
      await sleep(Math.max(0, a.gameShownAt! + 4000 - Date.now()));
      quietAt = Date.now();
      proxyA.goQuiet();
      await sleep(QUIET_MS);
      held = proxyA.release(how);
      backAt = Date.now();
    })();
    // Awaited below; this only keeps a failure here from counting as unhandled meanwhile.
    actions.catch(() => undefined);
    try {
      // Both press keys at random whenever the field shows no card, to the end and the done screen.
      const results = await Promise.allSettled([drive(a, { pressEvery: { min: 250, max: 650 } }), drive(b, { pressEvery: { min: 250, max: 650 } })]);
      await actions;
      test.info().annotations.push({ type: 'A screens', description: timeline(a, started) }, { type: 'B screens', description: timeline(b, started) });
      for (const r of results) expect(r.status, r.status === 'rejected' ? String(r.reason) : '').toBe('fulfilled');

      const card = a.overlays.find((o) => o.title === 'Reconnecting' && o.from >= quietAt);
      expect(card, `A showed Reconnecting (overlays: ${JSON.stringify(a.overlays)})`).toBeDefined();
      expect(card!.to, 'the Reconnecting card went away').not.toBeNull();
      const log = a.debug!;
      const cardGone = card!.to! - log.timeOrigin;
      // A press made once the card was gone, and the server's word that it applied it.
      const press = log.presses.find((p) => p.t > cardGone);
      const applied = press ? log.selfs.find((s) => s.t > press.t && s.lastSeq >= press.seq) : undefined;
      const result = {
        cardMs: card!.from - quietAt,
        resumedMs: card!.to! - backAt,
        pressAppliedMs: press && applied ? Math.round(applied.t - press.t) : null,
        held,
        overlaysA: a.overlays.map((o) => ({ title: o.title, from: o.from - quietAt, ms: o.to === null ? null : o.to - o.from })),
      };
      report(`game ${how}`, result, quietAt);

      expect(result.cardMs, 'ms from the link going quiet to the Reconnecting card').toBeLessThan(6000);
      expect(result.resumedMs, 'ms from the link coming back to the card going').toBeLessThan(15_000);
      expect(a.overlays.filter((o) => o.from > card!.to!), 'no connection card after play resumed').toEqual([]);
      expect(press, 'A pressed a key after play resumed').toBeDefined();
      expect(applied, 'the server applied that press').toBeDefined();
      // B's link was fine: from the moment A's went quiet, B's game went on with no connection card.
      expect(b.overlays.filter((o) => o.to === null || o.to >= quietAt)).toEqual([]);
      expect(a.redirect).toContain('cc=NETQDONE');
      expect(b.redirect).toContain('cc=NETQDONE');
      for (const p of [a, b]) expect(p.errors.filter((e) => !NETWORK_NOISE.test(e)), `${p.name}: console errors and page errors`).toEqual([]);
    } finally {
      await actions.catch(() => undefined);
      await a.context.close();
      await b.context.close();
    }
  });
}
