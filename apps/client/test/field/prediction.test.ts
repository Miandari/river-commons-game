// The own-player predictor on its own: which words it takes, and when it stops a player who runs
// out of health.
import { expandSettings, movementWorld, type OwnMover } from '@river/engine';
import { loadMap } from '@river/engine/node';
import { describe, expect, it } from 'vitest';
import { outTick, OwnPredictor, roundTiming, type ServerWord } from '../../src/game/prediction.js';

const settings = expandSettings({ rounds: { durationSeconds: 60, countdownSeconds: 2 } });
const timing = roundTiming(settings);
const world = movementWorld(settings, loadMap('open-field'));
const TICK_MS = 1000 / settings.tickRate;

function word(me: Partial<OwnMover> & { tick: number }, extra: Partial<ServerWord> = {}): ServerWord {
  return {
    round: 1,
    phase: 'playing',
    me: { x: 0, y: -5, dir: null, queued: null, ...me },
    lastSeq: 0,
    frozenTicks: 0,
    alive: true,
    health: null,
    ...extra,
  };
}

describe('the own-player predictor', () => {
  it('ignores a word older than the one it holds in the same round', () => {
    const p = new OwnPredictor(world, timing);
    p.reconcile(word({ tick: 100, x: 0, dir: 'right' }), []);
    p.press('up', 1, 0);
    p.advanceTo(110, []);
    p.reconcile(word({ tick: 104, x: 1, dir: 'right' }), []);
    const before = { x: p.current.x, y: p.current.y, tick: p.tick, pending: p.unacknowledged };
    // A word from tick 103 arriving late (it was sent before the one from tick 104).
    p.reconcile(word({ tick: 103, x: 0.73, dir: 'right' }), []);
    expect({ x: p.current.x, y: p.current.y, tick: p.tick, pending: p.unacknowledged }).toEqual(before);
  });

  it('starts again from a new round, whatever its tick', () => {
    const p = new OwnPredictor(world, timing);
    p.reconcile(word({ tick: 900, x: 10, dir: 'left' }), []);
    p.reconcile(word({ tick: 3, x: -4, y: -8 }, { round: 2, phase: 'countdown' }), []);
    expect(p.tick).toBe(3);
    expect(p.current.x).toBe(-4);
    expect(p.correction).toEqual({ x: 0, y: 0 });
  });

  it('knows the tick in which health runs out', () => {
    const c = timing.countdown;
    const s = timing.second;
    // Health 3 at the start of play: losses at 1, 2 and 3 seconds of play.
    expect(outTick(timing, c, 3)).toBe(c + 3 * s);
    // Half way through a second, with 1 left: out at the next full second.
    expect(outTick(timing, c + 4 * s + 15, 1)).toBe(c + 5 * s);
    // In the tick of a loss the loss is already in the word's health.
    expect(outTick(timing, c + 4 * s, 2)).toBe(c + 6 * s);
    // During the countdown nothing is lost yet.
    expect(outTick(timing, 10, 1)).toBe(c + s);
    // Not before the round ends: no loss on its last tick.
    expect(outTick(timing, c, 60)).toBeNull();
    expect(outTick(roundTiming(expandSettings({ starvation: { enabled: false } })), c, 1)).toBeNull();
  });

  it('stops a player who runs out of health in the tick the server would', () => {
    const p = new OwnPredictor(world, timing);
    const c = timing.countdown;
    const s = timing.second;
    p.reconcile(word({ tick: c + 9 * s + 20, x: -20, dir: 'right' }, { health: 1 }), []);
    const out = c + 10 * s;
    p.advanceTo(out, []);
    const atOut = p.current.x;
    expect(atOut).toBeGreaterThan(-20);
    p.advanceTo(out + 12, []);
    expect(p.current.x).toBe(atOut);
    // The server agrees: from the word that says so the player stays there, with no correction.
    p.reconcile(word({ tick: out, x: atOut, dir: 'right' }, { alive: false, health: 0 }), [], 1);
    expect(p.active).toBe(false);
    expect(p.drawable).toBe(true);
    expect(p.drawnX(1)).toBeCloseTo(atOut, 9);
  });

  it('gives up, at a drop, a press its answer should already have come for, and goes on without it', () => {
    const p = new OwnPredictor(world, timing);
    const start = word({ tick: 100, x: 0, y: -5, dir: 'up' });
    p.reconcile(start, []);
    p.advanceTo(105, []);
    p.press('left', 1, 105 * TICK_MS);
    // 13 ticks later, with a round trip of 9, no word has covered it: it never got there.
    p.advanceTo(118, []);
    expect(p.current.dir).toBe('left');
    expect(p.giveUpLost(118 * TICK_MS, 9 * TICK_MS, TICK_MS)).toBe(true);
    expect(p.unacknowledged).toBe(0);
    p.reconcile(start, [], 1);
    expect(p.current.dir).toBe('up');
    expect(p.current.x).toBeCloseTo(0, 9);
    expect(p.tick).toBe(118);
  });

  it('keeps a press whose answer may still be on its way, and gives up one sent just before the drop', () => {
    const p = new OwnPredictor(world, timing);
    p.reconcile(word({ tick: 100, dir: 'up' }), []);
    p.press('left', 1, 100 * TICK_MS);
    // Six ticks on, with a round trip of 9: it most likely got there, and its answer was lost.
    p.advanceTo(106, []);
    expect(p.giveUpLost(106 * TICK_MS, 9 * TICK_MS, TICK_MS)).toBe(false);
    expect(p.unacknowledged).toBe(1);
    // Made two ticks before the drop: still on its way, which a cut loses.
    p.press('down', 2, 106 * TICK_MS);
    p.advanceTo(108, []);
    expect(p.giveUpLost(108 * TICK_MS, 9 * TICK_MS, TICK_MS)).toBe(true);
    expect(p.unacknowledged).toBe(1);
  });

  it('counts how old a press is at a drop in real time, not in predicted ticks', () => {
    // A net-suite run on a busy machine: the press came 402 ms before the drop, with a 351 ms
    // round trip, but the steered prediction ran slow and made only 11 ticks of it, inside the
    // 11.03-tick window, so the press was kept and steered the player for the whole outage.
    const p = new OwnPredictor(world, timing);
    p.reconcile(word({ tick: 150, dir: 'up' }, { lastSeq: 1 }), []);
    p.advanceTo(161, []);
    p.press('right', 2, 8059.7);
    p.advanceTo(170, []);
    // The server's words went on, two ticks past the press's, without it.
    const last = word({ tick: 164, y: -5 + 14 * (8 / 30), dir: 'up' }, { lastSeq: 1 });
    p.reconcile(last, []);
    p.advanceTo(172, []);
    expect(p.current.dir).toBe('right');
    expect(p.giveUpLost(8461.9, 351, TICK_MS)).toBe(true);
    p.reconcile(last, [], 1);
    expect(p.current.dir).toBe('up');
    expect(p.current.x).toBe(0);
  });

  it("gives up a press the server's words show it had not got, whatever the round trip says", () => {
    const p = new OwnPredictor(world, timing);
    p.reconcile(word({ tick: 100, dir: 'up' }), []);
    p.press('left', 1, 100 * TICK_MS);
    // A round trip of 500 ms (an old estimate, say): 9 ticks on, its answer could still be coming.
    p.advanceTo(109, []);
    expect(p.current.dir).toBe('left');
    // Words for two ticks past the press's tick without it: a press can land that late.
    p.reconcile(word({ tick: 103, y: -5 + 3 * (8 / 30), dir: 'up' }), []);
    expect(p.giveUpLost(109 * TICK_MS, 500, TICK_MS)).toBe(false);
    // Three ticks past it: it had not got there.
    p.reconcile(word({ tick: 104, y: -5 + 4 * (8 / 30), dir: 'up' }), []);
    expect(p.giveUpLost(109 * TICK_MS, 500, TICK_MS)).toBe(true);
    expect(p.unacknowledged).toBe(0);
  });

  it('keeps the tick a press lands on when the clock estimate moves', () => {
    const p = new OwnPredictor(world, timing);
    p.lead = 8;
    // The estimate of the server's clock moved 3 ticks later: the lead counted from it is 3 shorter.
    p.shiftLead(-3);
    expect(p.lead).toBe(5);
    p.shiftLead(-10);
    expect(p.lead).toBe(1);
    p.shiftLead(Number.NaN);
    expect(p.lead).toBe(1);
  });
});
