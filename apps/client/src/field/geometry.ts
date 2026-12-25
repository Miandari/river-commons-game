// The pure geometry of the field: which world area is drawn, how it fits a box on screen, and how
// a map's cells fall into the kinds of ground that are drawn. No Pixi, no DOM: unit-tested.
import type { MapDef, Rect } from '@river/engine';

/** World units, y pointing up. */
export type WorldRect = Rect;

/** World space to screen pixels: screenX = offsetX + (x - xMin) * scale, screenY = offsetY + (yMax - y) * scale. */
export interface Transform {
  /** Screen pixels per world unit. */
  scale: number;
  offsetX: number;
  offsetY: number;
  /** The world rectangle the transform maps onto the screen box. */
  view: WorldRect;
}

/** Room around the ground, in world units. */
export interface ViewMargins {
  top: number;
  bottom: number;
  side: number;
}

/** Room for the ground's soft shadow on the page. Labels stay on the ground (pixi/labels.ts). */
export const FIELD_MARGINS: ViewMargins = { top: 0.3, bottom: 0.55, side: 0.35 };
export const NO_MARGINS: ViewMargins = { top: 0, bottom: 0, side: 0 };

/** The band of ground between the own player's body and its ring, world units. */
export const RING_GAP = 0.18;
/** How far the own player's ring reaches past the body, world units (the gap, then its edged line). */
export const RING_REACH = 0.4;

export interface RingMetrics {
  /** The radius of the white line's centre, device pixels. */
  radius: number;
  /** The white line's width, and the dark edge on each side of it, device pixels. */
  line: number;
  edge: number;
  /** Where the ring starts and ends, from the body's centre, device pixels. */
  inner: number;
  outer: number;
}

/**
 * The own player's ring for a body of `radius` world units, at `px` device pixels per unit and
 * `density` device pixels per CSS pixel: a white line at least 2 CSS pixels wide with a dark edge of
 * at least 1 on each side, RING_GAP away from the body.
 */
export function ringMetrics(radius: number, px: number, density: number): RingMetrics {
  const line = Math.max(2 * density, 0.1 * px);
  const edge = Math.max(density, 0.03 * px);
  const inner = (radius + RING_GAP) * px;
  return { radius: inner + edge + line / 2, line, edge, inner, outer: inner + 2 * edge + line };
}

/**
 * The ground: the drawn cells, grown to hold every player circle, and the own player's ring, at
 * the bounds. A cell is one unit wide and centred on its whole-number coordinates.
 */
export function groundRect(map: Pick<MapDef, 'cells' | 'bounds'>, playerRadius: number): WorldRect {
  const { cells, bounds } = map;
  const reach = playerRadius + RING_REACH;
  return {
    xMin: Math.min(cells.xMin - 0.5, bounds.xMin - reach),
    xMax: Math.max(cells.xMax + 0.5, bounds.xMax + reach),
    yMin: Math.min(cells.yMin - 0.5, bounds.yMin - reach),
    yMax: Math.max(cells.yMax + 0.5, bounds.yMax + reach),
  };
}

/** The world rectangle a field picture shows: the ground and its margins (what FieldStage.viewOf gives, without Pixi). */
export function viewRect(map: Pick<MapDef, 'cells' | 'bounds'>, playerRadius: number, margins: ViewMargins): WorldRect {
  return grow(groundRect(map, playerRadius), margins);
}

export function grow(rect: WorldRect, margins: ViewMargins): WorldRect {
  return {
    xMin: rect.xMin - margins.side,
    xMax: rect.xMax + margins.side,
    yMin: rect.yMin - margins.bottom,
    yMax: rect.yMax + margins.top,
  };
}

export function width(rect: WorldRect): number {
  return rect.xMax - rect.xMin;
}

export function height(rect: WorldRect): number {
  return rect.yMax - rect.yMin;
}

/**
 * The largest size with the view's proportions that fits in the box, in whole CSS pixels.
 * Returns zero sizes for an empty box.
 */
export function fittedSize(view: WorldRect, boxWidth: number, boxHeight: number): { width: number; height: number } {
  if (!(boxWidth > 0) || !(boxHeight > 0)) return { width: 0, height: 0 };
  const scale = Math.min(boxWidth / width(view), boxHeight / height(view));
  return { width: Math.max(1, Math.floor(width(view) * scale)), height: Math.max(1, Math.floor(height(view) * scale)) };
}

/** Maps the view onto a screen box of this size, keeping proportions and centring what is left over. */
export function fitTransform(view: WorldRect, boxWidth: number, boxHeight: number): Transform {
  const scale = Math.max(1e-6, Math.min(boxWidth / width(view), boxHeight / height(view)));
  return {
    scale,
    offsetX: (boxWidth - width(view) * scale) / 2,
    offsetY: (boxHeight - height(view) * scale) / 2,
    view,
  };
}

export function screenX(t: Transform, x: number): number {
  return t.offsetX + (x - t.view.xMin) * t.scale;
}

export function screenY(t: Transform, y: number): number {
  return t.offsetY + (t.view.yMax - y) * t.scale;
}

export function worldX(t: Transform, px: number): number {
  return t.view.xMin + (px - t.offsetX) / t.scale;
}

export function worldY(t: Transform, py: number): number {
  return t.view.yMax - (py - t.offsetY) / t.scale;
}

// ---------------------------------------------------------------- the ground

