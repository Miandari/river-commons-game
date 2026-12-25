import { describe, expect, it } from 'vitest';
import { buildLayout, cellX, cellY, countedTrash, createGame, expandSettings, parseMap, type MapInput, type SettingsInput } from '../src/index.js';
import { placeItem, removeItem } from '../src/items.js';
import { loadMap } from '../src/node.js';
import { seedStream, randomInt } from '../src/rng.js';
import { merge, named, place, QUIET, run, SMALL_MAP, testGame } from './helpers.js';

const EVERY_SECOND = { interval: { min: 1, max: 1 } };
type GrowthInput = NonNullable<NonNullable<SettingsInput['oranges']>['growth']>;

describe('timing', () => {
  it('the first spawn comes one interval after play starts, then one interval after each', () => {
    const g = testGame({ settings: { rounds: { countdownSeconds: 2 }, trash: EVERY_SECOND } });
    const { events } = run(g, 60 + 95);
    expect(named(events, 'trash_appears').map((e) => [e.tick, e.t])).toEqual([
      [90, 1],
      [120, 2],
      [150, 3],
    ]);
  });

  it('intervals are drawn uniformly from [min, max] seconds', () => {
    const g = testGame({ settings: { rounds: { durationSeconds: 1000 }, trash: { interval: { min: 1, max: 2 } }, spawn: { avoidOverlap: false } } });
    const ticks = named(run(g, 30 * 600).events, 'trash_appears').map((e) => e.tick);
    const gaps = ticks.slice(1).map((t, i) => t - ticks[i]!);
    expect(Math.min(...gaps)).toBe(30);
    expect(Math.max(...gaps)).toBe(60);
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    expect(mean).toBeGreaterThan(43);
    expect(mean).toBeLessThan(47);
  });

  it('places items on whole-number cells in their own region', () => {
    const g = testGame({ settings: { trash: EVERY_SECOND, oranges: EVERY_SECOND } });
    const { events } = run(g, 30 * 20);
    for (const e of named(events, 'trash_appears')) {
      expect(Number.isInteger(e.x) && Number.isInteger(e.y)).toBe(true);
      expect(e.y).toBeGreaterThanOrEqual(4);
    }
    for (const e of named(events, 'orange_appears')) expect(e.y).toBeLessThanOrEqual(0);
  });

  it('perSpawn items come at each spawn', () => {
    const g = testGame({ settings: { trash: { ...EVERY_SECOND, perSpawn: 3 } } });
    expect(named(run(g, 30).events, 'trash_appears')).toHaveLength(3);
  });

  it('initial items are placed at tick 0 of the round', () => {
    const g = testGame({ settings: { rounds: { countdownSeconds: 2 }, trash: { initial: 3 }, oranges: { initial: 4 } } });
    expect(g.items).toHaveLength(7);
    const { events } = run(g, 1);
    expect(named(events, 'trash_appears').map((e) => [e.round, e.tick, e.t])).toEqual(Array(3).fill([1, 0, -2]));
    expect(named(events, 'orange_appears')).toHaveLength(4);
  });
});

describe('orange growth', () => {
  function growthGame(growth: GrowthInput, trash: number, map: MapInput = SMALL_MAP) {
    const g = testGame({ map, settings: { rounds: { durationSeconds: 1000 }, oranges: { ...EVERY_SECOND, growth }, spawn: { avoidOverlap: false } } });
    for (let i = 0; i < trash; i++) place(g, 'trash', -9 + (i % 19), 4 + Math.floor(i / 19));
    return g;
  }

  it('limit: oranges grow only while the counted trash is maxTrash or less', () => {
    const atLimit = run(growthGame({ mode: 'limit', maxTrash: 5 }, 5), 30 * 5).events;
    expect(named(atLimit, 'orange_appears')).toHaveLength(5);
    const over = run(growthGame({ mode: 'limit', maxTrash: 5 }, 6), 30 * 5).events;
    expect(named(over, 'orange_appears')).toHaveLength(0);
    expect(named(over, 'spawn_skipped')).toMatchObject(Array(5).fill({ value: 'growth_rule', extra: { kind: 'orange', trash: 6 } }));
  });

  it('linear: the chance falls in a straight line from fullAtTrash to zeroAtTrash', () => {
    const linear = { mode: 'linear', fullAtTrash: 0, zeroAtTrash: 10 } as const;
    const grown = (trash: number) => named(run(growthGame(linear, trash), 30 * 400).events, 'orange_appears').length;
    expect(grown(0)).toBe(400);
    expect(grown(10)).toBe(0);
    expect(grown(14)).toBe(0);
    const half = grown(5);
    expect(half).toBeGreaterThan(160);
    expect(half).toBeLessThan(240);
    const most = grown(2);
    expect(most).toBeGreaterThan(290);
    expect(most).toBeLessThan(350);
  });

  it('always: trash does not matter', () => {
    expect(named(run(growthGame({ mode: 'always' }, 30), 30 * 5).events, 'orange_appears')).toHaveLength(5);
  });

  it('a skipped spawn still uses up its interval', () => {
    const g = growthGame({ mode: 'limit', maxTrash: 0 }, 1);
    const first = run(g, 30 * 3).events;
    expect(named(first, 'spawn_skipped').map((e) => e.tick)).toEqual([30, 60, 90]);
  });

  it('each orchard counts only the rivers that feed it', () => {
    const map = loadMap('two-orchards');
    const settings = expandSettings(merge(QUIET, { oranges: EVERY_SECOND }) as never);
    const g = createGame(settings, map, [{ seat: 1 }], 3);
    for (let i = 0; i < 6; i++) place(g, 'trash', -20 + i, 10); // dirty the west river only
    const west = 0;
    const east = 1;
    expect([countedTrash(g, west), countedTrash(g, east)]).toEqual([6, 0]);
    const { events } = run(g, 30 * 200);
    expect(named(events, 'orange_appears').every((e) => e.x! >= 2)).toBe(true);
    expect(named(events, 'orange_appears').length).toBeGreaterThan(70);
    expect(named(events, 'spawn_skipped').every((e) => e.extra!.region === 'orchard-west')).toBe(true);
  });
});

