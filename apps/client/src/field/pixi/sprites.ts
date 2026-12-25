// The small pictures on the field, drawn once per screen scale: oranges, three kinds of trash,
// characters, their eyes, rings, labels and the shapes effects are made of.
import type { Texture } from 'pixi.js';
import { RING_REACH, ringMetrics } from '../geometry.js';
import { TRASH_SCALE, TRASH_TEXTURE, type TrashKind } from '../item-art.js';
import { FIELD, FROZEN, ORANGE, playerColour, TRASH } from '../palette.js';
import { bake, mix, rgba, roundRect, softFill } from './bake.js';

export { TRASH_KINDS, type TrashKind } from '../item-art.js';

/** Label heights in CSS pixels: about 0.82 units (20 px on a laptop-sized field), within these limits. */
const LABEL_UNITS = 0.82;
const LABEL_MIN_PX = 16;
const LABEL_MAX_PX = 24;
const LABEL_FONT = '"IBM Plex Sans", system-ui, sans-serif';

export interface SpriteSizes {
  /** Device pixels per world unit. */
  px: number;
  /** CSS pixels per world unit (labels keep a readable size whatever the density). */
  cssScale: number;
  /** Device pixels per CSS pixel. */
  density: number;
  playerRadius: number;
}

/** A texture (sized in CSS pixels at the scale it was drawn for) and the world units it covers. */
export interface Baked {
  texture: Texture;
  /** World units across. */
  worldWidth: number;
  worldHeight: number;
}

export class FieldSprites {
  readonly orange: Baked;
  readonly trash: Record<TrashKind, Baked>;
  readonly shadow: Baked;
  readonly eye: Baked;
  readonly pupil: Baked;
  readonly ring: Baked;
  readonly frozen: Baked;
  readonly dot: Baked;
  readonly circle: Baked;
  private readonly bodies = new Map<number, Baked>();
  private readonly labels = new Map<string, Baked>();
  private readonly reaches = new Map<number, Baked>();