/** What a piece of ground is drawn as. Land within BANK_REACH cells of water is a sandy bank. */
export type GroundKind = 'orchard' | 'river' | 'bank' | 'meadow';
export const BANK_REACH = 3;

export interface WallShape {
  rect: WorldRect;
  /** A thin wall is drawn as a wooden fence, a thick one as a rock. */
  kind: 'fence' | 'rock';
}

export interface MapLayout {
  ground: WorldRect;
  /** Each kind of ground as rectangles in world units, together covering the ground exactly. */
  regions: Record<GroundKind, WorldRect[]>;
  /** The map's orchards and rivers as drawn (cell ranges grown to the ground at the edges). */
  orchards: WorldRect[];
  rivers: WorldRect[];
  walls: WallShape[];
}

/** Walls this thin or thinner (world units) are fences. */
const FENCE_THICKNESS = 0.75;

export function layoutMap(map: MapDef, playerRadius: number): MapLayout {
  const ground = groundRect(map, playerRadius);
  const { cells } = map;
  const columns = cells.xMax - cells.xMin + 1;
  const rows = cells.yMax - cells.yMin + 1;
  const kinds = classifyCells(map, columns, rows);
  const toWorld = (r: WorldRect) => reachGround(r, map, ground);
  const regions: Record<GroundKind, WorldRect[]> = { orchard: [], river: [], bank: [], meadow: [] };
  for (const { kind, rect } of mergeCells(kinds, columns, rows)) {
    regions[kind].push(
      toWorld({
        xMin: cells.xMin + rect.xMin - 0.5,
        xMax: cells.xMin + rect.xMax + 0.5,
        yMin: cells.yMin + rect.yMin - 0.5,
        yMax: cells.yMin + rect.yMax + 0.5,
      }),
    );
  }
  const cellRect = (r: Rect) => toWorld({ xMin: r.xMin - 0.5, xMax: r.xMax + 0.5, yMin: r.yMin - 0.5, yMax: r.yMax + 0.5 });
  return {
    ground,
    regions,
    orchards: map.orchards.map(cellRect),
    rivers: map.rivers.map(cellRect),
    walls: map.walls.map((w) => ({
      rect: { ...w },
      kind: Math.min(w.xMax - w.xMin, w.yMax - w.yMin) <= FENCE_THICKNESS ? 'fence' : 'rock',
    })),
  };
}

/** One kind per cell, row by row from the bottom row (index = row * columns + column). */
function classifyCells(map: MapDef, columns: number, rows: number): GroundKind[] {
  const { cells } = map;
  const inside = (r: Rect, x: number, y: number) => x >= r.xMin && x <= r.xMax && y >= r.yMin && y <= r.yMax;
  const kinds: GroundKind[] = new Array(columns * rows);
  const water: boolean[] = new Array(columns * rows).fill(false);
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const x = cells.xMin + col;
      const y = cells.yMin + row;
      const i = row * columns + col;
      if (map.rivers.some((r) => inside(r, x, y))) {
        kinds[i] = 'river';
        water[i] = true;
      } else if (map.orchards.some((r) => inside(r, x, y))) kinds[i] = 'orchard';
      else kinds[i] = 'meadow';
    }
  }
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const i = row * columns + col;
      if (kinds[i] === 'meadow' && nearWater(water, columns, rows, col, row)) kinds[i] = 'bank';
    }
  }
  return kinds;
}

function nearWater(water: boolean[], columns: number, rows: number, col: number, row: number): boolean {
  for (let dy = -BANK_REACH; dy <= BANK_REACH; dy++) {
    for (let dx = -BANK_REACH; dx <= BANK_REACH; dx++) {
      const c = col + dx;
      const r = row + dy;
      if (c >= 0 && c < columns && r >= 0 && r < rows && water[r * columns + c]) return true;
    }
  }
  return false;
}

/** Greedy merge of equal cells into rectangles (in cell indices, inclusive). */
function mergeCells(kinds: GroundKind[], columns: number, rows: number): { kind: GroundKind; rect: Rect }[] {
  const used = new Array<boolean>(kinds.length).fill(false);
  const out: { kind: GroundKind; rect: Rect }[] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const start = row * columns + col;
      if (used[start]) continue;
      const kind = kinds[start]!;
      let right = col;
      while (right + 1 < columns && !used[row * columns + right + 1] && kinds[row * columns + right + 1] === kind) right++;
      let top = row;
      const rowMatches = (r: number) => {
        for (let c = col; c <= right; c++) if (used[r * columns + c] || kinds[r * columns + c] !== kind) return false;
        return true;
      };
      while (top + 1 < rows && rowMatches(top + 1)) top++;
      for (let r = row; r <= top; r++) for (let c = col; c <= right; c++) used[r * columns + c] = true;
      out.push({ kind, rect: { xMin: col, xMax: right, yMin: row, yMax: top } });
    }
  }
  return out;
}

/** A rectangle on the outer cells reaches out to the ground's edge, so the ground has no gaps. */
function reachGround(r: WorldRect, map: Pick<MapDef, 'cells'>, ground: WorldRect): WorldRect {
  const { cells } = map;
  return {
    xMin: r.xMin <= cells.xMin - 0.5 ? ground.xMin : r.xMin,
    xMax: r.xMax >= cells.xMax + 0.5 ? ground.xMax : r.xMax,
    yMin: r.yMin <= cells.yMin - 0.5 ? ground.yMin : r.yMin,
    yMax: r.yMax >= cells.yMax + 0.5 ? ground.yMax : r.yMax,
  };
}
