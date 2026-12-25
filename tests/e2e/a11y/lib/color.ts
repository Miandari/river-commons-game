// Contrast as WCAG 2.2 defines it, from sRGB colours.
export type RGB = readonly [number, number, number];

const channel = (c: number) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};

export function luminance([r, g, b]: RGB): number {
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrast(a: RGB, b: RGB): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** `fg` with alpha `a` drawn over `bg`. */
export function over(fg: RGB, a: number, bg: RGB): RGB {
  return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a)];
}

export function hex([r, g, b]: RGB): string {
  return `#${[r, g, b].map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;
}

/** The value at fraction `q` (0..1) of a list sorted from low to high. */
export function quantile(sorted: readonly number[], q: number): number {
  if (!sorted.length) return NaN;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))))]!;
}

/** The middle colour of a set of pixels, channel by channel. */
export function medianColor(pixels: readonly RGB[]): RGB {
  const mid = (i: 0 | 1 | 2) => quantile([...pixels.map((p) => p[i])].sort((x, y) => x - y), 0.5);
  return [mid(0), mid(1), mid(2)];
}
