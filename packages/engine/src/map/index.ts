import type { Settings } from '../settings/index.js';
import { deepFreeze, type DeepReadonly } from '../util/canonical.js';
import { describeIssues, ValidationError } from '../settings/problems.js';
import type { Checked } from '../settings/index.js';
import { MapSchema, type MapDefinition, type MapInput } from './schema.js';

export type MapDef = DeepReadonly<MapDefinition>;
export type { MapInput } from './schema.js';
export { MapSchema } from './schema.js';

export interface Rect {
  readonly xMin: number;
  readonly xMax: number;
  readonly yMin: number;
  readonly yMax: number;
}

export type ItemKind = 'orange' | 'trash';

export function checkMap(input: unknown): Checked<MapDef> {
  const result = MapSchema.safeParse(input, { reportInput: true });
  if (!result.success) return { ok: false, problems: describeIssues(result.error.issues, MapSchema) };
  return { ok: true, value: deepFreeze(result.data) };
}

/** Validates a map definition and fills in defaults. Throws a ValidationError in plain words. */
export function parseMap(input: MapInput | unknown): MapDef {
  const checked = checkMap(input);
  if (!checked.ok) {
    const id = (input as { id?: unknown } | null)?.id;
    throw new ValidationError(typeof id === 'string' ? `Map "${id}"` : 'The map', checked.problems);
  }
  return checked.value;
}

/** One orchard or river, with the cells where its items may appear. */
export interface RegionLayout {
  readonly id: string;
  readonly kind: 'orchard' | 'river';
  readonly item: ItemKind;
  readonly rect: Rect;
  /** Cells of this region whose item would not overlap a wall, in row-major order. */
  readonly cells: readonly number[];
  /** Orchards only: indices (into Layout.regions) of the rivers whose trash its growth rule counts. */
  readonly feeds: readonly number[];
}

/** The map compiled for fast lookups. Plain data, so it can live in the game state. */
export interface Layout {
  /** World x and y of cell 0. Cell i is at (x0 + i % cols, y0 + floor(i / cols)). */
  readonly x0: number;
  readonly y0: number;
  readonly cols: number;
  readonly rows: number;
  readonly regions: readonly RegionLayout[];
  readonly orchards: readonly number[];
  readonly rivers: readonly number[];
  /** Region index of every cell, -1 for cells in no region. */
  readonly regionOfCell: readonly number[];
}

export function buildLayout(map: MapDef, settings: Settings): Layout {
  const x0 = map.cells.xMin;
  const y0 = map.cells.yMin;
  const cols = map.cells.xMax - x0 + 1;
  const rows = map.cells.yMax - y0 + 1;
  const regionOfCell = new Array<number>(cols * rows).fill(-1);
  const riverIndex = (id: string) => map.orchards.length + map.rivers.findIndex((r) => r.id === id);
  const allRivers = map.rivers.map((_, i) => map.orchards.length + i);

  const regions: RegionLayout[] = [
    ...map.orchards.map((o) => region(o, 'orchard', o.rivers ? o.rivers.map(riverIndex) : allRivers)),
    ...map.rivers.map((r) => region(r, 'river', [])),
  ];

  function region(r: Rect & { id: string }, kind: 'orchard' | 'river', feeds: number[]): RegionLayout {
    const item: ItemKind = kind === 'orchard' ? 'orange' : 'trash';
    const [w, h] = settings.sizes[item];
    const cells: number[] = [];
    for (let y = r.yMin; y <= r.yMax; y++) {
      for (let x = r.xMin; x <= r.xMax; x++) {
        const itemRect = { xMin: x - w / 2, xMax: x + w / 2, yMin: y - h / 2, yMax: y + h / 2 };
        if (!map.walls.some((wall) => rectsOverlap(itemRect, wall))) cells.push((y - y0) * cols + (x - x0));
      }
    }
    const rect = { xMin: r.xMin, xMax: r.xMax, yMin: r.yMin, yMax: r.yMax };
    return { id: r.id, kind, item, rect, cells, feeds };
  }

  regions.forEach((r, i) => r.cells.forEach((c) => (regionOfCell[c] = i)));
  return {
    x0,
    y0,
    cols,
    rows,
    regions,
    orchards: map.orchards.map((_, i) => i),
    rivers: allRivers,
    regionOfCell,
  };
}

export function cellIndex(layout: Layout, x: number, y: number): number {
  const cx = x - layout.x0;
  const cy = y - layout.y0;
  if (cx < 0 || cy < 0 || cx >= layout.cols || cy >= layout.rows) return -1;
  return cy * layout.cols + cx;
}

export const cellX = (layout: Layout, cell: number): number => layout.x0 + (cell % layout.cols);
export const cellY = (layout: Layout, cell: number): number => layout.y0 + Math.floor(cell / layout.cols);

/** The region (orchard or river) whose cell range contains a world point, or undefined. */
export function regionAt(layout: Layout, x: number, y: number): RegionLayout | undefined {
  return layout.regions.find(
    (r) => x >= r.rect.xMin - 0.5 && x <= r.rect.xMax + 0.5 && y >= r.rect.yMin - 0.5 && y <= r.rect.yMax + 0.5,
  );
}

/** Rectangles (in cell-centre coordinates) where random starting positions are drawn. */
export function startAreas(map: MapDef, layout: Layout): Rect[] {
  if (map.starts.mode !== 'random') return [];
  const where = map.starts.in;
  if (where === 'everywhere') return [map.bounds];
  const picked =
    where === 'orchards'
      ? layout.orchards.map((i) => layout.regions[i]!)
      : where === 'rivers'
        ? layout.rivers.map((i) => layout.regions[i]!)
        : layout.regions.filter((r) => where.includes(r.id));
  return picked.map((r) => r.rect);
}

/** True when two rectangles share some area (touching edges do not count). */
export function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.xMin < b.xMax && b.xMin < a.xMax && a.yMin < b.yMax && b.yMin < a.yMax;
}