  constructor(readonly sizes: SpriteSizes) {
    this.orange = this.make(1.7, 1.7, drawOrange);
    this.trash = {
      bottle: this.make(TRASH_TEXTURE, TRASH_TEXTURE, drawBottle),
      can: this.make(TRASH_TEXTURE, TRASH_TEXTURE, drawCan),
      bag: this.make(TRASH_TEXTURE, TRASH_TEXTURE, drawBag),
    };
    const r = sizes.playerRadius;
    this.shadow = this.make(r * 3, r * 2.4, (ctx, w, h, px) => {
      softFill(ctx, (c) => c.ellipse(w / 2, h / 2, r * 0.95 * px, r * 0.62 * px, 0, 0, Math.PI * 2), 'rgba(22, 34, 20, 0.38)', r * 0.3 * px);
    });
    this.eye = this.make(0.56, 0.62, (ctx, w, h, px) => {
      ctx.beginPath();
      ctx.ellipse(w / 2, h / 2, 0.2 * px, 0.235 * px, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      // A firm rim, so eyes read on the ivory body too.
      ctx.lineWidth = Math.max(1, 0.042 * px);
      ctx.strokeStyle = rgba(FIELD.ink, 0.72);
      ctx.stroke();
    });
    this.pupil = this.make(0.28, 0.28, (ctx, w, h, px) => {
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, 0.105 * px, 0, Math.PI * 2);
      ctx.fillStyle = FIELD.ink;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(w / 2 - 0.035 * px, h / 2 - 0.035 * px, 0.03 * px, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.fill();
    });
    this.ring = this.make((r + RING_REACH + 0.15) * 2, (r + RING_REACH + 0.15) * 2, (ctx, w, h, px) => {
      // A white line with a thin dark edge on each side, held off the body by a band of the ground
      // (RING_GAP), so the ring stays apart from a near-white body and reads on sand and water.
      const { radius, line, edge } = ringMetrics(r, px, this.sizes.density);
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, radius, 0, Math.PI * 2);
      ctx.lineWidth = line + 2 * edge;
      ctx.strokeStyle = rgba(FIELD.ink, 0.6);
      ctx.stroke();
      ctx.lineWidth = line;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
    });
    this.frozen = this.make((r + 0.6) * 2, (r + 0.6) * 2, (ctx, w, h, px) => {
      softFill(ctx, (c) => c.arc(w / 2, h / 2, (r + 0.22) * px, 0, Math.PI * 2), rgba(FROZEN, 0.95), 0.25 * px);
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, (r + 0.16) * px, 0, Math.PI * 2);
      ctx.lineWidth = Math.max(1.5, 0.06 * px);
      ctx.strokeStyle = 'rgba(120, 170, 210, 0.85)';
      ctx.setLineDash([0.18 * px, 0.12 * px]);
      ctx.stroke();
    });
    this.dot = this.make(0.3, 0.3, (ctx, w, h, px) => {
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, 0.12 * px, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
    });
    this.circle = this.make(2.2, 2.2, (ctx, w, h, px) => {
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, 1 * px, 0, Math.PI * 2);
      ctx.lineWidth = Math.max(1.5, 0.08 * px);
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
    });
  }

  /** The body of the character on this seat. */
  body(seat: number): Baked {
    const colour = playerColour(seat);
    let baked = this.bodies.get(seat);
    if (!baked) {
      const r = this.sizes.playerRadius;
      baked = this.make((r + 0.2) * 2, (r + 0.2) * 2, (ctx, w, h, px) => drawBody(ctx, w / 2, h / 2, r * px, px, this.sizes.density, colour.body, colour.shade));
      this.bodies.set(seat, baked);
    }
    return baked;
  }

  /**
   * A faint dashed circle of `radius` world units around a character: how far the punish key
   * reaches. A thin line at every size (it is drawn at this radius, not scaled up from a small one).
   */
  reach(radius: number): Baked {
    let baked = this.reaches.get(radius);
    if (!baked) {
      const side = (radius + 0.2) * 2;
      baked = this.make(side, side, (ctx, w, h, px) => {
        ctx.beginPath();
        ctx.arc(w / 2, h / 2, radius * px, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
        ctx.fill();
        ctx.lineWidth = Math.max(1.5 * this.sizes.density, 0.05 * px);
        ctx.setLineDash([0.32 * px, 0.22 * px]);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.8)';
        ctx.stroke();
      });
      this.reaches.set(radius, baked);
    }
    return baked;
  }

  /** A dark pill with words in it (the letter under every character, "You" above the own one). */
  label(text: string, strong = false): Baked {
    const key = `${strong ? 1 : 0}:${text}`;
    let baked = this.labels.get(key);
    if (!baked) {
      baked = this.makeLabel(text, strong);
      this.labels.set(key, baked);
    }
    return baked;
  }

  destroy(): void {
    const all = [this.orange, ...Object.values(this.trash), this.shadow, this.eye, this.pupil, this.ring, this.frozen, this.dot, this.circle, ...this.bodies.values(), ...this.labels.values(), ...this.reaches.values()];
    for (const baked of all) baked.texture.destroy(true);
    this.bodies.clear();
    this.labels.clear();
    this.reaches.clear();
  }

  // ---------------------------------------------------------------- inside

  private make(worldWidth: number, worldHeight: number, draw: (ctx: CanvasRenderingContext2D, w: number, h: number, px: number) => void): Baked {
    const { px, density, cssScale } = this.sizes;
    const texture = bake(worldWidth * px, worldHeight * px, (ctx, w, h) => draw(ctx, w, h, px), density);
    return { texture, worldWidth: texture.width / cssScale, worldHeight: texture.height / cssScale };
  }

  private makeLabel(text: string, strong: boolean): Baked {
    const { density, cssScale } = this.sizes;
    const heightCss = Math.max(LABEL_MIN_PX, Math.min(LABEL_MAX_PX, LABEL_UNITS * cssScale)) + (strong ? 2 : 0);
    const h = heightCss * density;
    const fontPx = Math.round(heightCss * 0.7) * density;
    const font = `600 ${fontPx}px ${LABEL_FONT}`;
    const measure = document.createElement('canvas').getContext('2d');
    let textWidth = fontPx * 0.6 * text.length;
    if (measure) {
      measure.font = font;
      textWidth = measure.measureText(text).width;
    }
    const w = Math.max(h, textWidth + h * 0.75);
    const texture = bake(w + 2 * density, h + 2 * density, (ctx) => {
      ctx.translate(density, density);
      ctx.beginPath();
      roundRect(ctx, 0, 0, w, h, h / 2);
      ctx.fillStyle = strong ? 'rgba(30, 28, 31, 0.86)' : 'rgba(30, 28, 31, 0.74)';
      ctx.fill();
      ctx.lineWidth = density;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
      ctx.stroke();
      ctx.font = font;
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, w / 2, h / 2 + density * 0.5);
    }, density);
    return { texture, worldWidth: texture.width / cssScale, worldHeight: texture.height / cssScale };
  }
}

