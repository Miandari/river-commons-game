import { describe, expect, it } from 'vitest';
import { buildLayout, cellIndex, cellX, cellY, checkMap, checkReferences, DEFAULT_SETTINGS, expandSettings, parseMap, regionAt, type MapInput } from '../src/index.js';
import { startAreas } from '../src/map/index.js';
import { loadMap } from '../src/node.js';
import { SMALL_MAP } from './helpers.js';

const problemsOf = (input: unknown) => {
  const checked = checkMap(input);
  if (checked.ok) throw new Error('expected problems');
  return checked.problems;
};

describe('open-field', () => {
  const map = loadMap('open-field');
  const layout = buildLayout(map, DEFAULT_SETTINGS);

  it('reproduces the 2023 field', () => {
    expect([layout.cols, layout.rows]).toEqual([56, 29]);
    expect(map.bounds).toEqual({ xMin: -27.45, xMax: 28.45, yMin: -14.45, yMax: 14.45 });
    const [orchard, river] = layout.regions;
    expect(orchard).toMatchObject({ id: 'orchard', kind: 'orchard', item: 'orange' });
    expect(orchard!.cells).toHaveLength(56 * 17);
    expect(river!.cells).toHaveLength(56 * 9);
    expect(orchard!.feeds).toEqual([1]);
  });

  it('converts between cells and world coordinates', () => {
    const cell = cellIndex(layout, 28, 14);
    expect(cell).toBe(56 * 29 - 1);
    expect([cellX(layout, cell), cellY(layout, cell)]).toEqual([28, 14]);
    expect(cellIndex(layout, 29, 0)).toBe(-1);
    expect(regionAt(layout, 0, 4)).toBeUndefined();
    expect(regionAt(layout, 0, 5.6)?.id).toBe('river');
    expect(regionAt(layout, -27.45, -14.45)?.id).toBe('orchard');
  });
});

describe('other maps', () => {
  it('two-orchards: each orchard counts only its own river', () => {
    const layout = buildLayout(loadMap('two-orchards'), DEFAULT_SETTINGS);
    const ids = layout.regions.map((r) => r.id);
    expect(ids).toEqual(['orchard-west', 'orchard-east', 'river-west', 'river-east']);
    expect(layout.regions[0]!.feeds.map((i) => ids[i])).toEqual(['river-west']);
    expect(layout.regions[1]!.feeds.map((i) => ids[i])).toEqual(['river-east']);
  });

  it('inner-walls: no item may appear where it would overlap a wall', () => {
    const map = loadMap('inner-walls');
    const layout = buildLayout(map, DEFAULT_SETTINGS);
    const orchard = layout.regions[0]!;
    const rock = map.walls[3]!;
    const blocked = orchard.cells.filter((c) => {
      const x = cellX(layout, c);
      const y = cellY(layout, c);
      return x + 0.75 > rock.xMin && x - 0.75 < rock.xMax && y + 0.75 > rock.yMin && y - 0.75 < rock.yMax;
    });
    expect(blocked).toEqual([]);
    expect(orchard.cells.length).toBe(56 * 17 - 2 * 5 * 5);
    expect(layout.regions[1]!.cells).toHaveLength(56 * 9);
  });

  it('start areas follow starts.in', () => {
    const map = parseMap({ ...SMALL_MAP, starts: { mode: 'random', in: ['river'] } });
    expect(startAreas(map, buildLayout(map, DEFAULT_SETTINGS))).toEqual([{ xMin: -9, xMax: 9, yMin: 4, yMax: 9 }]);
    const everywhere = parseMap({ ...SMALL_MAP, starts: { mode: 'random', in: 'everywhere' } });
    expect(startAreas(everywhere, buildLayout(everywhere, DEFAULT_SETTINGS))).toEqual([everywhere.bounds]);
  });
});

