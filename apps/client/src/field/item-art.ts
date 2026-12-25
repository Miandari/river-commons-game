// How large the items are drawn against what can be touched (settings.sizes). Pure, so it is tested
// without Pixi; sprites.ts draws from these numbers and items.ts scales by drawScale.
//
// Trash is taken when a player's circle overlaps its touch rectangle, so trash drawn smaller than
// that rectangle is taken before the player seems to reach it, and on a laptop-sized field it reads
// as specks. Each kind is drawn so that the box it covers on screen is at least as wide or as tall
// as the touch rectangle at every angle it can lie at.

export const TRASH_KINDS = ['bottle', 'can', 'bag'] as const;
export type TrashKind = (typeof TRASH_KINDS)[number];

/** The touch size the art is drawn for (settings.sizes.trash's default); other sizes scale it. */
export const DEFAULT_TRASH = 1;
export const DEFAULT_ORANGE = 1.5;

/**
 * Each drawing's own extent before scaling (sprites.ts: the bottle from its base to the end of its
 * cap, the can, the bag with its handles), world units. Keep in step with the drawing.
 */
const BASE: Record<TrashKind, { long: number; short: number }> = {
  bottle: { long: 0.93, short: 0.36 },
  can: { long: 0.72, short: 0.44 },
  bag: { long: 0.73, short: 0.72 },
};

/** How much each drawing is scaled up (sprites.ts draws the art at this scale). */
export const TRASH_SCALE: Record<TrashKind, number> = { bottle: 1.2, can: 1.45, bag: 1.4 };

/** The art of each kind as drawn for the default touch size: its long and short side, world units. */
export const TRASH_ART: Record<TrashKind, { long: number; short: number }> = {
  bottle: scaled('bottle'),
  can: scaled('can'),
  bag: scaled('bag'),
};

/** The square texture each piece of trash is baked into, world units: room for the art and its wet ring. */
export const TRASH_TEXTURE = 1.7;

/**
 * The farthest a piece of trash turns from lying along the x axis (items.ts): its own angle, up to
 * 45 degrees either way, plus the slow turn and the rock of the bob.
 */
export const MAX_TRASH_TURN = Math.PI / 4 + 0.25 + 0.07;

/** The box a piece of trash covers on screen when turned by `angle`, world units, for the default touch size. */
export function drawnBox(kind: TrashKind, angle: number): { width: number; height: number } {
  const { long, short } = TRASH_ART[kind];
  const cos = Math.abs(Math.cos(angle));
  const sin = Math.abs(Math.sin(angle));
  return { width: long * cos + short * sin, height: long * sin + short * cos };
}

/**
 * How much larger than the art's own size an item is drawn for this touch size ([width, height]):
 * by the larger side, so the art is never smaller than what can be touched in either direction.
 */
export function drawScale(touch: readonly [number, number], drawnFor: number): number {
  return Math.max(touch[0], touch[1]) / drawnFor;
}

function scaled(kind: TrashKind): { long: number; short: number } {
  const k = TRASH_SCALE[kind];
  return { long: BASE[kind].long * k, short: BASE[kind].short * k };
}
