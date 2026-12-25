import { describe, expect, it } from 'vitest';
import { named, place, player, put, run, testGame } from './helpers.js';

const STARVING = { starvation: { enabled: true } };

describe('starvation', () => {
  it('every full second of play each player loses lossPerSecond, and is out at 0', () => {
    const g = testGame({ settings: STARVING });
    expect(player(g, 1).health).toBe(30);
    const { events, positions } = run(g, 30 * 31);
    const health = named(events, 'health').filter((e) => e.seat === 1);
    expect(health.map((e) => e.value)).toEqual(Array.from({ length: 30 }, (_, i) => 29 - i));
    expect(health.slice(0, 2).map((e) => [e.tick, e.t])).toEqual([
      [30, 1],
      [60, 2],
    ]);
    const deaths = named(events, 'death');
    expect(deaths.map((e) => [e.seat, e.t])).toEqual([
      [1, 30],
      [2, 30],
    ]);
    expect(player(g, 1)).toMatchObject({ alive: false, onField: false, health: 0 });
    expect(player(g, 1).rounds[0]!.out).toEqual({ tick: 900, t: 30 });
    expect(positions.at(-1)).toMatchObject({ alive: false, health: 0 });
  });

  it('everyone out ends the game early', () => {
    const g = testGame({ settings: STARVING });
    const { events } = run(g, 30 * 40);
    expect(named(events, 'round_end')).toMatchObject([{ t: 30, value: 'all_out' }]);
    expect(named(events, 'game_end')).toMatchObject([{ t: 30, value: 'all_out' }]);
    expect(g.phase).toBe('ended');
  });

  it('an orange resets health (mode reset)', () => {
    const g = testGame({ settings: STARVING });
    put(g, 2, 5, 5);
    run(g, 30 * 10 + 15);
    put(g, 1, 0, -5);
    place(g, 'orange', 0, -5);
    const { events } = run(g, 1);
    expect(named(events, 'health').filter((e) => e.seat === 1).map((e) => e.value)).toEqual([30]);
    run(g, 15);
    expect(player(g, 1).health).toBe(29);
  });

  it('an orange resets health to maxHealth by default, and a reset never lowers health', () => {
    const big = testGame({ settings: { starvation: { enabled: true, startHealth: 60, maxHealth: 60 } } });
    put(big, 2, 5, 5);
    run(big, 30 * 10);
    expect(player(big, 1).health).toBe(50);
    place(big, 'orange', -5, -5);
    run(big, 1);
    expect(player(big, 1).health).toBe(60);

    const low = testGame({ settings: { starvation: { enabled: true, onOrange: { amount: 20 } } } });
    put(low, 2, 5, 5);
    run(low, 30 * 5);
    place(low, 'orange', -5, -5);
    const { events } = run(low, 1);
    expect(player(low, 1).health).toBe(25);
    expect(named(events, 'health')).toEqual([]);
    expect(player(low, 1).rounds[0]!.eaten).toBe(1);
  });

  it('nobody starves on the tick that ends the round by time', () => {
    const g = testGame({ settings: { starvation: { enabled: true, startHealth: 10 }, rounds: { durationSeconds: 10 } } });
    const { events } = run(g, 30 * 10);
    expect(named(events, 'death')).toEqual([]);
    expect(named(events, 'round_end')).toMatchObject([{ t: 10, value: 'time' }]);
    expect(player(g, 1)).toMatchObject({ alive: true, health: 1 });
  });

  it('an orange adds health up to maxHealth (mode add)', () => {
    const g = testGame({ settings: { starvation: { enabled: true, onOrange: { mode: 'add', amount: 10 } } } });
    put(g, 2, 5, 5);
    run(g, 30 * 15);
    expect(player(g, 1).health).toBe(15);
    place(g, 'orange', -5, -5);
    run(g, 1);
    expect(player(g, 1).health).toBe(25);
    place(g, 'orange', -5, -5);
    run(g, 1);
    expect(player(g, 1).health).toBe(30);
  });

  it('a player who is out no longer blocks or takes items', () => {
    const g = testGame({ settings: STARVING });
    put(g, 1, 0, -5);
    put(g, 2, -3, -5);
    player(g, 1).health = 1;
    const { events } = run(g, 30);
    expect(named(events, 'death').map((e) => e.seat)).toEqual([1]);
    place(g, 'orange', 0, -5);
    run(g, 30, [{ seat: 2, kind: 'dir', dir: 'right', seq: 1 }]);
    expect(player(g, 2).x).toBeGreaterThan(3);
    expect(player(g, 2).rounds[0]!.eaten).toBe(1);
    expect(player(g, 1).rounds[0]!.eaten).toBe(0);
  });

  it('with starvation off nobody has health or goes out', () => {
    const g = testGame();
    const { events, positions } = run(g, 30 * 300 + 5);
    expect(player(g, 1).health).toBeNull();
    expect(named(events, 'death')).toEqual([]);
    expect(named(events, 'game_end')).toMatchObject([{ t: 300, value: 'time' }]);
    expect(positions[0]!.health).toBeNull();
  });
});
