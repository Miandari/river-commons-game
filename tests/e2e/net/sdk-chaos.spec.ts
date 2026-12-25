// SPEC 13 "Network", with scripted clients: eight participants of the local-test study go through
// the whole flow over HTTP and the rooms through the chaos proxy (150 +- 50 ms each way, a
// bandwidth limit, random stalls of 0.5 to 3 s, and random cuts of every connection, HTTP and
// WebSocket alike), pair up into four games and play them with random key presses. One of them
// goes away for good mid-game and one goes away for 18 s and comes back.
//
// Every game must run to its end and be saved; every session must end with the right outcome
// (completed, and dropped for the one who never came back); every welcome after a reconnection
// must be for the same seat; the game must go on for the others while someone is cut (trash keeps
// appearing, positions keep coming); and the server must log no error.
import { expect, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadStudy } from '@river/shared/node';
import { checkGame, trashBetween, type GameCheck } from './game-data.js';
import { Participant, type ParticipantPlan, type StudyRules } from './participant.js';
import { ChaosProxy, type LinkShape } from './proxy.js';
import { netPort, openDb, startServer, type RunningServer } from './server.js';

const SERVER_PORT = netPort(0);
const PROXY_PORT = netPort(1);
const STUDY = 'local-test';

const CHAOS: LinkShape = {
  latencyMs: 150,
  jitterMs: 50,
  // About 1 Mbit/s each way per connection: a poor home line. A game's states are about 30 kB/s.
  bandwidth: 128_000,
  stalls: { every: { min: 4000, max: 12_000 }, length: { min: 500, max: 3000 }, direction: 'both' },
  // Every WebSocket (queue and game) is cut 3 to 10 s after it opens, and every HTTP connection
  // 0.1 to 1.5 s after (so some requests and answers are lost on the way).
  cuts: { after: { min: 3000, max: 10_000 }, httpAfter: { min: 100, max: 1500 } },
};

let server: RunningServer;
let proxy: ChaosProxy;

test.beforeAll(async () => {
  server = await startServer({ port: SERVER_PORT });
  proxy = new ChaosProxy(PROXY_PORT, { host: '127.0.0.1', port: SERVER_PORT }, CHAOS);
  await proxy.start();
});

test.afterAll(async () => {
  await proxy?.stop();
  await server?.stop();
});

