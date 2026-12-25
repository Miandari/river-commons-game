// Seeded random numbers (SPEC 4.3): sfc32, split into independent named streams.
// A stream's state is four 32-bit words in a plain array, so it lives in the game state.

export type RngState = number[];

/** Independent stream for each purpose, so bot choices never shift the spawn sequence. */
export const STREAMS = {
  trash: 'spawn:trash',
  oranges: 'spawn:oranges',
  starts: 'starts',
  bot: (seat: number) => `bot:${seat}`,
} as const;

export function seedStream(seed: number, name: string): RngState {
  const lo = seed >>> 0;
  const hi = Math.floor(seed / 0x100000000) >>> 0;
  const h = fnv1a(name);
  const a = splitmix32(lo ^ h);
  const b = splitmix32(a ^ hi);
  const c = splitmix32(b + h);
  const d = splitmix32(c ^ lo);
  const state = [a, b, c, d];
  for (let i = 0; i < 12; i++) nextUint32(state);
  return state;
}

export function nextUint32(s: RngState): number {
  let a = s[0]! | 0;
  let b = s[1]! | 0;
  let c = s[2]! | 0;
  let d = s[3]! | 0;
  const t = (((a + b) | 0) + d) | 0;
  d = (d + 1) | 0;
  a = b ^ (b >>> 9);
  b = (c + (c << 3)) | 0;
  c = (c << 21) | (c >>> 11);
  c = (c + t) | 0;
  s[0] = a;
  s[1] = b;
  s[2] = c;
  s[3] = d;
  return t >>> 0;
}

/** Uniform in [0, 1). */
export function random(s: RngState): number {
  return nextUint32(s) / 0x100000000;
}

/** Uniform whole number in [0, n). */
export function randomInt(s: RngState, n: number): number {
  return Math.floor(random(s) * n);
}

/** Uniform in [min, max]. */
export function uniform(s: RngState, min: number, max: number): number {
  return min + (max - min) * random(s);
}

/** A convenient handle on one stream, for bot policies. */
export interface Rng {
  random(): number;
  int(n: number): number;
  uniform(min: number, max: number): number;
  pick<T>(items: readonly T[]): T | undefined;
}

export function rngHandle(s: RngState): Rng {
  return {
    random: () => random(s),
    int: (n) => randomInt(s, n),
    uniform: (min, max) => uniform(s, min, max),
    pick: (items) => (items.length ? items[randomInt(s, items.length)] : undefined),
  };
}

function splitmix32(x: number): number {
  let z = (x + 0x9e3779b9) | 0;
  z = Math.imul(z ^ (z >>> 16), 0x21f0aaad);
  z = Math.imul(z ^ (z >>> 15), 0x735a2d97);
  return (z ^ (z >>> 15)) >>> 0;
}

function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
