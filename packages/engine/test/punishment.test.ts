import { describe, expect, it } from 'vitest';
import { eventsVisibleTo, publicView, type SettingsInput } from '../src/index.js';
import { merge, named, player, press, punish, put, run, testGame } from './helpers.js';

const control = (seat: number, kind: 'disconnect' | 'reconnect') => ({ seat, kind: 'control' as const, control: kind });

const ON = { punishment: { enabled: true } };

function game(extra: SettingsInput = {}, seats = 3) {
  const g = testGame({ settings: merge(ON, extra) as SettingsInput, seats: Array.from({ length: seats }, (_, i) => ({ seat: i + 1, connected: true })) });
  put(g, 1, 0, -5);
  put(g, 2, 9, 5);
  if (seats > 2) put(g, 3, -9, 5);
  return g;
}

describe('punishment', () => {
  it('targets the nearest other player within range (centre to centre)', () => {
    const g = game();
    put(g, 2, 2.9, -5);
    put(g, 3, 0, -2.5);
    const { events } = run(g, 1, [punish(1)]);
    expect(named(events, 'punish')).toMatchObject([
      { seat: 1, player_id: 'test-p1', value: 'test-p3', extra: { target: 3, distance: 2.5 } },
    ]);
  });

  it('with nobody in range nothing happens, the press is logged and no cooldown is used', () => {
    const g = game();
    put(g, 2, 3.1, -5);
    const miss = run(g, 1, [punish(1)]).events;
    expect(named(miss, 'punish_miss')).toMatchObject([{ seat: 1, extra: { reason: 'no_target' } }]);
    expect(named(miss, 'punish')).toEqual([]);
    put(g, 2, 2, -5);
    expect(named(run(g, 1, [punish(1)]).events, 'punish')).toHaveLength(1);
  });

  it('the punisher pays the cost and the target gets the effect, below zero if need be', () => {
    const g = game({ punishment: { cost: { points: 1 }, effect: { points: 3, freezeSeconds: 0 } } });
    put(g, 2, 1.5, -5);
    run(g, 1, [punish(1)]);
    expect([player(g, 1).score, player(g, 2).score]).toEqual([-1, -3]);
    expect(player(g, 2).rounds[0]!.score).toBe(-3);
  });

  it('health cost and effect go through the health rules, down to being out', () => {
    const g = game({ starvation: { enabled: true }, punishment: { cost: { health: 5 }, effect: { health: 40, freezeSeconds: 0 } } });
    put(g, 2, 1.5, -5);
    const { events } = run(g, 1, [punish(1)]);
    expect(named(events, 'health').map((e) => [e.seat, e.value])).toEqual([
      [1, 25],
      [2, 0],
    ]);
    expect(named(events, 'death').map((e) => e.seat)).toEqual([2]);
    expect(named(events, 'punish')[0]!.extra).toMatchObject({ cost: { points: 0, health: 5 }, effect: { health: 40 } });
  });

  it('a cooldown must pass between uses', () => {
    const g = game({ punishment: { cooldownSeconds: 5, effect: { freezeSeconds: 0 } } });
    put(g, 2, 1.5, -5);
    expect(named(run(g, 1, [punish(1)]).events, 'punish')).toHaveLength(1);
    expect(named(run(g, 1, [punish(1)]).events, 'punish_miss')).toMatchObject([{ extra: { reason: 'cooldown' } }]);
    run(g, 147);
    expect(named(run(g, 1, [punish(1)]).events, 'punish_miss')).toHaveLength(1);
    expect(named(run(g, 1, [punish(1)]).events, 'punish')).toHaveLength(1);
  });

  it('a freeze stops movement for freezeSeconds; presses meanwhile work as usual', () => {
    const g = game({ punishment: { effect: { freezeSeconds: 3 } } });
    put(g, 2, 1.5, -5, 'right');
    run(g, 1, [punish(1)]);
    const frozenAt = player(g, 2).x;
    expect(publicView(g).players[1]!.frozen).toBe(true);
    run(g, 30, [press(2, 'up')]);
    expect(player(g, 2)).toMatchObject({ x: frozenAt, dir: 'up' });
    const { events } = run(g, 61);
    expect(named(events, 'freeze_end')).toMatchObject([{ seat: 2, tick: 91 }]);
    expect(player(g, 2).y).toBeCloseTo(-5 + 2 * (8 / 30), 12);
    expect(publicView(g).players[1]!.frozen).toBe(false);
  });

  it('one tick punishes at most once, even with no cooldown', () => {
    const g = game({ punishment: { cooldownSeconds: 0, effect: { points: 1, freezeSeconds: 0 } } });
    put(g, 2, 1.5, -5);
    const burst = run(g, 1, [punish(1), punish(1), punish(1), punish(1), punish(1)]).events;
    expect(named(burst, 'punish')).toHaveLength(1);
    expect(named(burst, 'punish_miss').map((e) => e.extra!.reason)).toEqual(['cooldown', 'cooldown', 'cooldown', 'cooldown']);
    expect(player(g, 2).score).toBe(-1);
    expect(named(run(g, 1, [punish(1)]).events, 'punish')).toHaveLength(1);
  });

  it('a freeze that outlasts the round ends with it', () => {
    const g = game({ rounds: { durationSeconds: 2 }, punishment: { effect: { freezeSeconds: 3 } } });
    put(g, 2, 1.5, -5);
    run(g, 30);
    const { events } = run(g, 30, [punish(1)]);
    expect(named(events, 'punish')).toHaveLength(1);
    expect(named(events, 'freeze_end')).toMatchObject([{ seat: 2, tick: 60, extra: { reason: 'round_end' } }]);
    expect(events.filter((e) => e.tick === 60).map((e) => e.event)).toEqual(['round_end', 'freeze_end', 'game_end']);
  });

  it('a frozen player who is knocked out is no longer frozen', () => {
    const g = game({ starvation: { enabled: true }, punishment: { effect: { health: 30, freezeSeconds: 3 } } });
    put(g, 2, 1.5, -5);
    const { events } = run(g, 1, [punish(1)]);
    expect(named(events, 'death').map((e) => e.seat)).toEqual([2]);
    expect(named(events, 'freeze_end')).toMatchObject([{ seat: 2, tick: 1, extra: { reason: 'out' } }]);
    expect(publicView(g).players[1]).toMatchObject({ alive: false, frozen: false });
    expect(named(run(g, 120).events, 'freeze_end')).toEqual([]);
  });

  it('a freeze of a player hidden while away ends on time', () => {
    const g = game({ disconnect: { avatarWhileAway: 'hide' }, punishment: { effect: { freezeSeconds: 1 } } });
    put(g, 2, 1.5, -5);
    run(g, 1, [punish(1)]);
    run(g, 1, [control(2, 'disconnect')]);
    const { events } = run(g, 60);
    expect(named(events, 'freeze_end')).toMatchObject([{ seat: 2, tick: 31, extra: null }]);
    run(g, 1, [control(2, 'reconnect')]);
    expect(publicView(g).players[1]!.frozen).toBe(false);
  });

  it('only the leader may punish when who is leader', () => {
    const g = game({ group: { size: 4, min: 3 }, punishment: { who: 'leader', leaderSeat: 2 } });
    put(g, 2, 1.5, -5);
    expect(named(run(g, 1, [punish(1)]).events, 'punish_miss')).toMatchObject([{ extra: { reason: 'not_allowed' } }]);
    expect(named(run(g, 1, [punish(2)]).events, 'punish')).toMatchObject([{ seat: 2, value: 'test-p1' }]);
  });

  it('presses do nothing when punishment is off or before play', () => {
    const off = testGame();
    put(off, 1, 0, -5);
    put(off, 2, 1, -5);
    expect(run(off, 1, [punish(1)]).events.filter((e) => e.event.startsWith('punish'))).toEqual([]);
    const counting = game({ rounds: { countdownSeconds: 1 } });
    put(counting, 2, 1, -5);
    const { events } = run(counting, 1, [punish(1)]);
    expect(events.filter((e) => e.event.startsWith('punish'))).toEqual([]);
  });

  it('reveal decides who is told who punished', () => {
    for (const reveal of ['none', 'target', 'everyone'] as const) {
      const g = game({ punishment: { reveal } });
      put(g, 2, 1.5, -5);
      const events = run(g, 1, [punish(1)]).events.filter((e) => e.event === 'punish');
      const seen = (seat: number) => eventsVisibleTo(g, events, seat);
      expect(seen(1)[0]!.player_id).toBe('test-p1');
      expect(seen(2)).toHaveLength(1);
      expect(seen(2)[0]!.player_id).toBe(reveal === 'none' ? '' : 'test-p1');
      expect(seen(2)[0]!.value).toBe('test-p2');
      expect(seen(3)).toHaveLength(reveal === 'everyone' ? 1 : 0);
      expect(eventsVisibleTo(g, events, null)).toEqual(events);
    }
  });
});