describe('map validation', () => {
  const base = SMALL_MAP;

  it('rejects overlapping regions and unknown ids', () => {
    expect(problemsOf({ ...base, rivers: [{ id: 'river', xMin: -9, xMax: 9, yMin: 0, yMax: 9 }] })).toEqual([
      'rivers[1]: overlaps "orchard"; orchards and rivers may not share cells',
    ]);
    expect(problemsOf({ ...base, orchards: [{ ...base.orchards[0]!, rivers: ['lake'] }] })).toEqual([
      'orchards[1].rivers[1]: there is no river with the id "lake"',
    ]);
    expect(problemsOf({ ...base, rivers: [{ id: 'orchard', xMin: -9, xMax: 9, yMin: 4, yMax: 9 }] })).toEqual([
      'rivers[1].id: the id "orchard" is used twice; every orchard and river needs its own id',
    ]);
  });

  it('rejects regions outside the grid or out of reach', () => {
    expect(problemsOf({ ...base, rivers: [{ id: 'river', xMin: -9, xMax: 12, yMin: 4, yMax: 9 }] })).toEqual([
      'rivers[1]: must lie inside cells',
    ]);
    const narrow: MapInput = { ...base, bounds: { xMin: -8, xMax: 9.45, yMin: -9.45, yMax: 9.45 } };
    expect(problemsOf(narrow)).toEqual([
      'orchards[1]: has cells outside bounds, where no player can reach them',
      'rivers[1]: has cells outside bounds, where no player can reach them',
    ]);
  });

  it('rejects bad rectangles, start points and missing parts in plain words', () => {
    expect(problemsOf({ ...base, walls: [{ xMin: 1, xMax: 1, yMin: 0, yMax: 2 }] })).toEqual([
      'walls[1]: xMin must be less than xMax and yMin less than yMax',
    ]);
    expect(problemsOf({ ...base, walls: [{ xMin: -6, xMax: -4, yMin: -6, yMax: -4 }] })).toEqual(['starts.points[1]: lies inside a wall']);
    expect(problemsOf({ ...base, rivers: [] })).toEqual(['rivers: must list at least 1 entry']);
    expect(problemsOf({ ...base, cells: { xMin: -9, xMax: 9, yMin: -9 } })).toEqual(['cells.yMax: is missing; it must be a number']);
  });

  it('checks with the condition that a full group can start', () => {
    const settings = expandSettings({ map: 'small' });
    const walled = parseMap({ ...base, walls: [{ xMin: -4.5, xMax: -4, yMin: -6, yMax: -4 }] });
    expect(checkReferences(settings, walled)).toEqual([
      'sizes.playerRadius: is 0.7, so a player on map "small" starts.points[1] would overlap a wall',
    ]);
    const close = parseMap({ ...base, starts: { mode: 'fixed', points: [[-5, -5], [-4, -5], [5, 5], [5, 5]] } });
    expect(checkReferences(settings, close)).toEqual([
      'sizes.playerRadius: is 0.7, so players on map "small" starts.points[1] and starts.points[2] would overlap (they are 1 apart; they need 1.4)',
      'sizes.playerRadius: is 0.7, so players on map "small" starts.points[3] and starts.points[4] would overlap (they are 0 apart; they need 1.4)',
    ]);
    const tiny = parseMap({ ...base, orchards: [{ id: 'orchard', xMin: 0, xMax: 1, yMin: 0, yMax: 0 }], starts: { mode: 'random' } });
    expect(checkReferences(settings, tiny)).toEqual([
      'group.size: is 4, but the start regions of map "small" have room for only 1 player of radius 0.7',
    ]);
    expect(checkReferences(expandSettings({ map: 'small', group: { size: 1, min: 1 } }), tiny)).toEqual([]);
    expect(checkReferences(settings, parseMap(base))).toEqual([]);
  });

  it('throws a readable error naming the map', () => {
    expect(() => parseMap({ ...base, id: 'bad', starts: { mode: 'scattered' } })).toThrowError(
      'Map "bad" is not valid:\n  - starts.mode: must be one of random or fixed, but it is "scattered"',
    );
  });
});
