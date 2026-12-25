import { describe, expect, it } from 'vitest';
import { named, place, player, put, run, testGame } from './helpers.js';

describe('touches', () => {
  it('an item whose rectangle overlaps the circle is taken, with its id and position logged', () => {
    const g = testGame();
    put(g, 1, 0, -5);
    put(g, 2, 5, 5);
    const orange = place(g, 'orange', 1, -5);
    const { events } = run(g, 1);
    expect(named(events, 'eat')).toMatchObject([
      { seat: 1, player_id: 'test-p1', x: 0, y: -5, extra: { item: orange.id, x: 1, y: -5 } },
    ]);
    expect(player(g, 1).score).toBe(1);
    expect(g.items).toEqual([]);
  });

  it('uses the exact circle against rectangle test', () => {
    const g = testGame();
    put(g, 1, 1 - 0.75 - 0.7, -5); // just touching: not an overlap
    put(g, 2, 5, 5);
    place(g, 'orange', 1, -5);
    run(g, 1);
    expect(g.items).toHaveLength(1);
    put(g, 1, 1 - 0.75 - 0.69, -5);
    run(g, 1);
    expect(g.items).toHaveLength(0);
    put(g, 1, 0, 0);
    place(g, 'trash', 1, 1); // corner: 0.5 from each edge, 0.71 from the corner
    run(g, 1);
    expect(g.items).toHaveLength(1);
    put(g, 1, 0.1, 0.1);
    run(g, 1);
    expect(g.items).toHaveLength(0);
  });

  it('when two players touch the same item, the closer centre gets it', () => {
    const g = testGame();
    put(g, 1, -0.9, -5);
    put(g, 2, 1, -5);
    place(g, 'orange', 0, -5);
    const { events } = run(g, 1);
    expect(named(events, 'eat').map((e) => e.seat)).toEqual([1]);
  });

  it('a tie goes to the earlier player in this tick rotation', () => {
    const g = testGame();
    put(g, 1, -1, -5);
    put(g, 2, 1, -5);
    place(g, 'orange', 0, -5);
    // Tick 1: the rotation starts at seat 2.
    expect(named(run(g, 1).events, 'eat').map((e) => e.seat)).toEqual([2]);
    place(g, 'orange', 0, -5);
    // Tick 2: it starts at seat 1.
    expect(named(run(g, 1).events, 'eat').map((e) => e.seat)).toEqual([1]);
  });

  it('takes several items in one tick and scores each by kind', () => {
    const g = testGame({ settings: { points: { orange: 2, trash: 0.5 } } });
    put(g, 1, 0, -5);
    put(g, 2, 5, 5);
    place(g, 'orange', 1, -5);
    place(g, 'orange', -1, -5);
    place(g, 'trash', 0, -4);
    const { events } = run(g, 1);
    expect(named(events, 'eat')).toHaveLength(2);
    expect(named(events, 'clean')).toHaveLength(1);
    expect(player(g, 1).score).toBe(4.5);
    expect(player(g, 1).rounds[0]).toMatchObject({ eaten: 2, cleaned: 1, score: 4.5 });
  });

  it('items stacked on one cell all go to the same player', () => {
    const g = testGame({ settings: { spawn: { avoidOverlap: false } } });
    put(g, 1, 0, -5);
    put(g, 2, 5, 5);
    place(g, 'orange', 0, -5);
    place(g, 'orange', 0, -5);
    expect(named(run(g, 1).events, 'eat').map((e) => e.seat)).toEqual([1, 1]);
  });
});