// ---------------------------------------------------------------- the drawings

function drawOrange(ctx: CanvasRenderingContext2D, w: number, h: number, px: number): void {
  const cx = w / 2;
  const cy = h / 2 + 0.06 * px;
  const R = 0.56 * px;
  // A firm contact shadow, so the orange stands off the grass also where its lightness is the grass's.
  softFill(ctx, (c) => c.ellipse(cx + 0.07 * px, cy + 0.12 * px, R * 0.98, R * 0.8, 0, 0, Math.PI * 2), 'rgba(28, 48, 24, 0.42)', 0.14 * px);
  const body = ctx.createRadialGradient(cx - 0.32 * R, cy - 0.38 * R, R * 0.08, cx, cy, R);
  body.addColorStop(0, ORANGE.light);
  body.addColorStop(0.45, ORANGE.body);
  body.addColorStop(1, ORANGE.dark);
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.fillStyle = body;
  ctx.fill();
  ctx.lineWidth = Math.max(1, 0.04 * px);
  ctx.strokeStyle = rgba(ORANGE.rim, 0.8);
  ctx.stroke();
  // A few pores in the peel.
  ctx.fillStyle = rgba(ORANGE.rim, 0.16);
  const pores: [number, number][] = [[-0.35, 0.2], [0.3, 0.35], [0.1, -0.1], [-0.1, 0.5], [0.45, -0.05], [-0.45, -0.2], [0.2, 0.62]];
  for (const [x, y] of pores) {
    ctx.beginPath();
    ctx.arc(cx + x * R, cy + y * R, Math.max(0.6, 0.022 * px), 0, Math.PI * 2);
    ctx.fill();
  }
  // Soft shine.
  softFill(ctx, (c) => c.ellipse(cx - 0.34 * R, cy - 0.42 * R, R * 0.2, R * 0.13, -0.6, 0, Math.PI * 2), 'rgba(255, 246, 220, 0.75)', 0.05 * px);
  // Stem and leaf.
  ctx.beginPath();
  ctx.arc(cx + 0.04 * R, cy - 0.86 * R, Math.max(1, 0.05 * px), 0, Math.PI * 2);
  ctx.fillStyle = ORANGE.stem;
  ctx.fill();
  ctx.save();
  ctx.translate(cx + 0.36 * R, cy - 0.98 * R);
  ctx.rotate(-0.5);
  const leaf = ctx.createLinearGradient(-0.22 * px, 0, 0.22 * px, 0);
  leaf.addColorStop(0, ORANGE.leaf);
  leaf.addColorStop(1, ORANGE.leafLight);
  ctx.beginPath();
  ctx.moveTo(-0.24 * px, 0);
  ctx.quadraticCurveTo(0, -0.15 * px, 0.24 * px, 0);
  ctx.quadraticCurveTo(0, 0.15 * px, -0.24 * px, 0);
  ctx.fillStyle = leaf;
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-0.2 * px, 0);
  ctx.lineTo(0.18 * px, 0);
  ctx.lineWidth = Math.max(0.8, 0.018 * px);
  ctx.strokeStyle = 'rgba(230, 250, 210, 0.6)';
  ctx.stroke();
  ctx.restore();
}

/**
 * The wet shadow and a faint lighter ring on the water around a floating piece of trash. Round and
 * centred, because each item is turned its own way on the field (items.ts).
 */
function floatRing(ctx: CanvasRenderingContext2D, cx: number, cy: number, px: number): void {
  // The wet patch is as wide as the touch size, the faint ring a little wider.
  softFill(ctx, (c) => c.arc(cx, cy + 0.03 * px, 0.5 * px, 0, Math.PI * 2), 'rgba(16, 52, 70, 0.3)', 0.14 * px);
  ctx.beginPath();
  ctx.arc(cx, cy, 0.66 * px, 0, Math.PI * 2);
  ctx.lineWidth = Math.max(1, 0.03 * px);
  ctx.strokeStyle = 'rgba(235, 250, 250, 0.12)';
  ctx.stroke();
}

