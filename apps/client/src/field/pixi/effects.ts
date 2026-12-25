// Short effects: an eaten orange pops in a small burst, cleaned trash leaves ripples on the water,
// a key press that reaches someone shows as a pale pulse. Effect records and their sprites are
// pooled. With reduced motion an effect is a brief fade in place, with nothing flying or growing.
import { Container, Sprite } from 'pixi.js';
import type { Transform } from '../geometry.js';
import { screenX, screenY } from '../geometry.js';
import { FIELD, FROZEN, hexNumber, ORANGE } from '../palette.js';
import { easeOut } from './items.js';
import type { FieldSprites } from './sprites.js';

type Kind = 'pop' | 'ripple' | 'pulse';

const PARTICLES = 8;
const RINGS = 2;

interface Effect {
  kind: Kind;
  start: number;
  x: number;
  y: number;
  particles: Sprite[];
  rings: Sprite[];
  angles: number[];
  active: boolean;
}

const DURATION: Record<Kind, number> = { pop: 460, ripple: 900, pulse: 650 };

const ORANGE_TINT = hexNumber(ORANGE.body);
const LIGHT_TINT = hexNumber(ORANGE.light);
const LEAF_TINT = hexNumber(ORANGE.leafLight);
const FOAM_TINT = hexNumber(FIELD.foam);
const FROZEN_TINT = hexNumber(FROZEN);

export class EffectLayer {
  /** Ripples and bursts sit under the characters; pulses over them. */
  readonly below = new Container();
  readonly above = new Container();
  private readonly effects: Effect[] = [];

  constructor(private sprites: FieldSprites) {}

  retexture(sprites: FieldSprites): void {
    this.sprites = sprites;
    for (const e of this.effects) {
      for (const s of e.particles) s.texture = sprites.dot.texture;
      for (const s of e.rings) s.texture = sprites.circle.texture;
    }
  }

  /** An orange eaten at x, y; `away` (radians, screen space) points away from the eater, or null. */
  pop(now: number, x: number, y: number, away: number | null): void {
    this.start('pop', now, x, y, away);
  }

  ripple(now: number, x: number, y: number): void {
    this.start('ripple', now, x, y);
  }

  pulse(now: number, x: number, y: number): void {
    this.start('pulse', now, x, y);
  }

  update(now: number, t: Transform, motion: boolean): void {
    const unit = t.scale / this.sprites.sizes.cssScale;
    for (const e of this.effects) {
      if (!e.active) continue;
      const k = (now - e.start) / DURATION[e.kind];
      if (k >= 1) {
        this.stop(e);
        continue;
      }
      const sx = screenX(t, e.x);
      const sy = screenY(t, e.y);
      if (e.kind === 'pop') this.drawPop(e, k, sx, sy, t, unit, motion);
      else if (e.kind === 'ripple') this.drawRipple(e, now, sx, sy, unit, motion);
      else this.drawPulse(e, k, sx, sy, unit, motion);
    }
  }

  destroy(): void {
    this.below.destroy({ children: true });
    this.above.destroy({ children: true });
    this.effects.length = 0;
  }

  // ---------------------------------------------------------------- inside

  private start(kind: Kind, now: number, x: number, y: number, away: number | null = null): void {
    let e = this.effects.find((candidate) => !candidate.active);
    if (!e) {
      e = { kind, start: now, x, y, particles: [], rings: [], angles: [], active: false };
      for (let i = 0; i < PARTICLES; i++) {
        const s = new Sprite(this.sprites.dot.texture);
        s.anchor.set(0.5);
        e.particles.push(s);
        e.angles.push(0);
      }
      for (let i = 0; i < RINGS; i++) {
        const s = new Sprite(this.sprites.circle.texture);
        s.anchor.set(0.5);
        e.rings.push(s);
      }
      this.effects.push(e);
    }
    e.kind = kind;
    e.start = now;
    e.x = x;
    e.y = y;
    e.active = true;
    // A character walks on over a burst or a ripple; only a pulse on a character sits above it.
    const layer = kind === 'pulse' ? this.above : this.below;
    for (let i = 0; i < PARTICLES; i++) {
      const wobble = (x * 13 + y * 7 + i * 1.7) % 0.6;
      // A full ring, or a fan of about 200 degrees turned away from the eater.
      e.angles[i] = away === null ? (i / PARTICLES) * Math.PI * 2 + wobble : away + ((i / (PARTICLES - 1)) - 0.5) * 3.5 + wobble - 0.3;
      const s = e.particles[i]!;
      s.tint = i % 4 === 3 ? LEAF_TINT : i % 2 ? LIGHT_TINT : ORANGE_TINT;
      s.visible = kind === 'pop';
      layer.addChild(s);
    }
    for (const ring of e.rings) {
      ring.tint = kind === 'pop' ? LIGHT_TINT : kind === 'ripple' ? FOAM_TINT : FROZEN_TINT;
      ring.visible = true;
      layer.addChild(ring);
    }
  }

  private stop(e: Effect): void {
    e.active = false;
    for (const s of e.particles) {
      s.visible = false;
      s.parent?.removeChild(s);
    }
    for (const s of e.rings) {
      s.visible = false;
      s.parent?.removeChild(s);
    }
  }

  /** Ring radius in world units is the ring sprite's scale (its texture is a ring of radius 1). */
  private ring(s: Sprite, x: number, y: number, radius: number, alpha: number, unit: number): void {
    s.position.set(x, y);
    s.scale.set(radius * unit);
    s.alpha = alpha;
    s.visible = alpha > 0.01;
  }

  private drawPop(e: Effect, k: number, x: number, y: number, t: Transform, unit: number, motion: boolean): void {
    const out = easeOut(k);
    if (!motion) {
      for (const s of e.particles) s.visible = false;
      this.ring(e.rings[0]!, x, y, 0.45, 0.6 * (1 - k), unit);
      e.rings[1]!.visible = false;
      return;
    }
    for (let i = 0; i < PARTICLES; i++) {
      const s = e.particles[i]!;
      const a = e.angles[i]!;
      const d = (0.35 + 0.65 * out) * t.scale;
      s.visible = true;
      s.position.set(x + Math.cos(a) * d, y + Math.sin(a) * d - 0.15 * t.scale * out);
      s.scale.set(unit * (1 - 0.6 * k));
      s.alpha = 1 - k * k;
    }
    this.ring(e.rings[0]!, x, y, 0.25 + 0.5 * out, 0.55 * (1 - k), unit);
    e.rings[1]!.visible = false;
  }

  private drawRipple(e: Effect, now: number, x: number, y: number, unit: number, motion: boolean): void {
    const duration = DURATION.ripple;
    if (!motion) {
      const k = (now - e.start) / duration;
      this.ring(e.rings[0]!, x, y, 0.6, 0.55 * (1 - k), unit);
      e.rings[1]!.visible = false;
      return;
    }
    for (let i = 0; i < RINGS; i++) {
      const k = (now - e.start - i * 160) / (duration - 160);
      const ring = e.rings[i]!;
      if (k < 0) {
        ring.visible = false;
        continue;
      }
      this.ring(ring, x, y, 0.3 + 1.0 * easeOut(k), 0.75 * (1 - k), unit);
      // Ripples on water look flatter than they are wide.
      ring.scale.y *= 0.82;
    }
  }

  private drawPulse(e: Effect, k: number, x: number, y: number, unit: number, motion: boolean): void {
    this.ring(e.rings[0]!, x, y, motion ? 0.9 + 0.8 * easeOut(k) : 1.1, 0.85 * (1 - k), unit);
    e.rings[1]!.visible = false;
  }
}
