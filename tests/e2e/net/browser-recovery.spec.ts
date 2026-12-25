// Recovery in real browsers, each through its own proxy at 150 +- 50 ms (net-queue: the waiting room
// at once, then the 30 s test-short game), with the debug hook:
//
// - a key press lost on a link that went quiet and then dropped: the press turned the own
//   character in the prediction, but the server never got it. Once back, the own character must
//   not jump (SPEC 11: corrected smoothly; FIELD.md: the prediction must not walk the player off
//   the server's path);
// - after an outage of 3.5 s (new connections refused), the game must be back soon after the
//   network is: within 2 s;
// - in the waiting room, Start pressed during a 2 s stall still starts the game;
// - and Start pressed just before a cut (the confirmation is lost on the way) still starts it.
import { expect, test, chromium, type Browser } from '@playwright/test';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { drive, openPerson, type Person } from './browser.js';
import { debugClientDir, hasDebugHook } from './client-build.js';
import { ChaosProxy, SPEC_LINK } from './proxy.js';
import { netPort, startServer, type RunningServer } from './server.js';

const SERVER_PORT = netPort(4);
const PROXY_A = netPort(5);
const PROXY_B = netPort(6);
const STUDY = 'net-queue';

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

test.afterAll(async () => {
  await browser?.close();
  await proxyA?.stop();
  await proxyB?.stop();
  const code = await server?.stop();
  expect(server.problems().map((l) => l.text)).toEqual([]);
  expect(code).toBe(0);
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function lastFrame(p: Person): Promise<{ t: number; x: number | null; y: number | null; dir: string | null }> {
  return p.page.evaluate(() => {
    const log = (window as unknown as { __rcDebug: { log: { frames: Array<{ t: number; x: number | null; y: number | null; dir: string | null }> } } }).__rcDebug.log;
    return log.frames[log.frames.length - 1]!;
  });
}

test('a press lost in a cut does not move the own player off its path, and an outage ends quickly', async () => {
  test.setTimeout(180_000);
  const a = await openPerson(browser, 'A', proxyA.url, STUDY);
  const b = await openPerson(browser, 'B', proxyB.url, STUDY);
  let cutAt = 0;
  let networkBackAt = 0;
  // Between two of the SDK's reconnection attempts (0.2, 0.6, 1.4, 3.0 and 6.2 s after the drop).
  const OUTAGE_MS = 3500;
  // How long the link is quiet before it drops: twice the longest round trip the proxy makes
  // (2 x (150 + 50) ms), so the press is plainly lost by then. With 400 ms, a round trip on a busy
  // machine (median 351 ms) came within a tick of it, and then nothing the page has can tell a
  // press that never got there from one whose answer was lost in the cut (the unit tests in
  // apps/client/test/field cover that edge with exact timings).
  const QUIET_MS = 800;
  const actions = (async () => {
    while (a.gameShownAt === null) await sleep(50);
    // 2 s of countdown, then 2 s of play: go up, then turn across and lose that turn. As on a real
    // link, the connection first goes quiet (nothing A sends gets through), and only later drops.
    await sleep(Math.max(0, a.gameShownAt + 4000 - Date.now()));
    await a.page.keyboard.press('ArrowUp');
    await sleep(900);
    const before = await lastFrame(a);
    proxyA.stall(60_000, (c) => c.ws, 'up');
    await a.page.keyboard.press((before.x ?? 0) > 0 ? 'ArrowLeft' : 'ArrowRight');
    await sleep(QUIET_MS);
    cutAt = Date.now();
    proxyA.refuse(OUTAGE_MS);
    proxyA.cut((c) => c.ws, 'lose the turn');
    networkBackAt = cutAt + OUTAGE_MS;
  })();
  // A presses only what the test presses (the driver's first press aside); B plays at random.
  const results = await Promise.allSettled([drive(a, { pressEvery: { min: 1e9, max: 1e9 } }), drive(b, { pressEvery: { min: 250, max: 650 } })]);
  await actions;
  for (const r of results) expect(r.status, r.status === 'rejected' ? String(r.reason) : '').toBe('fulfilled');
  const log = a.debug!;
  const cutPage = cutAt - log.timeOrigin;
  const backPage = networkBackAt - log.timeOrigin;
  const drop = log.drops.find((d) => d >= cutPage - 50)!;
  const back = log.selfs.find((s) => s.t > drop)!;
  const correction = log.corrections.find((c) => c.t >= back.t - 1 && c.t <= back.t + 100);
  const result = {
    noticedMs: Math.round(drop - cutPage),
    backAfterCutMs: Math.round(back.t - cutPage),
    backAfterNetworkMs: Math.round(back.t - backPage),
    correction: correction ? { size: +correction.size.toFixed(2), snapped: correction.snapped, jump: +(correction as { jump?: number }).jump!.toFixed(2) } : null,
    overlays: a.overlays.map((o) => ({ title: o.title, ms: o.to === null ? null : o.to - o.from })),
  };
  test.info().annotations.push({ type: 'recovery', description: JSON.stringify(result) });
  if (process.env.NET_REPORT_DIR) writeFileSync(join(process.env.NET_REPORT_DIR, `browser-recovery-${Date.now()}.json`), JSON.stringify({ result, log }));
  await a.context.close();
  await b.context.close();

  expect.soft(result.correction?.jump ?? 0, 'how far the own player jumped when the connection came back').toBeLessThan(1.5);
  expect.soft(result.backAfterNetworkMs, 'ms from the network coming back to the game being back').toBeLessThan(2000);
});

/** Both browsers into the game's field; returns what A's waiting screen showed on the way. */
async function seatPair(onReadyCheckA: (a: Person) => Promise<void>) {
  const a = await openPerson(browser, 'A', proxyA.url, STUDY);
  const b = await openPerson(browser, 'B', proxyB.url, STUDY);
  const inGame = (s: { game: boolean }) => s.game;
  const started = Date.now();
  const results = await Promise.allSettled([
    drive(a, { pressEvery: { min: 1e9, max: 1e9 }, onReadyCheck: onReadyCheckA, stopWhen: inGame, deadlineMs: 60_000 }),
    drive(b, { pressEvery: { min: 1e9, max: 1e9 }, stopWhen: inGame, deadlineMs: 60_000 }),
  ]);
  const screens = a.screens.map((s) => `${((s.at - started) / 1000).toFixed(1)}s ${s.what}`);
  const bScreens = b.screens.map((s) => `${((s.at - started) / 1000).toFixed(1)}s ${s.what}`);
  await a.context.close();
  await b.context.close();
  return { results, screens, bScreens };
}

test('Start pressed during a 2 s stall still starts the game', async () => {
  test.setTimeout(120_000);
  const { results, screens, bScreens } = await seatPair(async (a) => {
    proxyA.stall(2000, (c) => c.ws);
    await a.page.getByRole('button', { name: 'Start', exact: true }).click();
  });
  test.info().annotations.push({ type: 'A screens', description: screens.join(' | ') }, { type: 'B screens', description: bScreens.join(' | ') });
  for (const r of results) expect(r.status, r.status === 'rejected' ? String(r.reason) : '').toBe('fulfilled');
  expect(screens.some((s) => s.includes('Are you still there?'))).toBe(false);
});

test('Start pressed just before a cut still starts the game', async () => {
  test.setTimeout(120_000);
  const { results, screens, bScreens } = await seatPair(async (a) => {
    await a.page.getByRole('button', { name: 'Start', exact: true }).click();
    // 'ready' is on its way, 100 to 200 ms from the server: the cut loses it.
    proxyA.cut((c) => c.ws, 'lose Start');
  });
  test.info().annotations.push({ type: 'A screens', description: screens.join(' | ') }, { type: 'B screens', description: bScreens.join(' | ') });
  for (const r of results) expect(r.status, r.status === 'rejected' ? String(r.reason) : '').toBe('fulfilled');
  // The finding: A's screen says "You are ready" while the server never got Start; the check runs out.
  expect(screens.some((s) => s.includes('Are you still there?')), 'A was asked whether it is still there').toBe(false);
  const bReady = bScreens.findIndex((s) => s.includes('You are ready'));
  expect(bReady >= 0 && bScreens.slice(bReady).some((s) => s.includes('Waiting for other players')), 'B was sent back to waiting').toBe(false);
});
