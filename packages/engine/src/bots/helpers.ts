// Small helpers for writing bot policies.
import type { ItemKind, Layout, RegionLayout } from '../map/index.js';
import type { Settings } from '../settings/index.js';
import type { Observation } from '../views.js';
import type { BotDecision } from './types.js';

export interface Point {
  x: number;
  y: number;
}

/** How many items of a kind lie on the field. */
export function countItems(obs: Observation, kind: ItemKind): number {
  let n = 0;
  for (const item of obs.view.items) if (item.kind === kind) n++;
  return n;
}

export function regionCentre(region: RegionLayout): Point {
  const r = region.rect;
  return { x: (r.xMin + r.xMax) / 2, y: (r.yMin + r.yMax) / 2 };
}

/** The orchard or river whose centre is nearest (Manhattan distance). */
export function nearestRegion(layout: Layout, kind: 'orchard' | 'river', from: Point): RegionLayout {
  let best: RegionLayout | undefined;
  let bestDistance = Infinity;
  for (const i of kind === 'orchard' ? layout.orchards : layout.rivers) {
    const region = layout.regions[i]!;
    const c = regionCentre(region);
    const d = Math.abs(c.x - from.x) + Math.abs(c.y - from.y);
    if (d < bestDistance) {
      best = region;
      bestDistance = d;
    }
  }
  return best!;
}

/**
 * Whether a point is in a river: inside a river's cell range with half a unit of margin, which is
 * the drawn water. (river_sim.c used y > 4.5 on the 2023 field; this works on any map.)
 */
export function inRiver(layout: Layout, p: Point): boolean {
  for (const i of layout.rivers) {
    const r = layout.regions[i]!.rect;
    if (p.x >= r.xMin - 0.5 && p.x <= r.xMax + 0.5 && p.y >= r.yMin - 0.5 && p.y <= r.yMax + 0.5) return true;
  }
  return false;
}

/** How many players on the field are in a river, leaving out one seat if given. */
export function playersInRiver(obs: Observation, except?: number): number {
  let n = 0;
  for (const p of obs.view.players) if (p.onField && p.seat !== except && inRiver(obs.layout, p)) n++;
  return n;
}

/**
 * Where to wait in a region when there is nothing to take: on its middle line, level with `from`
 * along the region's long side (river_sim.c keeps x and goes to a fixed y on the 2023 field).
 */
export function waitPoint(region: RegionLayout, from: Point): Point {
  const r = region.rect;
  const centre = regionCentre(region);
  const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
  return r.xMax - r.xMin >= r.yMax - r.yMin
    ? { x: clamp(from.x, r.xMin, r.xMax), y: centre.y }
    : { x: centre.x, y: clamp(from.y, r.yMin, r.yMax) };
}

/**
 * The most trash at which oranges still grow: the `limit` of river_sim.c. Infinity when the
 * growth rule never stops them.
 */
export function growthLimit(settings: Settings): number {
  const growth = settings.oranges.growth;
  switch (growth.mode) {
    case 'limit':
      return growth.maxTrash;
    case 'linear':
      return Math.ceil(growth.zeroAtTrash) - 1;
    case 'always':
      return Infinity;
  }
}

/**
 * The move of every river_sim.c policy once it knows its role: chase the nearest trash while
 * cleaning, the nearest orange otherwise, and with nothing to chase wait in the middle of the
 * nearest river or orchard.
 */
export function chase(obs: Observation, cleaning: boolean): BotDecision {
  const region = nearestRegion(obs.layout, cleaning ? 'river' : 'orchard', obs.self);
  return { kind: 'seek', item: cleaning ? 'trash' : 'orange', otherwise: waitPoint(region, obs.self) };
}
