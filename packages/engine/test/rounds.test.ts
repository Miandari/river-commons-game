import { describe, expect, it } from 'vitest';
import { step, summarize, type SettingsInput } from '../src/index.js';
import { merge, named, place, player, press, put, run, testGame } from './helpers.js';

const short = (extra: SettingsInput = {}) => merge({ rounds: { durationSeconds: 10 } }, extra) as SettingsInput;

describe('countdown', () => {
  it('players are visible and frozen; presses count; play starts at t = 0', () => {
    const g = testGame({ settings: short({ rounds: { countdownSeconds: 2 } }) });
    put(g, 2, 5, 5);
    const first = run(g, 1, [press(1, 'right')]);
    expect(named(first.events, 'game_start')).toMatchObject([{ round: 1, tick: 0, t: -2 }]);
    expect(named(first.events, 'move')).toMatchObject([{ tick: 1, extra: { queued: false } }]);
    expect(named(first.events, 'move')[0]!.t).toBeCloseTo(-59 / 30, 12);
    const countdown = run(g, 59);
    expect(player(g, 1)).toMatchObject({ x: -5, dir: 'right' });
    expect(named(countdown.events, 'round_start')).toMatchObject([{ round: 1, tick: 60, t: 0, value: 1 }]);
    expect(g.phase).toBe('playing');
    run(g, 1);
    expect(player(g, 1).x).toBeCloseTo(-5 + 8 / 30, 12);
  });

  it('without a countdown play starts at once', () => {
    const g = testGame();
    expect(g.phase).toBe('playing');
    expect(named(run(g, 1).events, 'round_start')).toMatchObject([{ tick: 0, t: 0 }]);
  });
});

describe('end by time', () => {
  it('the round and the game end when time is up, and nothing happens after', () => {
    const g = testGame({ settings: short() });
    const { events } = run(g, 300);
    expect(named(events, 'round_end')).toMatchObject([{ tick: 300, t: 10, value: 'time' }]);
    expect(named(events, 'game_end')).toMatchObject([{ tick: 300, t: 10, value: 'time' }]);
    expect(g.phase).toBe('ended');
    const before = structuredClone(g);
    expect(step(g, [press(1, 'up')])).toEqual({ events: [], positions: [] });
    expect(g).toEqual(before);
  });
});