test('eight clients in four games through random cuts, stalls and 150 +- 50 ms', async ({}, testInfo) => {
  test.setTimeout(300_000);
  // The SDK says every reconnection attempt on console.info; count them instead of printing.
  const sdkInfo: string[] = [];
  const info = console.info;
  console.info = (...args: unknown[]) => void sdkInfo.push(args.map(String).join(' '));

  const loaded = loadStudy(STUDY, server.configDir);
  const condition = [...loaded.conditions.values()][0]!;
  const rules: StudyRules = { study: loaded.study, rules: { settings: condition.settings, map: condition.map } };
  const countdown = condition.settings.rounds.countdownSeconds * condition.settings.tickRate;
  const play = condition.settings.rounds.durationSeconds * condition.settings.tickRate;

  const plans: ParticipantPlan[] = Array.from({ length: 8 }, (_, i) => ({ name: `P${i + 1}`, pressEvery: { min: 120, max: 700 } }));
  // Away for good from 7 s into play: dropped. Away 18 s from 4 s into play (more than 15, but back
  // before the end): completed.
  plans[6]!.vanish = { atPlayMs: 7000, forMs: null };
  plans[7]!.vanish = { atPlayMs: 4000, forMs: 18_000 };
  const people = plans.map((plan) => new Participant(proxy.url, STUDY, rules, plan));
  for (const p of people) p.cutMe = (sid) => void proxy.cut((c) => c.sessionId === sid, `vanish ${p.plan.name}`);

  const started = Date.now();
  const results = await Promise.allSettled(people.map((p, i) => new Promise((r) => setTimeout(r, i * 250)).then(() => p.run())));
  const seconds = (Date.now() - started) / 1000;
  console.info = info;

  // Read what the server saved, after it stopped (it flushes every writer on the way out).
  await proxy.stop();
  const exitCode = await server.stop();
  const db = openDb(server.dataDir);
  const sessions = db.prepare('SELECT id, step, outcome, outcome_reason AS reason, game_id AS gameId, seat FROM sessions WHERE study_id = ?').all(STUDY) as Array<{
    id: string;
    step: string;
    outcome: string | null;
    reason: string | null;
    gameId: string | null;
    seat: number | null;
  }>;
  const gameIds = [...new Set(people.map((p) => p.trace.game.ticket?.gameId).filter((g): g is string => Boolean(g)))];
  const games: GameCheck[] = gameIds.map((id) => checkGame(db, id));
  const gameConnections = db.prepare("SELECT session_id AS sessionId, kind, COUNT(*) AS n FROM connections WHERE place = 'game' GROUP BY session_id, kind").all() as Array<{
    sessionId: string;
    kind: string;
    n: number;
  }>;

  // The game went on for the partner while someone was away: trash in the away windows.
  const awayChecks = people
    .filter((p) => p.trace.game.vanished)
    .map((p) => {
      const ticket = p.trace.game.ticket!;
      const game = games.find((g) => g.gameId === ticket.gameId)!;
      const window = game.awayWindows[ticket.seat]?.find((w) => w.to === null || w.to - w.from > 300);
      const from = window?.from ?? 0;
      const to = window?.to ?? game.lastTick;
      return { name: p.plan.name, gameId: ticket.gameId, seat: ticket.seat, fromTick: from, toTick: to, awaySeconds: (to - from) / 30, trash: trashBetween(db, ticket.gameId, from, to) };
    });
  db.close();

  const report = {
    seconds,
    proxy: {
      connections: proxy.stats.connections,
      cuts: proxy.stats.cuts,
      stalls: proxy.stats.stalls,
      refused: proxy.stats.refused,
      bytesDown: proxy.stats.bytesDown,
      bytesUp: proxy.stats.bytesUp,
      cutsOfGameSockets: proxy.events.filter((e) => e.kind === 'cut' && /^random ws/.test(e.detail ?? '')).length,
      delayDown: percentiles(proxy.stats.delaysDown),
      delayUp: percentiles(proxy.stats.delaysUp),
    },
    sdkReconnectionLines: sdkInfo.filter((l) => /reconnection/i.test(l)).length,
    people: people.map((p, i) => ({
      name: p.plan.name,
      result: results[i]!.status === 'fulfilled' ? 'ok' : String((results[i] as PromiseRejectedResult).reason),
      finish: p.trace.finish && { outcome: p.trace.finish.outcome, code: p.trace.finish.code, title: p.trace.finish.title },
      http: p.trace.http,
      queue: { joins: p.trace.queue.joins, drops: p.trace.queue.drops, reconnects: p.trace.queue.reconnects, readyChecks: p.trace.queue.readyChecks.length, readySent: p.trace.queue.readySent, missed: p.trace.queue.missed, joinErrors: p.trace.queue.joinErrors, refused: p.trace.queue.refused },
      game: {
        ticket: p.trace.game.ticket,
        welcomes: p.trace.game.welcomes,
        drops: p.trace.game.drops.length,
        reconnects: p.trace.game.reconnects.length,
        rejoins: p.trace.game.rejoins,
        leaves: p.trace.game.leaves,
        joinErrors: p.trace.game.joinErrors,
        states: p.trace.game.states,
        pressesSent: p.trace.game.pressesSent,
        end: p.trace.game.end,
        refused: p.trace.game.refused,
        gone: p.trace.game.gone,
        vanished: p.trace.game.vanished,
        longestStateGapMs: longestGap(p.trace.game.stateLog.map((s) => s.at)),
      },
      errors: p.trace.errors,
    })),
    sessions,
    games,
    awayChecks,
    gameConnections,
    serverExit: exitCode,
    serverProblems: server.problems().map((l) => l.text),
    serverWarnings: server.warnings().map((l) => l.text),
  };
  writeFileSync(testInfo.outputPath('sdk-chaos-report.json'), JSON.stringify(report, null, 2));
  if (process.env.NET_REPORT_DIR) writeFileSync(join(process.env.NET_REPORT_DIR, `sdk-chaos-${Date.now()}.json`), JSON.stringify(report, null, 2));

  // Every participant went through to the done screen with the right outcome.
  for (const [i, r] of results.entries()) expect(r.status, `${people[i]!.plan.name}: ${r.status === 'rejected' ? String(r.reason) : ''}`).toBe('fulfilled');
  for (const p of people) {
    const expected = p.plan.vanish?.forMs === null ? 'dropped' : 'completed';
    expect(p.trace.finish?.outcome, `${p.plan.name} outcome`).toBe(expected);
    expect(sessions.find((s) => s.id === p.trace.sessionId)?.outcome, `${p.plan.name} outcome in the database`).toBe(expected);
    expect(p.trace.errors, `${p.plan.name} errors`).toEqual([]);
  }
  // Four games of two, each run to its end and saved.
  expect(games).toHaveLength(4);
  for (const g of games) {
    expect(g.seats.filter((s) => s.sessionId).length, `${g.gameId} people`).toBe(2);
    expect(g.status, `${g.gameId} status`).toBe('ended');
    expect(g.endReason, `${g.gameId} end`).toBe('time');
    expect(g.lastTick, `${g.gameId} last tick`).toBe(countdown + play);
    for (const [seat, pos] of Object.entries(g.positions)) {
      expect(pos.missing, `${g.gameId} seat ${seat} missing position samples`).toBe(0);
      expect(pos.lastTick, `${g.gameId} seat ${seat} last sample`).toBeGreaterThanOrEqual(countdown + play - 3);
    }
    // Trash every 1 to 2 s whatever happened to the connections (60 ticks, and one for rounding).
    expect(g.trash.longestGapTicks, `${g.gameId} longest gap between trash spawns`).toBeLessThanOrEqual(61);
    expect(g.trash.spawns + g.trash.skipped).toBeGreaterThanOrEqual(Math.floor(play / 60));
  }
  // Every welcome, first or after a reconnection, was for the ticket's seat.
  for (const p of people) {
    const seat = p.trace.game.ticket!.seat;
    expect(p.trace.game.welcomes.length, `${p.plan.name} welcomes`).toBeGreaterThan(0);
    for (const w of p.trace.game.welcomes) expect(w.seat, `${p.plan.name} welcome at ${w.at}`).toBe(seat);
  }
  // The chaos happened: game sockets were cut, and people got back in.
  expect(report.proxy.cutsOfGameSockets).toBeGreaterThanOrEqual(8);
  expect(people.reduce((n, p) => n + p.trace.game.drops.length + p.trace.game.rejoins, 0)).toBeGreaterThanOrEqual(8);
  // The partner's game went on while one was away: at least one trash spawn every 2 s.
  for (const a of awayChecks) {
    expect(a.awaySeconds, `${a.name} away`).toBeGreaterThan(15);
    expect(a.trash, `${a.name}: trash while away`).toBeGreaterThanOrEqual(Math.floor(a.awaySeconds / 2));
  }
  expect(report.serverProblems).toEqual([]);
  expect(exitCode).toBe(0);
});

function percentiles(values: number[]): { n: number; p10: number; p50: number; p90: number; p99: number; max: number } | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const at = (q: number) => Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))]!);
  return { n: s.length, p10: at(0.1), p50: at(0.5), p90: at(0.9), p99: at(0.99), max: Math.round(s.at(-1)!) };
}

function longestGap(times: number[]): number {
  let longest = 0;
  for (let i = 1; i < times.length; i++) longest = Math.max(longest, times[i]! - times[i - 1]!);
  return longest;
}
