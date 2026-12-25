// SPEC 11 and 13 in real browsers: two Chromium pages play a one-minute game (net-browser, net-60)
// against the production server, each through its own chaos proxy at 150 +- 50 ms each way, with
// planned trouble: a cut of each page's game connection, an outage of 4 s (new connections
// refused) for one, and a stall for each. The debug hook (?debug=1) records every drawn frame,
// and metrics.ts turns that into numbers: how fast a press turns the own character, how often and
// how far the prediction is corrected, whether others are drawn from snapshots that have arrived
// (stalls) and whether they move smoothly, and how long each drop takes to recover from. Stretches
// when the server or this process (the proxies) did not run on time count as disturbances too. The
// same runs again with the CPU slowed 4 times through CDP, to stand in for a slow laptop.
import { expect, test, chromium, type Browser } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drive, NETWORK_NOISE, openPerson, type Person } from './browser.js';
import { analyse, type BrowserMetrics, type Window } from './metrics.js';
import { ChaosProxy, SPEC_LINK } from './proxy.js';
import { debugClientDir, hasDebugHook } from './client-build.js';
import { netPort, startServer, type RunningServer } from './server.js';
import { StallWatch } from './stall-watch.js';

const SERVER_PORT = netPort(4);
const PROXY_A = netPort(5);
const PROXY_B = netPort(6);
const STUDY = 'net-browser';

let server: RunningServer;
let proxyA: ChaosProxy;
let proxyB: ChaosProxy;
let browser: Browser;
/** Without the GPU: headless Chromium's WebGL on SwiftShader, for a slow laptop without acceleration. */
let softwareBrowser: Browser | null = null;

test.beforeAll(async () => {
  const clientDir = debugClientDir();
  expect(hasDebugHook(clientDir), `${clientDir} has the debug hook`).toBe(true);
  server = await startServer({ port: SERVER_PORT, clientDir });
  proxyA = new ChaosProxy(PROXY_A, { host: '127.0.0.1', port: SERVER_PORT }, SPEC_LINK);
  proxyB = new ChaosProxy(PROXY_B, { host: '127.0.0.1', port: SERVER_PORT }, SPEC_LINK);
  await proxyA.start();
  await proxyB.start();
  // On a Mac, Metal through ANGLE: the page draws on the GPU as on a participant's laptop. Without
  // it, headless Chromium gives WebGL on SwiftShader (software), which Pixi accepts even with
  // failIfMajorPerformanceCaveat, and frames take 50 ms or more. NET_GL=software keeps that.
  const gpu = process.platform === 'darwin' && process.env.NET_GL !== 'software' ? ['--use-angle=metal'] : [];
  browser = await chromium.launch({ headless: true, args: gpu });
});

test.afterAll(async () => {
  await browser?.close();
  await softwareBrowser?.close();
  await proxyA?.stop();
  await proxyB?.stop();
  const code = await server?.stop();
  expect(server.problems().map((l) => l.text)).toEqual([]);
  expect(code).toBe(0);
});

interface Action {
  at: number;
  who: 'A' | 'B';
  kind: 'cut' | 'stall' | 'outage';
  ms: number;
}

/** The planned trouble, in seconds after the field first showed (2 s countdown, then 60 s of play). */
const PLAN: Array<{ after: number; who: 'A' | 'B'; kind: Action['kind']; ms: number }> = [
  { after: 12, who: 'A', kind: 'cut', ms: 0 },
  { after: 22, who: 'B', kind: 'cut', ms: 0 },
  { after: 32, who: 'A', kind: 'stall', ms: 2000 },
  { after: 40, who: 'B', kind: 'outage', ms: 4000 },
  { after: 50, who: 'B', kind: 'stall', ms: 1000 },
];

