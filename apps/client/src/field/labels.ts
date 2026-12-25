// Where the labels go: the letter under each character and the word You above the own one, moved
// to another side when that side would cover another character or label, or leave the ground.
// Pure (screen pixels in, positions out), allocation-free per frame, unit-tested.

export type Side = 'below' | 'above' | 'right' | 'left';

/** Sides in the order they are tried. */
export const TAG_SIDES: readonly Side[] = ['below', 'above', 'right', 'left'];
/** The own character's letter keeps clear of the word You above it. */
export const OWN_TAG_SIDES: readonly Side[] = ['below', 'right', 'left', 'above'];
export const YOU_SIDES: readonly Side[] = ['above', 'below'];

export interface LabelBody {
  x: number;
  y: number;
  /** What a label must keep clear of: the body, and the ring for the own character. */
  r: number;
}

export interface LabelBox {
  /** Index of the body it belongs to. */
  owner: number;
  w: number;
  h: number;
  /** Space between the owner's edge and the label. */
  gap: number;
  sides: readonly Side[];
  // Results, kept from frame to frame:
  side: Side;
  x: number;
  y: number;
  /** True when every side covers a character, so it is drawn fainter. */
  covered: boolean;
  /** Frames the first free side has been free while the label stayed elsewhere. */
  settle: number;
}

export interface Bounds {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

/** A label that moved aside goes back to its first side after that side has been free this many frames. */
const SETTLE_FRAMES = 20;

export function labelBox(owner: number, sides: readonly Side[]): LabelBox {
  return { owner, w: 0, h: 0, gap: 0, sides, side: sides[0]!, x: 0, y: 0, covered: false, settle: 0 };
}

/**
 * Places `labels[0..count)` in order: each takes the first side, in its own order, that covers no
 * character and no label placed before it, within `bounds`. A label already moved aside stays
 * there while it is free, until its first free side has been free for a moment, so labels do not
 * flicker between sides. When every side covers something, the least covered side wins.
 */
export function placeLabels(bodies: readonly LabelBody[], bodyCount: number, labels: readonly LabelBox[], count: number, bounds: Bounds): void {
  for (let i = 0; i < count; i++) {
    const label = labels[i]!;
    let best: Side | null = null;
    let leastSide = label.sides[0]!;
    let least = Infinity;
    let previousFree = false;
    for (const side of label.sides) {
      const cost = costAt(label, side, bodies, bodyCount, labels, i, bounds);
      if (cost === 0 && best === null) best = side;
      if (cost === 0 && side === label.side) previousFree = true;
      if (cost < least) {
        least = cost;
        leastSide = side;
      }
    }
    let side: Side;
    if (best === null) {
      side = leastSide;
      label.settle = 0;
    } else if (previousFree && label.side !== best && ++label.settle < SETTLE_FRAMES) {
      side = label.side;
    } else {
      side = best;
      label.settle = 0;
    }
    label.side = side;
    label.covered = best === null && coversBody(label, side, bodies, bodyCount, bounds);
    setCentre(label, side, bodies[label.owner]!, bounds);
  }
}

// ---------------------------------------------------------------- inside

/** Sets the label's centre for this side, kept inside the bounds. */
function setCentre(label: LabelBox, side: Side, body: LabelBody, bounds: Bounds): void {
  const reach = body.r + label.gap;
  let x = body.x;
  let y = body.y;
  if (side === 'below') y += reach + label.h / 2;
  else if (side === 'above') y -= reach + label.h / 2;
  else if (side === 'right') x += reach + label.w / 2;
  else x -= reach + label.w / 2;
  label.x = clamp(x, bounds.xMin + label.w / 2, bounds.xMax - label.w / 2);
  label.y = clamp(y, bounds.yMin + label.h / 2, bounds.yMax - label.h / 2);
}

/** How much of the label at this side covers characters and the labels placed before it (pixels squared). */
function costAt(label: LabelBox, side: Side, bodies: readonly LabelBody[], bodyCount: number, labels: readonly LabelBox[], placed: number, bounds: Bounds): number {
  setCentre(label, side, bodies[label.owner]!, bounds);
  let cost = bodyCover(label, bodies, bodyCount);
  for (let j = 0; j < placed; j++) {
    const other = labels[j]!;
    cost += overlap(label.x, label.y, label.w, label.h, other.x, other.y, other.w, other.h);
  }
  return cost;
}

function coversBody(label: LabelBox, side: Side, bodies: readonly LabelBody[], bodyCount: number, bounds: Bounds): boolean {
  setCentre(label, side, bodies[label.owner]!, bounds);
  return bodyCover(label, bodies, bodyCount) > 0;
}

/** Overlap with every body, each taken as the square inside its circle and a little more. */
function bodyCover(label: LabelBox, bodies: readonly LabelBody[], bodyCount: number): number {
  let cost = 0;
  for (let b = 0; b < bodyCount; b++) {
    const body = bodies[b]!;
    const side = body.r * 1.7;
    cost += overlap(label.x, label.y, label.w, label.h, body.x, body.y, side, side);
  }
  return cost;
}

/** Overlap area of two boxes given by centre and size. */
function overlap(ax: number, ay: number, aw: number, ah: number, bx: number, by: number, bw: number, bh: number): number {
  const w = Math.min(ax + aw / 2, bx + bw / 2) - Math.max(ax - aw / 2, bx - bw / 2);
  const h = Math.min(ay + ah / 2, by + bh / 2) - Math.max(ay - ah / 2, by - bh / 2);
  return w > 0 && h > 0 ? w * h : 0;
}

function clamp(v: number, lo: number, hi: number): number {
  return lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v));
}
