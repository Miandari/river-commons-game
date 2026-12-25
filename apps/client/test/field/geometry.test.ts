import type { MapDef } from '@river/engine';
import { loadMap } from '@river/engine/node';
import { describe, expect, it } from 'vitest';
import {
  fittedSize,
  fitTransform,
  groundRect,
  grow,
  FIELD_MARGINS,
  layoutMap,
  RING_REACH,
  screenX,
  screenY,
  worldX,
  worldY,
  type WorldRect,
} from '../../src/field/geometry.js';

const area = (r: WorldRect) => (r.xMax - r.xMin) * (r.yMax - r.yMin);

describe('world to screen', () => {
  const view: WorldRect = { xMin: -10, xMax: 10, yMin: -5, yMax: 5 };

  it('fits the view into a wider box, centred, keeping its proportions', () => {
    const t = fitTransform(view, 400, 100);
    expect(t.scale).toBe(10);
    expect(t.offsetX).toBe(100);
    expect(t.offsetY).toBe(0);
    expect(screenX(t, -10)).toBe(100);
    expect(screenX(t, 10)).toBe(300);
  });

  it('turns y upward into screen y downward', () => {
    const t = fitTransform(view, 200, 100);
    expect(screenY(t, 5)).toBe(0);
    expect(screenY(t, -5)).toBe(100);
    expect(screenY(t, 0)).toBe(50);
  });

  it('goes back from screen to world exactly', () => {
    const t = fitTransform(view, 333, 517);
    for (const [x, y] of [[0, 0], [-9.5, 4.2], [7.25, -3.3]] as const) {
      expect(worldX(t, screenX(t, x))).toBeCloseTo(x, 10);
      expect(worldY(t, screenY(t, y))).toBeCloseTo(y, 10);
    }
  });

  it('sizes a canvas to the largest box with the same proportions, in whole pixels', () => {
    expect(fittedSize(view, 1000, 1000)).toEqual({ width: 1000, height: 500 });
    expect(fittedSize(view, 300, 100)).toEqual({ width: 200, height: 100 });
    expect(fittedSize(view, 301.7, 999)).toEqual({ width: 301, height: 150 });
    expect(fittedSize(view, 0, 500)).toEqual({ width: 0, height: 0 });
  });
});

describe('the drawn ground', () => {
  const open = loadMap('open-field');

  it('covers the cells and every player circle and ring at the bounds', () => {
    const g = groundRect(open, 0.7);
    expect(g.xMin).toBeCloseTo(-27.45 - 0.7 - RING_REACH, 10);
    expect(g.xMax).toBeCloseTo(28.45 + 0.7 + RING_REACH, 10);
    expect(g.yMin).toBeCloseTo(-14.45 - 0.7 - RING_REACH, 10);
    expect(g.yMax).toBeCloseTo(14.45 + 0.7 + RING_REACH, 10);
    expect(grow(g, FIELD_MARGINS).yMax).toBeCloseTo(g.yMax + FIELD_MARGINS.top, 10);
  });

  it('splits the open field into orchard, bank and river that tile the ground exactly', () => {
    const layout = layoutMap(open, 0.7);
    const { orchard, river, bank, meadow } = layout.regions;
    expect(meadow).toEqual([]);
    expect(orchard).toHaveLength(1);
    expect(river).toHaveLength(1);
    expect(bank).toHaveLength(1);
    expect(bank[0]).toEqual({ xMin: layout.ground.xMin, xMax: layout.ground.xMax, yMin: 2.5, yMax: 5.5 });
    const total = [...orchard, ...river, ...bank].reduce((sum, r) => sum + area(r), 0);
    expect(total).toBeCloseTo(area(layout.ground), 8);
  });

  it('draws the path between two orchards as grass, and land by the water as sand', () => {
    const layout = layoutMap(loadMap('two-orchards'), 0.7);
    expect(layout.orchards).toHaveLength(2);
    expect(layout.rivers).toHaveLength(2);
    const inside = (rects: WorldRect[], x: number, y: number) => rects.some((r) => x >= r.xMin && x <= r.xMax && y >= r.yMin && y <= r.yMax);
    expect(inside(layout.regions.meadow, 0.5, -10)).toBe(true);
    expect(inside(layout.regions.bank, 0.5, 10)).toBe(true);
    expect(inside(layout.regions.bank, 0.5, 4)).toBe(true);
    const total = Object.values(layout.regions).flat().reduce((sum, r) => sum + area(r), 0);
    expect(total).toBeCloseTo(area(layout.ground), 8);
  });

  it('draws thin walls as fences and thick ones as rocks', () => {
    const layout = layoutMap(loadMap('inner-walls'), 0.7);
    expect(layout.walls.map((w) => w.kind)).toEqual(['fence', 'fence', 'fence', 'rock', 'rock']);
  });

  it('lays out a small demo map of its own', () => {
    const demo: MapDef = {
      id: 'demo',
      name: 'Demo',
      bounds: { xMin: -6.45, xMax: 6.45, yMin: -4.45, yMax: 4.45 },
      cells: { xMin: -6, xMax: 6, yMin: -4, yMax: 4 },
      orchards: [{ id: 'orchard', xMin: -6, xMax: 6, yMin: -4, yMax: -1 }],
      rivers: [{ id: 'river', xMin: -6, xMax: 6, yMin: 2, yMax: 4 }],
      walls: [],
      starts: { mode: 'fixed', points: [[0, 0]] },
    } as unknown as MapDef;
    const layout = layoutMap(demo, 0.7);
    expect(layout.regions.bank).toHaveLength(1);
    expect(layout.regions.bank[0]!.yMin).toBe(-0.5);
    expect(layout.regions.bank[0]!.yMax).toBe(1.5);
  });
});