describe('several rounds', () => {
  const two = (extra: SettingsInput = {}) =>
    short(merge({ rounds: { count: 2, breakSeconds: 1, countdownSeconds: 1 }, trash: { initial: 2 } }, extra) as SettingsInput);

  it('a break follows each round but the last, then the field is reset', () => {
    const g = testGame({ settings: two() });
    put(g, 1, 0, -5, 'right');
    place(g, 'orange', 3, -5);
    const round1 = run(g, 30 + 300);
    expect(named(round1.events, 'round_end')).toMatchObject([{ round: 1, tick: 330, value: 'time' }]);
    expect(g.phase).toBe('break');
    expect(player(g, 1).score).toBe(1);
    const breakTime = run(g, 30, [press(1, 'up')]);
    expect(named(breakTime.events, 'move')).toMatchObject([{ extra: { queued: false, ignored: 'break' } }]);
    expect(breakTime.positions).toEqual([]);
    expect(g).toMatchObject({ phase: 'countdown', round: 2, tick: 0 });
    expect(named(breakTime.events, 'trash_appears')).toMatchObject([{ round: 2, tick: 0 }, { round: 2, tick: 0 }]);
    expect(g.items.filter((i) => i.kind === 'orange')).toEqual([]);
    expect(player(g, 1)).toMatchObject({ x: -5, y: -5, dir: null, score: 1 });
    const round2 = run(g, 330);
    expect(named(round2.events, 'game_end')).toMatchObject([{ round: 2, value: 'time' }]);
    expect(player(g, 1).rounds.map((r) => r.score)).toEqual([1, 0]);
  });

  it('scores start again each round without carryScores', () => {
    const g = testGame({ settings: two({ rounds: { carryScores: false } }) });
    put(g, 1, 0, -5);
    place(g, 'orange', 0, -5);
    run(g, 31);
    expect(player(g, 1).score).toBe(1);
    run(g, 300 + 30);
    expect(player(g, 1).score).toBe(0);
    expect(player(g, 1).rounds.map((r) => r.score)).toEqual([1, 0]);
    expect(summarize(g).players[0]).toMatchObject({ score: 0, total: 1, eaten: 1 });
  });

  it('players who were out come back with full health if reviveEachRound', () => {
    const g = testGame({ settings: two({ starvation: { enabled: true, startHealth: 3, maxHealth: 30 } }) });
    const round1 = run(g, 30 + 90);
    expect(named(round1.events, 'round_end')).toMatchObject([{ value: 'all_out', t: 3 }]);
    expect(g.phase).toBe('break');
    const restart = run(g, 30);
    expect(g.round).toBe(2);
    expect(player(g, 1)).toMatchObject({ alive: true, onField: true, health: 3 });
    expect(named(restart.events, 'health')).toMatchObject([{ round: 2, value: 3 }, { round: 2, value: 3 }]);
  });

  it('health events at the start of a round are logged where the player now starts', () => {
    const g = testGame({ settings: two({ starvation: { enabled: true } }) });
    put(g, 1, 0, -5, 'right');
    run(g, 30 + 300);
    expect(player(g, 1).x).not.toBe(-5);
    const restart = run(g, 30);
    const reset = named(restart.events, 'health').filter((e) => e.seat === 1);
    expect(reset).toMatchObject([{ round: 2, tick: 0, value: 30, x: -5, y: -5 }]);
  });

  it('without reviveEachRound, the game ends when nobody is left', () => {
    const g = testGame({ settings: two({ starvation: { enabled: true, startHealth: 3, reviveEachRound: false } }) });
    const { events } = run(g, 200);
    expect(named(events, 'game_end')).toMatchObject([{ round: 1, value: 'all_out' }]);
  });

  it('with whenOut: leave, a player who ran out stays out in later rounds, even with reviveEachRound', () => {
    const g = testGame({ settings: two({ starvation: { enabled: true, startHealth: 3, whenOut: 'leave', reviveEachRound: true } }) });
    put(g, 2, 5, -5);
    run(g, 30 + 60);
    place(g, 'orange', 5, -5);
    const round1 = run(g, 30 + 240);
    expect(named(round1.events, 'death').map((e) => e.seat)).toEqual([1]);
    expect(named(round1.events, 'round_end')).toMatchObject([{ round: 1, value: 'time' }]);
    const round2 = run(g, 30 + 330);
    expect(g.round).toBe(2);
    // Seat 1 is never on the field in round 2: no second death, and its samples say not alive.
    expect(named(round2.events, 'death').map((e) => e.seat)).toEqual([2]);
    expect(round2.positions.filter((p) => p.seat === 1 && p.round === 2).every((p) => !p.alive)).toBe(true);
    expect(named(round2.events, 'health').filter((e) => e.seat === 1)).toEqual([]);
    const seat1 = summarize(g).players.find((p) => p.seat === 1)!;
    expect(seat1.rounds.map((r) => r.out !== null)).toEqual([true, false]);
    expect(seat1.alive).toBe(false);
  });

  it('with whenOut: leave, a round that ends with everyone out ends the game, so no empty round is played', () => {
    const g = testGame({ settings: two({ starvation: { enabled: true, startHealth: 3, whenOut: 'leave', reviveEachRound: true } }) });
    const { events } = run(g, 30 + 200);
    expect(named(events, 'round_end')).toMatchObject([{ round: 1, value: 'all_out' }]);
    expect(named(events, 'game_end')).toMatchObject([{ round: 1, value: 'all_out' }]);
    expect(g.phase).toBe('ended');
    expect(g.round).toBe(1);
  });

  it('without reviveEachRound, players who were out stay out in the next round', () => {
    const g = testGame({ settings: two({ starvation: { enabled: true, startHealth: 3, reviveEachRound: false } }) });
    put(g, 2, 5, -5);
    run(g, 30 + 60);
    place(g, 'orange', 5, -5);
    run(g, 30 + 240);
    expect(player(g, 1).alive).toBe(false);
    expect(player(g, 2).alive).toBe(true);
    run(g, 30);
    expect(g.round).toBe(2);
    expect(player(g, 1)).toMatchObject({ alive: false, onField: false });
  });
});

describe('position samples', () => {
  it('fall on the play clock, every tenth of a second, whatever the countdown', () => {
    const g = testGame({ settings: short({ rounds: { countdownSeconds: 2.25 } }) });
    const { positions } = run(g, 120);
    const times = [...new Set(positions.map((p) => p.t))];
    expect(times.every((t) => Math.abs(t * 10 - Math.round(t * 10)) < 1e-9)).toBe(true);
    expect(times.filter((t) => t >= 0).slice(0, 3).map((t) => Math.round(t * 10) / 10)).toEqual([0, 0.1, 0.2]);
  });

  it('come 10 times a second for every player, in the countdown and in play', () => {
    const g = testGame({ settings: short({ rounds: { countdownSeconds: 1 } }) });
    const { positions } = run(g, 60);
    expect(positions).toHaveLength(20 * 2);
    expect(positions.slice(0, 2)).toMatchObject([
      { round: 1, tick: 3, t: -0.9, player_id: 'test-p1', x: -5, y: -5, dir: '', alive: true, connected: true, health: null },
      { tick: 3, player_id: 'test-p2' },
    ]);
  });
});