function drawBottle(ctx: CanvasRenderingContext2D, w: number, h: number, px: number): void {
  const cx = w / 2;
  const cy = h / 2;
  floatRing(ctx, cx, cy, px);
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(TRASH_SCALE.bottle, TRASH_SCALE.bottle);
  const len = 0.86 * px;
  const wide = 0.36 * px;
  ctx.beginPath();
  roundRect(ctx, -len / 2, -wide / 2, len * 0.72, wide, wide * 0.4);
  ctx.fillStyle = rgba(TRASH.glass, 0.95);
  ctx.fill();
  // Shoulders and neck.
  ctx.beginPath();
  ctx.moveTo(len * 0.2, -wide / 2);
  ctx.quadraticCurveTo(len * 0.33, -wide / 2, len * 0.36, -wide * 0.2);
  ctx.lineTo(len * 0.5, -wide * 0.2);
  ctx.lineTo(len * 0.5, wide * 0.2);
  ctx.lineTo(len * 0.36, wide * 0.2);
  ctx.quadraticCurveTo(len * 0.33, wide / 2, len * 0.2, wide / 2);
  ctx.closePath();
  ctx.fill();
  ctx.lineWidth = Math.max(1, 0.035 * px);
  ctx.strokeStyle = mix(TRASH.glassDark, FIELD.ink, 0.3);
  ctx.beginPath();
  roundRect(ctx, -len / 2, -wide / 2, len * 0.72, wide, wide * 0.4);
  ctx.stroke();
  // Cap.
  ctx.beginPath();
  roundRect(ctx, len * 0.48, -wide * 0.26, 0.09 * px, wide * 0.52, 0.02 * px);
  ctx.fillStyle = TRASH.cap;
  ctx.fill();
  // Label band and shine.
  ctx.fillStyle = rgba(TRASH.glassDark, 0.55);
  ctx.fillRect(-len * 0.22, -wide / 2 + 1, len * 0.2, wide - 2);
  ctx.beginPath();
  ctx.moveTo(-len * 0.44, -wide * 0.22);
  ctx.lineTo(len * 0.3, -wide * 0.22);
  ctx.lineWidth = Math.max(1, 0.035 * px);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
  ctx.lineCap = 'round';
  ctx.stroke();
  ctx.restore();
}

function drawCan(ctx: CanvasRenderingContext2D, w: number, h: number, px: number): void {
  const cx = w / 2;
  const cy = h / 2;
  floatRing(ctx, cx, cy, px);
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(TRASH_SCALE.can, TRASH_SCALE.can);
  const len = 0.72 * px;
  const wide = 0.44 * px;
  const metal = ctx.createLinearGradient(0, -wide / 2, 0, wide / 2);
  metal.addColorStop(0, TRASH.canDark);
  metal.addColorStop(0.35, '#f2f4f6');
  metal.addColorStop(1, TRASH.canDark);
  ctx.beginPath();
  roundRect(ctx, -len / 2, -wide / 2, len, wide, wide * 0.18);
  ctx.fillStyle = metal;
  ctx.fill();
  ctx.fillStyle = TRASH.canBand;
  ctx.fillRect(-len * 0.18, -wide / 2, len * 0.36, wide);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
  ctx.fillRect(-len * 0.18, -wide * 0.28, len * 0.36, wide * 0.14);
  ctx.lineWidth = Math.max(1, 0.03 * px);
  ctx.strokeStyle = mix(TRASH.canDark, FIELD.ink, 0.25);
  ctx.beginPath();
  roundRect(ctx, -len / 2, -wide / 2, len, wide, wide * 0.18);
  ctx.stroke();
  // The rims at both ends.
  ctx.beginPath();
  ctx.moveTo(-len / 2 + 0.05 * px, -wide / 2);
  ctx.lineTo(-len / 2 + 0.05 * px, wide / 2);
  ctx.moveTo(len / 2 - 0.05 * px, -wide / 2);
  ctx.lineTo(len / 2 - 0.05 * px, wide / 2);
  ctx.strokeStyle = rgba(FIELD.ink, 0.25);
  ctx.stroke();
  ctx.restore();
}

/**
 * A thin plastic bag floating flat: a pale, see-through blue-grey body with two loop handles and
 * straight creases. No dark outline: on the field a dark outline marks a character.
 */
