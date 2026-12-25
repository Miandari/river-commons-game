// The browser metrics on made-up logs: a stall of the server's own process is found from the send
// times it stamps on its states and left out of what judges the page, while the same gap made by
// the network still counts. And the watch that finds when the test's own process (the proxies)
// stalled.
import { describe, expect, it } from 'vitest';
import { analyse, serverStalls, type DebugLog } from './metrics.js';
import { StallWatch } from './stall-watch.js';

const TICK_MS = 1000 / 30;
const FRAME_MS = 1000 / 60;
/** The server's clock at tick 0, and the one-way trip to the page. */
const SERVER_START = 1_800_000_000_000;
const TRIP_MS = 150;

interface Plan {
  ticks: number;
  /** Ticks from `at` on were sent `ms` late, all at once when the server ran again. */
  serverStall?: { at: number; ms: number };
  /** Ticks sent from `at` on reached the page only `ms` later (the network held them). */
  networkStall?: { at: number; ms: number };
}

/** A page that plays `ticks` ticks of one round and draws others 100 ms behind the newest state. */
function pageLog(plan: Plan): DebugLog {
  const states: DebugLog['states'] = [];
  for (let tick = 0; tick < plan.ticks; tick++) {
    const due = SERVER_START + tick * TICK_MS;
    const stall = plan.serverStall;
    const sentAt = stall && tick >= stall.at && due < SERVER_START + stall.at * TICK_MS + stall.ms ? SERVER_START + stall.at * TICK_MS + stall.ms : due;
    const net = plan.networkStall;
    const held = net && sentAt >= SERVER_START + net.at * TICK_MS && sentAt < SERVER_START + net.at * TICK_MS + net.ms ? SERVER_START + net.at * TICK_MS + net.ms - sentAt : 0;
    states.push({ t: sentAt - SERVER_START + TRIP_MS + held, serverTime: Math.round(sentAt), tick, round: 1, phase: 'playing', players: [] });
  }
  states.sort((a, b) => a.t - b.t);
  const frames: DebugLog['frames'] = [];
  const end = states.at(-1)!.t;
  for (let t = TRIP_MS; t <= end; t += FRAME_MS) {
    const newest = states.filter((s) => s.t <= t).at(-1)?.serverTime ?? null;
    const renderTime = t - TRIP_MS + SERVER_START - 100;
    frames.push({ t, x: null, y: null, dir: null, correction: 0, predictedTick: 0, serverTick: 0, delayMs: 100, jitterMs: 0, renderTime, newest, others: [] });
  }
  return { seat: 1, timeOrigin: 0, frames, presses: [], selfs: [], states, corrections: [], drops: [], pongs: [], stage: [], longTasks: [], truncated: false };
}

describe('the browser metrics', () => {
  it('find nothing frozen and no server stall when the server sends on time', () => {
    const m = analyse(pageLog({ ticks: 900 }));
    expect(m.others.frozenFrames).toBe(0);
    expect(m.server).toEqual({ stalls: 0, longestBehindMs: 0, stalledMs: 0 });
  });

  it('leave out the frames frozen while the server itself did not send', () => {
    const log = pageLog({ ticks: 900, serverStall: { at: 600, ms: 1000 } });
    expect(serverStalls(log.states)).toEqual([expect.objectContaining({ why: 'server', behindMs: expect.closeTo(1000, -1) })]);
    const m = analyse(log);
    // About a second of frames had nothing new to draw, and none of them counts against the page.
    expect(m.others.frozenFrames).toBeGreaterThan(40);
    expect(m.others.frozenAway).toBe(0);
    expect(m.server.stalls).toBe(1);
    expect(m.server.longestBehindMs).toBeGreaterThan(900);
  });

  it('still count the same gap when the network held the states and the server sent them on time', () => {
    const m = analyse(pageLog({ ticks: 900, networkStall: { at: 600, ms: 1000 } }));
    expect(m.server.stalls).toBe(0);
    expect(m.others.frozenAway).toBeGreaterThan(40);
  });

  it('count a jump near another player on its own, not as one away from trouble', () => {
    const log = pageLog({ ticks: 300 });
    // The own player stands at (0, 0); the other is 1.2 units away for the first 5 s, then 10.
    for (const f of log.frames) {
      f.x = 0;
      f.y = 0;
      f.others = [[2, f.t < 5000 ? 1.2 : 10, 0]];
    }
    log.corrections = [
      { t: 3000, size: 2, snapped: true, jump: 2, tick: 85, round: 1 },
      { t: 7000, size: 2, snapped: true, jump: 2, tick: 205, round: 1 },
    ];
    expect(analyse(log).corrections).toMatchObject({ snapped: 2, snappedAway: 1, snappedAtStart: 0, snappedNearOthers: 1 });
  });

  it('leave out the frames of a stall the test knew of, such as the proxies not running', () => {
    const log = pageLog({ ticks: 900, networkStall: { at: 600, ms: 1000 } });
    const from = 600 * TICK_MS + TRIP_MS;
    expect(analyse(log, { stalls: [{ from, to: from + 1000, why: 'proxy' }] }).others.frozenAway).toBe(0);
  });
});

describe('the stall watch', () => {
  it('marks a turn of its timer that came 100 ms or more late, and nothing shorter', () => {
    let now = 1000;
    const watch = new StallWatch(10, 100, () => now);
    watch.start();
    watch.stop();
    for (const step of [10, 12, 60, 10, 150, 10]) {
      now += step;
      watch.check();
    }
    expect(watch.stalls).toEqual([{ from: 1092 + 10, to: 1242 }]);
  });
});
