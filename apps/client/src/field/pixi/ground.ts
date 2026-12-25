// The still part of the field, drawn once per screen scale into one texture: grass with a hint of
// tree shade in the orchards, sandy banks, worn grass elsewhere, the river bed, fences and rocks.
import type { Texture } from 'pixi.js';
import type { MapLayout, WorldRect } from '../geometry.js';
import { FIELD } from '../palette.js';
import { bake, hashString, rgba, roundRect, seeded, softFill } from './bake.js';

export interface GroundCanvas {
  /** The view rectangle the texture covers. */
  view: WorldRect;
  /** CSS pixels per world unit. */
  cssScale: number;
  /** Device pixels per CSS pixel to draw at (may be less than the screen's, to keep the texture small enough). */
  density: number;
}

const REEDS = ['#738c4c', '#8aa25f', '#64793f', '#9bb06c'];
const CATTAIL = '#7a5636';

/** Corner radius of the ground, world units. */
const CORNER = 0.6;

export function bakeGround(layout: MapLayout, mapId: string, at: GroundCanvas): Texture {
  const { view, cssScale, density } = at;
  const px = cssScale * density;
  const width = (view.xMax - view.xMin) * px;
  const height = (view.yMax - view.yMin) * px;
  return bake(width, height, (ctx) => new Painter(ctx, view, px, seeded(hashString(mapId))).draw(layout), density);
}

class Painter {
  constructor(
    readonly ctx: CanvasRenderingContext2D,
    readonly view: WorldRect,
    readonly px: number,
    readonly random: () => number,
  ) {}

  X(x: number): number {
    return (x - this.view.xMin) * this.px;
  }

  Y(y: number): number {
    return (this.view.yMax - y) * this.px;
  }

  /** A world rectangle as pixel x, y, width, height (y is its top edge on screen). */
  box(r: WorldRect): [number, number, number, number] {
    return [this.X(r.xMin), this.Y(r.yMax), (r.xMax - r.xMin) * this.px, (r.yMax - r.yMin) * this.px];
  }

  draw(layout: MapLayout): void {
    const { ctx } = this;
    const [gx, gy, gw, gh] = this.box(layout.ground);
    const corner = CORNER * this.px;
    // The ground sits on the page with a soft shadow.
    softFill(ctx, (c) => roundRect(c, gx, gy + 0.12 * this.px, gw, gh, corner), 'rgba(20, 30, 20, 0.22)', 0.45 * this.px);
    ctx.save();
    ctx.beginPath();
    roundRect(ctx, gx, gy, gw, gh, corner);
    ctx.clip();
    for (const r of layout.regions.meadow) this.meadow(r);
    for (const r of layout.regions.bank) this.sand(r);
    for (const r of layout.rivers) this.wetSand(r);
    for (const r of layout.regions.orchard) this.grass(r, layout.ground);
    for (const r of layout.regions.orchard) this.orchardEdge(r, layout);
    for (const r of layout.regions.river) this.water(r, layout);
    for (const r of layout.rivers) this.reeds(r, layout.ground);
    for (const w of layout.walls) if (w.kind === 'fence') this.fence(w.rect);
    else this.rock(w.rect);
    this.vignette(layout.ground);
    ctx.restore();
    ctx.beginPath();
    roundRect(ctx, gx + 0.5, gy + 0.5, gw - 1, gh - 1, corner);
    ctx.lineWidth = Math.max(1, 0.05 * this.px);
    ctx.strokeStyle = rgba(FIELD.edge, 0.45);
    ctx.stroke();
  }

  private fill(r: WorldRect, colour: string): void {
    this.ctx.fillStyle = colour;
    this.ctx.fillRect(...this.box(r));
  }

  /** Random points inside a rectangle, about `perUnit` per square unit. */
  private scatter(r: WorldRect, perUnit: number, each: (x: number, y: number) => void): void {
    const count = Math.round((r.xMax - r.xMin) * (r.yMax - r.yMin) * perUnit);
    for (let i = 0; i < count; i++) each(r.xMin + this.random() * (r.xMax - r.xMin), r.yMin + this.random() * (r.yMax - r.yMin));
  }