async function playPair(label: string, cpuThrottle: number, software = false) {
  softwareBrowser ??= software ? await chromium.launch({ headless: true }) : null;
  const using = software ? softwareBrowser! : browser;
  const a = await openPerson(using, 'A', proxyA.url, STUDY, { cpuThrottle });
  const b = await openPerson(using, 'B', proxyB.url, STUDY, { cpuThrottle });
  const proxyOf = (who: 'A' | 'B') => (who === 'A' ? proxyA : proxyB);
  const actions: Action[] = [];
  const timers: NodeJS.Timeout[] = [];
  // The proxies run in this process: when it stalls, both pages' traffic stalls (see analyse).
  const watch = new StallWatch();
  watch.start();
  // The trouble is planned from the moment A's field first shows.
  const planner = (async () => {
    while (a.gameShownAt === null) await new Promise((r) => setTimeout(r, 50));
    for (const step of PLAN) {
      timers.push(
        setTimeout(() => {
          const proxy = proxyOf(step.who);
          const at = Date.now();
          if (step.kind === 'cut') proxy.cut((c) => c.ws, `planned cut ${step.who}`);
          if (step.kind === 'stall') proxy.stall(step.ms, (c) => c.ws);
          if (step.kind === 'outage') {
            proxy.refuse(step.ms);
            proxy.cut((c) => c.ws, `planned outage ${step.who}`);
          }
          actions.push({ at, who: step.who, kind: step.kind, ms: step.ms });
        }, a.gameShownAt + step.after * 1000 - Date.now()),
      );
    }
  })();
  const gl = await a.page.evaluate(() => {
    const canvas = document.createElement('canvas');
    const g = (canvas.getContext('webgl2') ?? canvas.getContext('webgl')) as WebGLRenderingContext | null;
    const ext = g?.getExtension('WEBGL_debug_renderer_info');
    return g && ext ? String(g.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : null;
  });
  const plan = { pressEvery: { min: 250, max: 650 } };
  const results = await Promise.allSettled([drive(a, plan), new Promise((r) => setTimeout(r, 400)).then(() => drive(b, plan))]);
  await planner;
  for (const t of timers) clearTimeout(t);
  watch.stop();

  const metrics: Record<string, BrowserMetrics | null> = {};
  for (const p of [a, b]) {
    if (!p.debug) {
      metrics[p.name] = null;
      continue;
    }
    const origin = p.debug.timeOrigin;
    const mine = actions.filter((x) => x.who === p.name);
    const cuts = mine.filter((x) => x.kind !== 'stall').map((x) => x.at - origin);
    const stalls: Window[] = mine.filter((x) => x.kind === 'stall').map((x) => ({ from: x.at - origin, to: x.at - origin + x.ms, why: 'stall' }));
    const proxyStalls: Window[] = watch.stalls.map((x) => ({ from: x.from - origin, to: x.to - origin, why: 'proxy' }));
    metrics[p.name] = analyse(p.debug, { cuts, stalls: [...stalls, ...proxyStalls] });
  }
  const report = {
    label,
    cpuThrottle,
    gl,
    actions: actions.map((x) => ({ ...x, afterGameShownS: a.gameShownAt ? (x.at - a.gameShownAt) / 1000 : null })),
    // When this process, and so both proxies, did not run on time (the server's own stalls are in each page's metrics.server).
    proxyStalls: watch.stalls.map((x) => ({ ms: x.to - x.from, afterGameShownS: a.gameShownAt ? (x.from - a.gameShownAt) / 1000 : null })),
    people: [a, b].map((p, i) => ({
      name: p.name,
      result: results[i]!.status === 'fulfilled' ? 'ok' : String((results[i] as PromiseRejectedResult).reason),
      redirect: p.redirect,
      external: p.external.filter((u) => !u.startsWith('https://app.prolific.com/')),
      overlays: p.overlays.map((o) => ({ title: o.title, ms: o.to === null ? null : o.to - o.from, afterGameShownS: a.gameShownAt ? (o.from - a.gameShownAt) / 1000 : null })),
      errors: p.errors,
      requests: p.requests,
      failed: p.failed.slice(0, 20).map((f) => ({ ...f, afterGameShownS: a.gameShownAt ? (f.at - a.gameShownAt) / 1000 : null })),
      failedCount: p.failed.length,
      screens: p.screens.map((s) => s.what),
      truncated: p.debug?.truncated ?? null,
      metrics: metrics[p.name],
    })),
    proxyA: { cuts: proxyA.stats.cuts, stalls: proxyA.stats.stalls, refused: proxyA.stats.refused },
    proxyB: { cuts: proxyB.stats.cuts, stalls: proxyB.stats.stalls, refused: proxyB.stats.refused },
  };
  writeFileSync(test.info().outputPath(`browser-${label}.json`), JSON.stringify(report, null, 2));
  if (process.env.NET_REPORT_DIR) {
    const stamp = Date.now();
    writeFileSync(join(process.env.NET_REPORT_DIR, `browser-${label}-${stamp}.json`), JSON.stringify(report, null, 2));
    writeFileSync(join(process.env.NET_REPORT_DIR, `browser-${label}-${stamp}-logs.json`), JSON.stringify({ actions, logs: { A: a.debug, B: b.debug } }));
  }
  await a.context.close();
  await b.context.close();
  return { a, b, results, metrics, report };
}

/** What SPEC 11 asks of the field, as numbers each run must meet (see the report for the measured values). */
function checkSpec11(name: string, m: BrowserMetrics, slow: boolean) {
  // Own movement crisp: a press turns the character in the next tick or two, not a round trip later.
  expect(m.turn.turned, `${name} presses that turned`).toBeGreaterThan(20);
  expect(m.turn.visibleMs.p50, `${name} press to visible turn, median`).toBeLessThan(slow ? 120 : 80);
  expect(m.turn.visibleMs.p90, `${name} press to visible turn, p90`).toBeLessThan(slow ? 200 : 120);
  // It walks at the engine's speed, without jumps, away from the cuts.
  expect(m.own.speed.p50, `${name} own speed`).toBeGreaterThan(7);
  expect(m.own.speed.p50, `${name} own speed`).toBeLessThan(9);
  // Corrections smooth: away from the trouble they are small, and none jumps. Presses are applied
  // when they arrive, so the 100 ms of jitter on the way up moves a turn by one to four ticks
  // (0.27 to 1.07 units); more than that, or a jump (1.5 units or more), is a problem.
  expect(m.corrections.sizeAway.p90, `${name} correction size away from cuts, p90`).toBeLessThan(1.2);
  // Presses made as the countdown ends often land 3 to 6 ticks off the prediction (the lead from
  // the pings is not yet right) and are put right with a jump of 2 to 3 units in the first moment
  // of play: counted in the report (snappedAtStart), not here. Later, at most a rare one. Near
  // another player a jump can come from blocking, which the page cannot know in advance (others
  // are drawn in the past): counted in the report (snappedNearOthers), not here either.
  expect(m.corrections.snappedAway - m.corrections.snappedAtStart, `${name} corrections that jumped away from cuts and other players, after the start`).toBeLessThanOrEqual(slow ? 2 : 1);
  // Others smooth: drawn from snapshots that have arrived, away from this page's own trouble. That
  // leaves out stretches when the server or the proxies (this process) did not run on time: on a
  // busy machine no snapshot can arrive then, and that says nothing about the page. The server's
  // own pace under load is the load test's to check (tests/e2e/load).
  expect(m.others.frozenAway, `${name} frames with others frozen away from cuts`).toBeLessThanOrEqual(slow ? 30 : 5);
  // Everyone gets back in, within seconds.
  for (const r of m.recovery) {
    expect(r.firstSelfMs, `${name} back after the drop at ${Math.round(r.dropAt)}`).not.toBeNull();
    expect(r.firstSelfMs!, `${name} back after the drop at ${Math.round(r.dropAt)}`).toBeLessThan(12_000);
  }
}

for (const [label, cpuThrottle, software] of [
  ['normal-cpu', 1, false],
  ['cpu-4x', 4, false],
  ['cpu-4x-software-gl', 4, true],
] as const) {
  test(`two browsers through 150 +- 50 ms with cuts, an outage and stalls (${label})`, async () => {
    // Without the GPU the frame rate depends on what else the machine is doing: on request only.
    test.skip(software && process.env.NET_SOFTWARE_GL !== '1', 'set NET_SOFTWARE_GL=1 to run without the GPU');
    test.setTimeout(300_000);
    const { a, b, results, metrics } = await playPair(label, cpuThrottle, software);
    for (const [i, r] of results.entries()) expect(r.status, `${['A', 'B'][i]}: ${r.status === 'rejected' ? String(r.reason) : ''}`).toBe('fulfilled');
    for (const p of [a, b]) {
      expect(p.redirect, `${p.name} redirect`).toContain('cc=NETDONE');
      // The browser's own lines about failed connections during an outage are not the page's errors.
      expect(p.errors.filter((e) => !NETWORK_NOISE.test(e)), `${p.name} console errors`).toEqual([]);
      expect(p.debug, `${p.name} debug log`).not.toBeNull();
      expect(metrics[p.name]!.recovery.length, `${p.name} drops seen`).toBeGreaterThanOrEqual(1);
      checkSpec11(p.name, metrics[p.name]!, cpuThrottle > 1);
      // The field renders at the display rate (SPEC 11): frames longer than 50 ms are rare.
      expect.soft(metrics[p.name]!.frames.over50ms, `${p.name} frames over 50 ms`).toBeLessThan(software ? 60 : 10);
    }
  });
}