function drawBag(ctx: CanvasRenderingContext2D, w: number, h: number, px: number): void {
  const cx = w / 2;
  const cy = h / 2;
  floatRing(ctx, cx, cy, px);
  ctx.save();
  ctx.translate(cx, cy + 0.06 * px * TRASH_SCALE.bag);
  ctx.scale(TRASH_SCALE.bag, TRASH_SCALE.bag);
  const u = px;
  // The body: a soft trapezoid, wider at the bottom, its edges a little crumpled.
  const body = new Path2D();
  body.moveTo(-0.26 * u, -0.2 * u);
  body.lineTo(-0.1 * u, -0.22 * u);
  body.lineTo(0.08 * u, -0.2 * u);
  body.lineTo(0.27 * u, -0.22 * u);
  body.quadraticCurveTo(0.33 * u, 0.02 * u, 0.36 * u, 0.24 * u);
  body.quadraticCurveTo(0.3 * u, 0.33 * u, 0.12 * u, 0.3 * u);
  body.lineTo(-0.06 * u, 0.33 * u);
  body.quadraticCurveTo(-0.3 * u, 0.34 * u, -0.36 * u, 0.25 * u);
  body.quadraticCurveTo(-0.33 * u, 0.0 * u, -0.26 * u, -0.2 * u);
  body.closePath();
  const fill = ctx.createLinearGradient(-0.36 * u, -0.22 * u, 0.36 * u, 0.34 * u);
  fill.addColorStop(0, rgba(TRASH.bagLight, 0.9));
  fill.addColorStop(0.55, rgba(TRASH.bag, 0.84));
  fill.addColorStop(1, rgba(TRASH.bagShade, 0.84));
  ctx.fillStyle = fill;
  ctx.fill(body);
  ctx.lineWidth = Math.max(1, 0.025 * u);
  ctx.strokeStyle = rgba(TRASH.bagEdge, 0.7);
  ctx.stroke(body);
  // Two loop handles at the top.
  ctx.lineWidth = Math.max(1.2, 0.05 * u);
  ctx.strokeStyle = rgba(TRASH.bagEdge, 0.85);
  ctx.lineCap = 'round';
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.ellipse(side * 0.15 * u, -0.29 * u, 0.075 * u, 0.1 * u, side * 0.25, Math.PI * 0.95, Math.PI * 2.05);
    ctx.stroke();
  }
  // Straight creases and a highlight along one side.
  ctx.lineWidth = Math.max(0.8, 0.02 * u);
  ctx.strokeStyle = rgba(TRASH.bagEdge, 0.55);
  ctx.beginPath();
  ctx.moveTo(-0.14 * u, -0.12 * u);
  ctx.lineTo(-0.04 * u, 0.24 * u);
  ctx.moveTo(0.12 * u, -0.1 * u);
  ctx.lineTo(0.2 * u, 0.18 * u);
  ctx.stroke();
  ctx.lineWidth = Math.max(1, 0.04 * u);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.7)';
  ctx.beginPath();
  ctx.moveTo(-0.24 * u, -0.1 * u);
  ctx.lineTo(-0.28 * u, 0.18 * u);
  ctx.stroke();
  ctx.restore();
}

/**
 * A character's body: a soft round fill, a light inner rim and a firm dark outline (at least 2 CSS
 * pixels), so each body stands clear of grass, sand and water whatever its colour and in every
 * kind of colour vision: dark bodies by the light rim, light ones by the dark line.
 */
function drawBody(ctx: CanvasRenderingContext2D, cx: number, cy: number, R: number, px: number, density: number, body: string, shade: string): void {
  const outline = Math.max(2 * density, 0.085 * px);
  const rim = Math.max(1 * density, 0.035 * px);
  // On a very small field the minimum line widths can exceed the body; a negative radius would throw.
  const fillR = Math.max(0, R - outline / 2);
  const fill = ctx.createRadialGradient(cx - 0.35 * R, cy - 0.42 * R, R * 0.1, cx, cy, fillR);
  fill.addColorStop(0, mix(body, '#ffffff', 0.28));
  fill.addColorStop(0.55, body);
  fill.addColorStop(1, shade);
  ctx.beginPath();
  ctx.arc(cx, cy, fillR, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cx, cy, Math.max(0, fillR - outline / 2 - rim / 2), 0, Math.PI * 2);
  ctx.lineWidth = rim;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, fillR, 0, Math.PI * 2);
  ctx.lineWidth = outline;
  ctx.strokeStyle = rgba(FIELD.ink, 0.82);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, Math.max(0, fillR - outline - rim), Math.PI * 1.05, Math.PI * 1.6);
  ctx.lineWidth = Math.max(1, 0.04 * px);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.4)';
  ctx.lineCap = 'round';
  ctx.stroke();
}