  private meadow(r: WorldRect): void {
    const { ctx, px } = this;
    this.fill(r, FIELD.meadow);
    this.scatter(r, 0.08, (x, y) => {
      softFill(ctx, (c) => c.ellipse(this.X(x), this.Y(y), (0.6 + this.random()) * px, (0.4 + this.random() * 0.6) * px, 0, 0, Math.PI * 2), rgba(FIELD.meadowWorn, 0.5), 0.5 * px);
    });
    this.blades(r, 3, FIELD.grassDark, 0.28);
  }

  private sand(r: WorldRect): void {
    const { ctx, px } = this;
    this.fill(r, FIELD.sand);
    ctx.fillStyle = rgba(FIELD.sandWet, 0.35);
    this.scatter(r, 4, (x, y) => {
      ctx.beginPath();
      ctx.arc(this.X(x), this.Y(y), Math.max(0.6, (0.02 + this.random() * 0.03) * px), 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.fillStyle = rgba(FIELD.sandLight, 0.6);
    this.scatter(r, 3, (x, y) => {
      ctx.beginPath();
      ctx.arc(this.X(x), this.Y(y), Math.max(0.6, (0.02 + this.random() * 0.03) * px), 0, Math.PI * 2);
      ctx.fill();
    });
    // A few small pebbles, each with a light top.
    this.scatter(r, 0.04, (x, y) => {
      const s = (0.05 + this.random() * 0.05) * px;
      const sx = this.X(x);
      const sy = this.Y(y);
      ctx.beginPath();
      ctx.ellipse(sx, sy, s, s * 0.75, this.random() * 3, 0, Math.PI * 2);
      ctx.fillStyle = rgba('#c2b18c', 0.75);
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(sx - s * 0.2, sy - s * 0.2, s * 0.45, s * 0.3, 0, 0, Math.PI * 2);
      ctx.fillStyle = rgba(FIELD.sandLight, 0.8);
      ctx.fill();
    });
  }

  /** Darker, damp sand all around the water. */
  private wetSand(river: WorldRect): void {
    const px = this.px;
    const [x, y, w, h] = this.box(river);
    softFill(this.ctx, (c) => roundRect(c, x - 0.45 * px, y - 0.45 * px, w + 0.9 * px, h + 0.9 * px, 0.6 * px), rgba(FIELD.sandWet, 0.9), 0.6 * px);
  }

  private grass(r: WorldRect, ground: WorldRect): void {
    const { ctx, px } = this;
    ctx.save();
    ctx.beginPath();
    ctx.rect(...this.box(r));
    ctx.clip();
    this.fill(r, FIELD.grass);
    // Light through the leaves.
    this.scatter(r, 0.04, (x, y) => {
      softFill(ctx, (c) => c.ellipse(this.X(x), this.Y(y), (1.2 + this.random() * 1.6) * px, (0.8 + this.random()) * px, this.random() * 3, 0, Math.PI * 2), rgba(FIELD.grassLight, 0.5), 1.2 * px);
    });
    this.treeShade(r, ground);
    this.blades(r, 6, FIELD.grassDark, 0.4);
    this.blades(r, 3, FIELD.grassLight, 0.5);
    ctx.restore();
  }

  /**
   * The shade of trees just beyond the field: canopies whose centres sit on or past the field's
   * outer edges, so only their inner part falls on the grass and nothing marks a spot in the middle.
   * Each canopy's lobes go solid on a layer of their own, with small gaps of light knocked out and
   * leaf-sized blobs at the rim, and the layer goes on the grass faintly as one dappled shape.
   */
  private treeShade(r: WorldRect, ground: WorldRect): void {
    const { ctx } = this;
    const edges = [
      { on: r.xMin <= ground.xMin, along: 'y' as const, at: ground.xMin, inward: 1 },
      { on: r.xMax >= ground.xMax, along: 'y' as const, at: ground.xMax, inward: -1 },
      { on: r.yMin <= ground.yMin, along: 'x' as const, at: ground.yMin, inward: 1 },
    ];
    const layer = document.createElement('canvas');
    layer.width = ctx.canvas.width;
    layer.height = ctx.canvas.height;
    const shade = layer.getContext('2d');
    if (!shade) return;
    const spacing = 7;
    for (const edge of edges) {
      if (!edge.on) continue;
      const [from, to] = edge.along === 'y' ? [r.yMin, r.yMax] : [r.xMin, r.xMax];
      for (let t = from + this.random() * spacing * 0.6; t < to; t += spacing * (0.8 + this.random() * 0.7)) {
        if (this.random() < 0.25) continue;
        // The tree stands just outside the field; its canopy reaches in by one to three units.
        const depth = edge.inward * (this.random() * 1.4 - 0.4);
        const cx = edge.along === 'y' ? edge.at + depth : t;
        const cy = edge.along === 'y' ? t : edge.at + depth;
        this.canopy(shade, cx, cy, 1.6 + this.random() * 1.1);
      }
    }
    ctx.save();
    ctx.globalAlpha = 0.09;
    ctx.drawImage(layer, 0, 0);
    ctx.restore();
  }

  /** One dappled canopy shadow, drawn solid into `shade` (world centre and size in units). */
  private canopy(shade: CanvasRenderingContext2D, cx: number, cy: number, size: number): void {
    const px = this.px;
    const lobes = 5 + Math.floor(this.random() * 3);
    for (let i = 0; i < lobes; i++) {
      const a = (i / lobes) * Math.PI * 2 + this.random() * 0.7;
      const d = i === 0 ? 0 : size * (0.45 + this.random() * 0.25);
      const radius = size * (0.5 + this.random() * 0.25) * px;
      softFill(shade, (c) => c.arc(this.X(cx + Math.cos(a) * d), this.Y(cy + Math.sin(a) * d * 0.85), radius, 0, Math.PI * 2), FIELD.shade, 0.35 * px);
    }
    // Soft leaf-sized blobs at the rim, so the edge is broken, not round.
    for (let i = 0; i < 18; i++) {
      const a = this.random() * Math.PI * 2;
      const d = size * (0.95 + this.random() * 0.3);
      const leaf = (0.18 + this.random() * 0.18) * px;
      const x = this.X(cx + Math.cos(a) * d);
      const y = this.Y(cy + Math.sin(a) * d * 0.85);
      softFill(shade, (c) => c.ellipse(x, y, leaf, leaf * 0.7, this.random() * 3, 0, Math.PI * 2), FIELD.shade, 0.12 * px);
    }
    // Small gaps where light comes through.
    shade.save();
    shade.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < 14; i++) {
      const a = this.random() * Math.PI * 2;
      const d = size * Math.sqrt(this.random()) * 0.95;
      softFill(shade, (c) => c.arc(this.X(cx + Math.cos(a) * d), this.Y(cy + Math.sin(a) * d * 0.85), (0.12 + this.random() * 0.22) * px, 0, Math.PI * 2), 'rgba(0, 0, 0, 0.85)', 0.12 * px);
    }
    shade.restore();
  }

  /** Tiny strokes of grass. */
  private blades(r: WorldRect, perUnit: number, colour: string, alpha: number): void {
    const { ctx, px } = this;
    ctx.strokeStyle = rgba(colour, alpha);
    ctx.lineWidth = Math.max(0.8, 0.035 * px);
    ctx.lineCap = 'round';
    ctx.beginPath();
    this.scatter(r, perUnit, (x, y) => {
      const len = (0.1 + this.random() * 0.12) * px;
      const lean = (this.random() - 0.5) * 0.9;
      const sx = this.X(x);
      const sy = this.Y(y);
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx + Math.sin(lean) * len, sy - Math.cos(lean) * len);
    });
    ctx.stroke();
  }

  /** Where the orchard meets other ground: an uneven fringe of grass and a slightly darker rim. */
  private orchardEdge(r: WorldRect, layout: MapLayout): void {
    const { ctx, px } = this;
    const band = 0.45 * px;
    const [x, y, w, h] = this.box(r);
    const g = layout.ground;
    const midX = (r.xMin + r.xMax) / 2;
    const midY = (r.yMin + r.yMax) / 2;
    interface Side {
      inside: boolean;
      /** A world point just outside the side's middle. */
      outside: [number, number];
      /** The side from start to end in pixels, and its outward direction. */
      from: [number, number];
      to: [number, number];
      out: [number, number];
    }
    const sides: Side[] = [
      { inside: r.yMax < g.yMax, outside: [midX, r.yMax + 0.5], from: [x, y], to: [x + w, y], out: [0, -1] },
      { inside: r.yMin > g.yMin, outside: [midX, r.yMin - 0.5], from: [x, y + h], to: [x + w, y + h], out: [0, 1] },
      { inside: r.xMin > g.xMin, outside: [r.xMin - 0.5, midY], from: [x, y], to: [x, y + h], out: [-1, 0] },
      { inside: r.xMax < g.xMax, outside: [r.xMax + 0.5, midY], from: [x + w, y], to: [x + w, y + h], out: [1, 0] },
    ];
    for (const side of sides) {
      const [ox, oy] = side.outside;
      if (!side.inside || layout.regions.orchard.some((o) => ox >= o.xMin && ox <= o.xMax && oy >= o.yMin && oy <= o.yMax)) continue;
      const [x0, y0] = side.from;
      const [x1, y1] = side.to;
      const [nx, ny] = side.out;
      // Tufts of grass leaning out over the edge, unevenly spaced.
      const length = Math.hypot(x1 - x0, y1 - y0);
      const ux = (x1 - x0) / (length || 1);
      const uy = (y1 - y0) / (length || 1);
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(0.8, 0.04 * px);
      for (let along = this.random() * 0.3 * px; along < length; along += (0.25 + this.random() * 0.6) * px) {
        const bx = x0 + ux * along;
        const by = y0 + uy * along;
        const blades = 2 + Math.floor(this.random() * 3);
        ctx.strokeStyle = rgba(this.random() < 0.4 ? FIELD.grassDark : FIELD.grass, 0.85);
        ctx.beginPath();
        for (let b = 0; b < blades; b++) {
          const spread = (this.random() - 0.5) * 0.18 * px;
          const reach = (0.06 + this.random() * 0.12) * px;
          const lean = (this.random() - 0.5) * 0.12 * px;
          ctx.moveTo(bx + ux * spread - nx * 0.06 * px, by + uy * spread - ny * 0.06 * px);
          ctx.lineTo(bx + ux * (spread + lean) + nx * reach, by + uy * (spread + lean) + ny * reach);
        }
        ctx.stroke();
      }
      const gradient = ctx.createLinearGradient(x0, y0, x0 - nx * band, y0 - ny * band);
      gradient.addColorStop(0, rgba(FIELD.edge, 0.3));
      gradient.addColorStop(1, rgba(FIELD.edge, 0));
      ctx.fillStyle = gradient;
      ctx.fillRect(Math.min(x0, x1, x0 - nx * band), Math.min(y0, y1, y0 - ny * band), Math.abs(x1 - x0) || band, Math.abs(y1 - y0) || band);
    }
  }

  private water(r: WorldRect, layout: MapLayout): void {
    const { ctx, px } = this;
    const [x, y, w, h] = this.box(r);
    ctx.fillStyle = FIELD.waterShallow;
    ctx.fillRect(x, y, w, h);
    const g = layout.ground;
    // Deeper water away from the banks: insets only on the sides that meet land.
    const inset = (side: boolean, amount: number) => (side ? amount * px : -0.6 * px);
    const left = inset(r.xMin > g.xMin, 0.55);
    const right = inset(r.xMax < g.xMax, 0.55);
    const top = inset(r.yMax < g.yMax, 0.55);
    const bottom = inset(r.yMin > g.yMin, 0.55);
    softFill(ctx, (c) => c.rect(x + left, y + top, w - left - right, h - top - bottom), FIELD.water, 0.6 * px);
    const deep = 1.8;
    const dl = inset(r.xMin > g.xMin, deep);
    const dr = inset(r.xMax < g.xMax, deep);
    const dt = inset(r.yMax < g.yMax, deep);
    const db = inset(r.yMin > g.yMin, deep);
    if (w - dl - dr > px && h - dt - db > px) softFill(ctx, (c) => c.rect(x + dl, y + dt, w - dl - dr, h - dt - db), rgba(FIELD.waterDeep, 0.9), 1.6 * px);
    // A thin line of foam along the shore.
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.strokeStyle = rgba(FIELD.foam, 0.55);
    ctx.lineWidth = Math.max(1, 0.05 * px);
    ctx.beginPath();
    const wave = (from: number, to: number, at: number, horizontal: boolean) => {
      const steps = Math.max(2, Math.round(Math.abs(to - from) / (0.25 * px)));
      for (let i = 0; i <= steps; i++) {
        const along = from + ((to - from) * i) / steps;
        const off = Math.sin(along / (0.9 * px)) * 0.05 * px;
        if (horizontal) i === 0 ? ctx.moveTo(along, at + off) : ctx.lineTo(along, at + off);
        else i === 0 ? ctx.moveTo(at + off, along) : ctx.lineTo(at + off, along);
      }
    };
    const edge = 0.12 * px;
    if (r.yMin > g.yMin) wave(x, x + w, y + h - edge, true);
    if (r.yMax < g.yMax) wave(x, x + w, y + edge, true);
    if (r.xMin > g.xMin) wave(y, y + h, x + edge, false);
    if (r.xMax < g.xMax) wave(y, y + h, x + w - edge, false);
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Reeds along the shore: small clumps of upright blades, a few with a cattail head, close
   * together and fairly even, standing on the damp sand at the water's edge.
   */
  private reeds(river: WorldRect, g: WorldRect): void {
    const { px } = this;
    // Each shore as a line along the water, with the direction (world units) toward the land.
    const shores: { from: [number, number]; to: [number, number]; land: [number, number] }[] = [];
    if (river.yMin > g.yMin) shores.push({ from: [river.xMin, river.yMin], to: [river.xMax, river.yMin], land: [0, -1] });
    if (river.yMax < g.yMax) shores.push({ from: [river.xMin, river.yMax], to: [river.xMax, river.yMax], land: [0, 1] });
    if (river.xMin > g.xMin) shores.push({ from: [river.xMin, river.yMin], to: [river.xMin, river.yMax], land: [-1, 0] });
    if (river.xMax < g.xMax) shores.push({ from: [river.xMax, river.yMin], to: [river.xMax, river.yMax], land: [1, 0] });
    for (const { from, to, land } of shores) {
      const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
      for (let along = 0.5 + this.random() * 0.8; along < length - 0.5; along += 1.2 + this.random() * 1.2) {
        if (this.random() < 0.12) continue;
        const k = along / length;
        const offset = 0.15 + this.random() * 0.25;
        const x = from[0] + (to[0] - from[0]) * k + land[0] * offset;
        const y = from[1] + (to[1] - from[1]) * k + land[1] * offset;
        this.reedClump(this.X(x), this.Y(y), px);
      }
    }
  }

  /** One clump of reeds whose base is at pixel (bx, by); blades rise up the screen. */
  private reedClump(bx: number, by: number, px: number): void {
    const { ctx } = this;
    ctx.lineCap = 'round';
    softFill(ctx, (c) => c.ellipse(bx, by, 0.22 * px, 0.08 * px, 0, 0, Math.PI * 2), 'rgba(60, 70, 40, 0.3)', 0.06 * px);
    const blades = 5 + Math.floor(this.random() * 5);
    for (let i = 0; i < blades; i++) {
      const x0 = bx + (this.random() - 0.5) * 0.3 * px;
      const tall = (0.28 + this.random() * 0.3) * px;
      const lean = (this.random() - 0.5) * 0.22 * px;
      ctx.strokeStyle = REEDS[Math.floor(this.random() * REEDS.length)]!;
      ctx.lineWidth = Math.max(0.8, (0.025 + this.random() * 0.015) * px);
      ctx.beginPath();
      ctx.moveTo(x0, by);
      ctx.quadraticCurveTo(x0 + lean * 0.2, by - tall * 0.6, x0 + lean, by - tall);
      ctx.stroke();
      if (this.random() < 0.22) {
        ctx.beginPath();
        ctx.ellipse(x0 + lean * 0.75, by - tall * 0.8, 0.035 * px, 0.085 * px, Math.atan2(lean, tall), 0, Math.PI * 2);
        ctx.fillStyle = CATTAIL;
        ctx.fill();
      }
    }
  }

  private fence(r: WorldRect): void {
    const { ctx, px } = this;
    const [x, y, w, h] = this.box(r);
    const horizontal = w >= h;
    softFill(ctx, (c) => c.rect(x + 0.08 * px, y + 0.16 * px, w, h), 'rgba(40, 30, 20, 0.35)', 0.14 * px);
    // Two rails.
    ctx.fillStyle = FIELD.fence;
    const rail = Math.min(w, h) * 0.3;
    if (horizontal) {
      ctx.fillRect(x, y + h * 0.12, w, rail);
      ctx.fillRect(x, y + h * 0.58, w, rail);
    } else {
      ctx.fillRect(x + w * 0.12, y, rail, h);
      ctx.fillRect(x + w * 0.58, y, rail, h);
    }
    ctx.fillStyle = 'rgba(255, 240, 210, 0.25)';
    if (horizontal) ctx.fillRect(x, y + h * 0.12, w, rail * 0.35);
    else ctx.fillRect(x + w * 0.12, y, rail * 0.35, h);
    // Posts.
    const length = horizontal ? w : h;
    const posts = Math.max(2, Math.round(length / (1.6 * px)) + 1);
    const post = Math.min(w, h) * 0.9;
    for (let i = 0; i < posts; i++) {
      const along = (length - post) * (i / (posts - 1));
      const px0 = horizontal ? x + along : x + w / 2 - post / 2;
      const py0 = horizontal ? y + h / 2 - post / 2 : y + along;
      ctx.beginPath();
      roundRect(ctx, px0, py0, post, post, post * 0.2);
      ctx.fillStyle = FIELD.fenceDark;
      ctx.fill();
      ctx.fillStyle = 'rgba(255, 235, 200, 0.22)';
      ctx.fillRect(px0 + post * 0.15, py0 + post * 0.15, post * 0.35, post * 0.35);
    }
  }

  /**
   * A thick wall drawn as boulders: a long wall as a row of them, each an uneven rounded stone that
   * fills its part of the wall (so what is drawn is what blocks), with a darker underside, a contact
   * shadow, a short crack or two, and tufts of grass at its foot.
   */
  private rock(r: WorldRect): void {
    const horizontal = r.xMax - r.xMin >= r.yMax - r.yMin;
    const long = horizontal ? r.xMax - r.xMin : r.yMax - r.yMin;
    const short = horizontal ? r.yMax - r.yMin : r.xMax - r.xMin;
    const count = Math.max(1, Math.round(long / short));
    const part = long / count;
    for (let i = 0; i < count; i++) {
      const piece: WorldRect = horizontal
        ? { xMin: r.xMin + i * part, xMax: r.xMin + (i + 1) * part, yMin: r.yMin, yMax: r.yMax }
        : { xMin: r.xMin, xMax: r.xMax, yMin: r.yMin + i * part, yMax: r.yMin + (i + 1) * part };
      this.boulder(piece);
    }
    if (this.random() < 0.6) {
      // A small stone lying beside it, on the ground (it does not block).
      const right = this.random() < 0.5;
      this.stone(right ? r.xMax + 0.3 : r.xMin - 0.3, r.yMin + 0.15, 0.22 + this.random() * 0.1);
    }
  }

  private boulder(r: WorldRect): void {
    const { ctx, px } = this;
    const [x, y, w, h] = this.box(r);
    const cx = x + w / 2;
    const cy = y + h / 2;
    const outline = this.stoneOutline(cx, cy, w / 2, h / 2);
    softFill(ctx, (c) => c.ellipse(cx + 0.12 * px, cy + h * 0.22, w * 0.52, h * 0.36, 0, 0, Math.PI * 2), 'rgba(28, 38, 26, 0.38)', 0.3 * px);
    const stone = ctx.createLinearGradient(x, y, x + w * 0.6, y + h);
    stone.addColorStop(0, FIELD.rockLight);
    stone.addColorStop(0.55, FIELD.rock);
    stone.addColorStop(1, FIELD.rockDark);
    ctx.fillStyle = stone;
    ctx.fill(outline);
    ctx.save();
    ctx.clip(outline);
    // The underside in shadow, a lit top, and a little grain.
    softFill(ctx, (c) => c.ellipse(cx, y + h * 1.05, w * 0.7, h * 0.38, 0, 0, Math.PI * 2), rgba(FIELD.rockDark, 0.75), 0.35 * px);
    softFill(ctx, (c) => c.ellipse(cx - w * 0.16, y + h * 0.24, w * 0.3, h * 0.16, -0.25, 0, Math.PI * 2), 'rgba(255, 255, 250, 0.32)', 0.3 * px);
    ctx.fillStyle = rgba(FIELD.rockDark, 0.3);
    for (let i = 0; i < ((w * h) / (px * px)) * 2.5; i++) {
      ctx.beginPath();
      ctx.arc(x + this.random() * w, y + this.random() * h, Math.max(0.7, (0.025 + this.random() * 0.03) * px), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.strokeStyle = rgba(FIELD.rockDark, 0.7);
    ctx.lineWidth = Math.max(1, 0.035 * px);
    ctx.lineCap = 'round';
    const cracks = 1 + Math.floor(this.random() * 2);
    for (let i = 0; i < cracks; i++) {
      // From near the edge a short way in, with one bend.
      const a = this.random() * Math.PI * 2;
      const sx = cx + Math.cos(a) * w * 0.42;
      const sy = cy + Math.sin(a) * h * 0.42;
      const len = Math.min(w, h) * (0.14 + this.random() * 0.12);
      const bend = a + Math.PI + (this.random() - 0.5) * 1.2;
      const mx = sx + Math.cos(bend) * len;
      const my = sy + Math.sin(bend) * len;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(mx, my);
      ctx.lineTo(mx + Math.cos(bend + 0.7) * len * 0.6, my + Math.sin(bend + 0.7) * len * 0.6);
      ctx.stroke();
    }
    ctx.restore();
    ctx.lineWidth = Math.max(1, 0.04 * px);
    ctx.strokeStyle = rgba(FIELD.rockDark, 0.8);
    ctx.stroke(outline);
    this.tufts(x + w * 0.1, x + w * 0.9, y + h * 0.93);
  }

  /** A small loose stone at world (x, y), `size` units across. */
  private stone(x: number, y: number, size: number): void {
    const { ctx, px } = this;
    const sx = this.X(x);
    const sy = this.Y(y);
    const half = (size / 2) * px;
    const outline = this.stoneOutline(sx, sy, half * 1.15, half * 0.85);
    softFill(ctx, (c) => c.ellipse(sx + 0.04 * px, sy + half * 0.5, half * 1.2, half * 0.6, 0, 0, Math.PI * 2), 'rgba(28, 38, 26, 0.35)', 0.08 * px);
    const fill = ctx.createLinearGradient(sx - half, sy - half, sx + half, sy + half);
    fill.addColorStop(0, FIELD.rockLight);
    fill.addColorStop(1, FIELD.rockDark);
    ctx.fillStyle = fill;
    ctx.fill(outline);
    ctx.lineWidth = Math.max(1, 0.03 * px);
    ctx.strokeStyle = rgba(FIELD.rockDark, 0.8);
    ctx.stroke(outline);
  }

  /**
   * An uneven rounded outline that stays within the half-sizes (hx, hy) around (cx, cy): a
   * squarish superellipse, so it fills a wall's corners, with five to seven gentle lobes.
   */
  private stoneOutline(cx: number, cy: number, hx: number, hy: number): Path2D {
    const n = 6 + Math.floor(this.random() * 3);
    const turn = this.random() * Math.PI * 2;
    const points: [number, number][] = [];
    for (let i = 0; i < n * 2; i++) {
      const a = turn + (i / (n * 2)) * Math.PI * 2;
      const c = Math.cos(a);
      const sn = Math.sin(a);
      const square = 1 / Math.pow(Math.pow(Math.abs(c), 3) + Math.pow(Math.abs(sn), 3), 1 / 3);
      // On or inside the superellipse, so inside the box; the curves through the points stay inside too.
      const k = (i % 2 === 0 ? 0.9 + this.random() * 0.1 : 0.84 + this.random() * 0.1) * square;
      points.push([cx + c * hx * k, cy + sn * hy * k]);
    }
    const path = new Path2D();
    const mid = (i: number): [number, number] => {
      const a = points[i % points.length]!;
      const b = points[(i + 1) % points.length]!;
      return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    };
    const start = mid(0);
    path.moveTo(start[0], start[1]);
    for (let i = 1; i <= points.length; i++) {
      const p = points[i % points.length]!;
      const m = mid(i);
      path.quadraticCurveTo(p[0], p[1], m[0], m[1]);
    }
    path.closePath();
    return path;
  }

  /** A few tufts of grass along pixel row `y` from x0 to x1. */
  private tufts(x0: number, x1: number, y: number): void {
    const { ctx, px } = this;
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(0.8, 0.03 * px);
    for (let x = x0 + this.random() * 0.3 * px; x < x1; x += (0.35 + this.random() * 0.5) * px) {
      ctx.strokeStyle = rgba(this.random() < 0.5 ? FIELD.grassDark : FIELD.edge, 0.9);
      ctx.beginPath();
      for (let b = 0; b < 3; b++) {
        const lean = (b - 1) * 0.07 * px + (this.random() - 0.5) * 0.04 * px;
        const tall = (0.1 + this.random() * 0.1) * px;
        ctx.moveTo(x + (b - 1) * 0.03 * px, y);
        ctx.lineTo(x + lean, y - tall);
      }
      ctx.stroke();
    }
  }

  /** A faint darkening along the ground's border, to frame it. */
  private vignette(g: WorldRect): void {
    const { ctx, px } = this;
    const [x, y, w, h] = this.box(g);
    const band = 0.7 * px;
    const shade = rgba(FIELD.shadow, 0.13);
    const clear = rgba(FIELD.shadow, 0);
    const sides: [number, number, number, number, number, number, number, number][] = [
      [x, y, w, band, 0, y, 0, y + band],
      [x, y + h - band, w, band, 0, y + h, 0, y + h - band],
      [x, y, band, h, x, 0, x + band, 0],
      [x + w - band, y, band, h, x + w, 0, x + w - band, 0],
    ];
    for (const [rx, ry, rw, rh, x0, y0, x1, y1] of sides) {
      const grad = ctx.createLinearGradient(x0, y0, x1, y1);
      grad.addColorStop(0, shade);
      grad.addColorStop(1, clear);
      ctx.fillStyle = grad;
      ctx.fillRect(rx, ry, rw, rh);
    }
  }
}
