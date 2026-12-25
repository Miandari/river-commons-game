// Drawing into a canvas once and handing it to Pixi as a texture. Everything on the field is drawn
// in code this way: no image files.
import { CanvasSource, Texture } from 'pixi.js';

export type Draw = (ctx: CanvasRenderingContext2D, width: number, height: number) => void;

/**
 * A texture of this many device pixels, drawn by `draw`. With `resolution` (device pixels per CSS
 * pixel) the texture's size in the stage is in CSS pixels, so it shows sharp at its natural size.
 */
export function bake(width: number, height: number, draw: Draw, resolution = 1): Texture {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(width));
  canvas.height = Math.max(1, Math.ceil(height));
  const ctx = canvas.getContext('2d');
  if (ctx) draw(ctx, canvas.width, canvas.height);
  return new Texture({ source: new CanvasSource({ resource: canvas, resolution }) });
}

/** A small seeded random generator (mulberry32), so the same map is always drawn the same way. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** '#rrggbb' with an alpha, as a CSS colour. */
export function rgba(hex: string, alpha: number): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** Two '#rrggbb' colours mixed, t = 0 gives a, 1 gives b. */
export function mix(a: string, b: string, t: number): string {
  const x = Number.parseInt(a.slice(1), 16);
  const y = Number.parseInt(b.slice(1), 16);
  const ch = (shift: number) => Math.round(((x >> shift) & 255) * (1 - t) + ((y >> shift) & 255) * t);
  return `#${((ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).padStart(6, '0')}`;
}

/**
 * Fills a path with a soft edge. Canvas filters are not everywhere, so the blur comes from a
 * shadow: the shape is drawn far off the canvas and only its blurred shadow lands in place.
 */
export function softFill(ctx: CanvasRenderingContext2D, path: (ctx: CanvasRenderingContext2D) => void, colour: string, blurPx: number): void {
  const away = 100_000;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.shadowColor = colour;
  ctx.shadowBlur = blurPx;
  ctx.shadowOffsetX = away;
  ctx.translate(-away, 0);
  ctx.fillStyle = '#000';
  ctx.beginPath();
  path(ctx);
  ctx.fill();
  ctx.restore();
}

export function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}
