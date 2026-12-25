// The moving water: two layers of soft light streaks drifting slowly downstream (to the right) over
// each river, at different speeds. With reduced motion they stay still.
import { Container, TilingSprite, type Texture } from 'pixi.js';
import type { Transform, WorldRect } from '../geometry.js';
import { screenX, screenY } from '../geometry.js';
import { bake, seeded } from './bake.js';

/** The tile, world units. */
const TILE_W = 9;
const TILE_H = 4.5;

interface Layer {
  speed: number;
  alpha: number;
  streaks: number;
  seed: number;
}

/** Downstream speeds in world units a second. */
const LAYERS: readonly Layer[] = [
  { speed: 0.42, alpha: 0.9, streaks: 11, seed: 7 },
  { speed: 0.22, alpha: 0.6, streaks: 8, seed: 19 },
];

/** River edges stay clear of streaks by this much (world units), so the foam line reads. */
const INSET = 0.3;

export class Water {
  readonly view = new Container();
  private readonly textures: Texture[];
  private readonly sprites: { sprite: TilingSprite; layer: Layer }[] = [];
  constructor(rivers: readonly WorldRect[], t: Transform, density: number) {
    this.textures = LAYERS.map((layer) => tile(layer, t.scale * density, density));
    for (const river of rivers) {
      const r = { xMin: river.xMin + INSET, xMax: river.xMax - INSET, yMin: river.yMin + INSET, yMax: river.yMax - INSET };
      if (r.xMax <= r.xMin || r.yMax <= r.yMin) continue;
      LAYERS.forEach((layer, i) => {
        const sprite = new TilingSprite({
          texture: this.textures[i]!,
          width: (r.xMax - r.xMin) * t.scale,
          height: (r.yMax - r.yMin) * t.scale,
        });
        sprite.position.set(screenX(t, r.xMin), screenY(t, r.yMax));
        sprite.alpha = layer.alpha;
        // Each river starts at another point of the tile, so two rivers do not look the same.
        sprite.tilePosition.set(-r.xMin * t.scale * 0.37, 0);
        this.view.addChild(sprite);
        this.sprites.push({ sprite, layer });
      });
    }
  }

  /** Moves the water to time `seconds`. */
  update(seconds: number, scale: number): void {
    for (const { sprite, layer } of this.sprites) {
      sprite.tilePosition.x = (seconds * layer.speed * scale) % (TILE_W * scale);
      sprite.alpha = layer.alpha * (0.85 + 0.15 * Math.sin(seconds * 0.5 + layer.seed));
    }
  }

  destroy(): void {
    this.view.destroy({ children: true });
    for (const texture of this.textures) texture.destroy(true);
  }
}

function tile(layer: Layer, px: number, density: number): Texture {
  const random = seeded(layer.seed);
  return bake(TILE_W * px, TILE_H * px, (ctx, w, h) => {
    ctx.lineCap = 'round';
    for (let i = 0; i < layer.streaks; i++) {
      const length = (0.7 + random() * 1.6) * px;
      const x = random() * w;
      const y = random() * h;
      const thick = (0.05 + random() * 0.05) * px;
      const alpha = 0.16 + random() * 0.18;
      const bend = (random() - 0.5) * 0.12 * px;
      // Drawn again across the edges so the tile repeats without a seam.
      for (const dx of [-w, 0, w]) {
        for (const dy of [-h, 0, h]) {
          const sx = x + dx;
          const sy = y + dy;
          if (sx + length < 0 || sx - length > w || sy + thick < -px || sy - thick > h + px) continue;
          const g = ctx.createLinearGradient(sx, 0, sx + length, 0);
          g.addColorStop(0, 'rgba(255, 255, 255, 0)');
          g.addColorStop(0.5, `rgba(255, 255, 255, ${alpha})`);
          g.addColorStop(1, 'rgba(255, 255, 255, 0)');
          ctx.strokeStyle = g;
          ctx.lineWidth = thick;
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.quadraticCurveTo(sx + length / 2, sy + bend, sx + length, sy);
          ctx.stroke();
        }
      }
    }
  }, density);
}
