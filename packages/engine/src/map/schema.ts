// Map files (SPEC 2). World units, y up. Regions are inclusive whole-number cell ranges;
// bounds and walls are in world units.
import { z } from 'zod';

const n = () => z.number();
const cell = () => z.number().int();
const id = () => z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, 'must be letters, digits, - or _');

const worldRect = z.strictObject({ xMin: n(), xMax: n(), yMin: n(), yMax: n() });
const cellRect = { xMin: cell(), xMax: cell(), yMin: cell(), yMax: cell() };

const orchard = z.strictObject({ id: id(), ...cellRect, rivers: z.array(z.string()).min(1).optional() });
const river = z.strictObject({ id: id(), ...cellRect });

const starts = z
  .discriminatedUnion('mode', [
    z.strictObject({
      mode: z.literal('random'),
      in: z.union([z.enum(['orchards', 'rivers', 'everywhere']), z.array(z.string()).min(1)]).default('orchards'),
    }),
    z.strictObject({ mode: z.literal('fixed'), points: z.array(z.tuple([n(), n()])).min(1) }),
  ])
  .prefault({ mode: 'random' });

type Rect = { xMin: number; xMax: number; yMin: number; yMax: number };

export const MapSchema = z
  .strictObject({
    id: id(),
    name: z.string().default(''),
    bounds: worldRect,
    cells: z.strictObject(cellRect),
    orchards: z.array(orchard).min(1),
    rivers: z.array(river).min(1),
    walls: z.array(worldRect).default([]),
    starts,
  })
  .superRefine((m, ctx) => {
    const problem = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
    const ordered = (r: Rect, strict: boolean) => (strict ? r.xMin < r.xMax && r.yMin < r.yMax : r.xMin <= r.xMax && r.yMin <= r.yMax);

    if (!ordered(m.bounds, true)) problem(['bounds'], 'xMin must be less than xMax and yMin less than yMax');
    if (!ordered(m.cells, false)) problem(['cells'], 'xMin must not be more than xMax, nor yMin more than yMax');
    m.walls.forEach((w, i) => {
      if (!ordered(w, true)) problem(['walls', i], 'xMin must be less than xMax and yMin less than yMax');
    });

    const regions = [
      ...m.orchards.map((r, i) => ({ r, path: ['orchards', i] as (string | number)[] })),
      ...m.rivers.map((r, i) => ({ r, path: ['rivers', i] as (string | number)[] })),
    ];
    const ids = new Set<string>();
    for (const { r, path } of regions) {
      if (ids.has(r.id)) problem([...path, 'id'], `the id "${r.id}" is used twice; every orchard and river needs its own id`);
      ids.add(r.id);
      if (!ordered(r, false)) problem(path, 'xMin must not be more than xMax, nor yMin more than yMax');
      else if (!inside(r, m.cells)) problem(path, 'must lie inside cells');
      else if (r.xMin < m.bounds.xMin || r.xMax > m.bounds.xMax || r.yMin < m.bounds.yMin || r.yMax > m.bounds.yMax) {
        problem(path, 'has cells outside bounds, where no player can reach them');
      }
    }
    for (let i = 0; i < regions.length; i++) {
      for (let j = i + 1; j < regions.length; j++) {
        const a = regions[i]!;
        const b = regions[j]!;
        if (overlapInclusive(a.r, b.r)) problem(b.path, `overlaps "${a.r.id}"; orchards and rivers may not share cells`);
      }
    }
    const riverIds = new Set(m.rivers.map((r) => r.id));
    m.orchards.forEach((o, i) => {
      o.rivers?.forEach((rid, j) => {
        if (!riverIds.has(rid)) problem(['orchards', i, 'rivers', j], `there is no river with the id "${rid}"`);
      });
    });
    if (m.starts.mode === 'random' && Array.isArray(m.starts.in)) {
      m.starts.in.forEach((rid, j) => {
        if (!ids.has(rid)) problem(['starts', 'in', j], `there is no orchard or river with the id "${rid}"`);
      });
    }
    if (m.starts.mode === 'fixed') {
      m.starts.points.forEach(([x, y], j) => {
        const b = m.bounds;
        if (x < b.xMin || x > b.xMax || y < b.yMin || y > b.yMax) problem(['starts', 'points', j], 'lies outside bounds');
        else if (m.walls.some((w) => x > w.xMin && x < w.xMax && y > w.yMin && y < w.yMax)) problem(['starts', 'points', j], 'lies inside a wall');
      });
    }
  });

function inside(r: Rect, outer: Rect): boolean {
  return r.xMin >= outer.xMin && r.xMax <= outer.xMax && r.yMin >= outer.yMin && r.yMax <= outer.yMax;
}

function overlapInclusive(a: Rect, b: Rect): boolean {
  return a.xMin <= b.xMax && b.xMin <= a.xMax && a.yMin <= b.yMax && b.yMin <= a.yMax;
}

export type MapInput = z.input<typeof MapSchema>;
export type MapDefinition = z.output<typeof MapSchema>;
