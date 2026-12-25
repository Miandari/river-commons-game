// Colours of the field. The field is a picture, so it keeps these colours in light and dark pages;
// everything outside the canvas uses the CSS tokens. Why these colours: docs/FIELD.md.

export interface PlayerColour {
  /** The character's body. */
  body: string;
  /** The darker side of the body. */
  shade: string;
  /** Text drawn on the body colour (the HUD's dot uses body only). */
  ink: string;
}

/**
 * Player colours, by seat (seat 1 is the first). All cool or neutral, so the only warm, saturated
 * things on the field are the oranges. Each pair differs in lightness as well as hue, so they stay
 * apart under protanopia, deuteranopia, tritanopia and in greyscale; the letter on every character
 * does the rest. A dark outline keeps each one clear of grass, sand and water.
 */
export const PLAYER_COLOURS: readonly PlayerColour[] = [
  { body: '#7488f0', shade: '#5a6dd4', ink: '#141a3a' }, // cornflower
  { body: '#f8f7f2', shade: '#d9d7cf', ink: '#1e1c1f' }, // ivory
  { body: '#2f2b36', shade: '#1d1a22', ink: '#f7f6f9' }, // charcoal
  { body: '#6646a8', shade: '#4e3388', ink: '#f7f6f9' }, // violet
  { body: '#c9b8f5', shade: '#a996dc', ink: '#221a3a' }, // lilac
];

/** Seats past the palette repeat its colours; their letters still tell them apart. */
export function playerColour(seat: number): PlayerColour {
  const n = PLAYER_COLOURS.length;
  return PLAYER_COLOURS[(((seat - 1) % n) + n) % n]!;
}

export const FIELD = {
  grass: '#a3c78c',
  grassLight: '#b3d29b',
  grassDark: '#8fb879',
  shade: '#4f7a45',
  meadow: '#bdd3a0',
  meadowWorn: '#cfd9a8',
  sand: '#ead9ad',
  sandLight: '#f2e5c2',
  sandWet: '#d4bf8f',
  water: '#6fb0c4',
  waterDeep: '#5e9fb6',
  waterShallow: '#8cc4d1',
  foam: '#e9f6f6',
  edge: '#5f7f52',
  fence: '#a98157',
  fenceDark: '#7d5a38',
  rock: '#a7a69e',
  rockLight: '#c4c3bb',
  rockDark: '#7e7d76',
  ink: '#1e1c1f',
  shadow: '#1c2a1a',
} as const;

export const ORANGE = {
  body: '#f39a2e',
  light: '#ffc46e',
  dark: '#d9761b',
  rim: '#b85f12',
  leaf: '#4f9443',
  leafLight: '#7cbc62',
  stem: '#6b4a2a',
} as const;

export const TRASH = {
  glass: '#c6e6d2',
  glassDark: '#8fbfa3',
  cap: '#5f7484',
  can: '#cfd4d9',
  canDark: '#959ca4',
  canBand: '#5876b0',
  /** A thin, see-through plastic bag: pale blue-grey, never the ivory of a player. */
  bag: '#dde8ef',
  bagLight: '#f1f6f9',
  bagShade: '#c3d3de',
  bagEdge: '#9fb4c3',
} as const;

/** The halo of a character that cannot move for a while. */
export const FROZEN = '#e4f4ff';

/** '#rrggbb' as a number for Pixi tints. */
export function hexNumber(hex: string): number {
  return Number.parseInt(hex.slice(1), 16);
}