describe('free cells', () => {
  const TINY_RIVER: MapInput = { ...SMALL_MAP, rivers: [{ id: 'river', xMin: 0, xMax: 1, yMin: 6, yMax: 6 }] };

  it('with avoidOverlap a spawn never lands on an occupied cell, and is skipped when none is free', () => {
    const g = testGame({ map: TINY_RIVER, settings: { trash: EVERY_SECOND } });
    const { events } = run(g, 30 * 3);
    const placed = named(events, 'trash_appears').map((e) => `${e.x},${e.y}`);
    expect(placed.sort()).toEqual(['0,6', '1,6']);
    expect(named(events, 'spawn_skipped')).toMatchObject([{ tick: 90, value: 'no_free_cell', extra: { kind: 'trash' } }]);
  });

  it('without avoidOverlap items may share a cell', () => {
    const g = testGame({ map: TINY_RIVER, settings: { trash: EVERY_SECOND, spawn: { avoidOverlap: false } } });
    expect(named(run(g, 30 * 5).events, 'trash_appears')).toHaveLength(5);
  });

  it('a region is picked in proportion to its free cells', () => {
    const map: MapInput = {
      ...SMALL_MAP,
      rivers: [
        { id: 'narrow', xMin: -9, xMax: 9, yMin: 4, yMax: 4 },
        { id: 'wide', xMin: -9, xMax: 9, yMin: 6, yMax: 8 },
      ],
    };
    const g = testGame({ map, settings: { rounds: { durationSeconds: 2000 }, trash: EVERY_SECOND, spawn: { avoidOverlap: false } } });
    const ys = named(run(g, 30 * 1200).events, 'trash_appears').map((e) => e.y);
    const narrowShare = ys.filter((y) => y === 4).length / ys.length;
    expect(narrowShare).toBeGreaterThan(0.2);
    expect(narrowShare).toBeLessThan(0.3);
  });

  it('the free lists always match the items on the field', () => {
    const settings = expandSettings(merge(QUIET, { spawn: { avoidOverlap: false } }) as never);
    const map = parseMap(SMALL_MAP);
    const g = createGame(settings, map, [{ seat: 1 }], 1);
    const ctx = { state: g, events: [] };
    const layout = buildLayout(map, settings);
    const rng = seedStream(9, 'test');
    for (let i = 0; i < 2000; i++) {
      if (g.items.length && randomInt(rng, 2) === 0) removeItem(g, g.items[randomInt(rng, g.items.length)]!);
      else {
        const region = layout.regions[randomInt(rng, 2)]!;
        placeItem(ctx, region.item, region.cells[randomInt(rng, region.cells.length)]!);
      }
    }
    layout.regions.forEach((region, r) => {
      const occupied = new Set(g.items.filter((it) => it.kind === region.item).map((it) => it.cell));
      const expected = region.cells.filter((c) => !occupied.has(c)).sort((a, b) => a - b);
      expect([...g.cells.free[r]!].sort((a, b) => a - b)).toEqual(expected);
      g.cells.free[r]!.forEach((cell, i) => expect(g.cells.slot[cell]).toBe(i));
      expect(g.cells.held[r]).toBe(g.items.filter((it) => it.kind === region.item && layout.regionOfCell[it.cell] === r).length);
    });
    for (const item of g.items) expect([cellX(layout, item.cell), cellY(layout, item.cell)]).toEqual([item.x, item.y]);
  });
});
