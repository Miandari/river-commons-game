// Oranges and trash: one pooled sprite per item. Oranges grow in; trash drops onto the water and
// bobs; an item that leaves fades out quickly while its effect (pop or ripple) plays.
import type { PublicItem } from '@river/engine';
import { Container, Sprite } from 'pixi.js';
import type { FieldEffect } from '../frame.js';
import type { Transform } from '../geometry.js';
import { screenX, screenY } from '../geometry.js';
import { TRASH_KINDS, type Baked, type FieldSprites, type TrashKind } from './sprites.js';

interface ItemView {
  id: number;
  kind: PublicItem['kind'];
  trash: TrashKind;
  sprite: Sprite;
  x: number;
  y: number;
  born: number;
  /** When it left the field, or null while it is on it. */
  leaving: number | null;
  stamp: number;
  phase: number;
  /** Trash lies at its own angle (radians, from its id), so a river of it does not look stamped. */
  angle: number;
}

const GROW_MS = 480;
const FADE_IN_MS = 200;
const LEAVE_MS = 160;

export interface ItemSizes {
  /** World size of an orange and of trash as drawn (scaled from the settings' touch sizes). */
  orange: number;
  trash: number;
}

export class ItemLayer {
  readonly view = new Container();
  private readonly byId = new Map<number, ItemView>();
  private readonly list: ItemView[] = [];
  private readonly pool: Sprite[] = [];
  private stamp = 0;

  constructor(
    private sprites: FieldSprites,
    private readonly sizes: ItemSizes,
  ) {}

  retexture(sprites: FieldSprites): void {
    this.sprites = sprites;
    for (const v of this.list) v.sprite.texture = this.baked(v).texture;
  }

  /**
   * Draws the frame's items. `leftWith` is called for each item that left in this frame, with its
   * effect if the source gave one.
   */
  update(
    now: number,
    items: readonly PublicItem[],
    effects: readonly FieldEffect[],
    t: Transform,
    motion: boolean,
    leftWith: (x: number, y: number, effect: FieldEffect | null) => void,
    /** A frame drawn once and left (a still picture): new items are shown fully grown. */
    settled = false,
  ): void {
    const stamp = ++this.stamp;
    // Items already there when drawing starts (joining mid-game) do not grow in.
    const born = stamp === 1 || settled ? now - GROW_MS : now;
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      let v = this.byId.get(item.id);
      if (!v) v = this.add(item, born);
      v.stamp = stamp;
      v.x = item.x;
      v.y = item.y;
    }
    const seconds = now / 1000;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const v = this.list[i]!;
      if (v.leaving === null && v.stamp !== stamp) {
        v.leaving = now;
        this.byId.delete(v.id);
        leftWith(v.x, v.y, effectFor(effects, v.id));
      }
      if (v.leaving !== null && now - v.leaving >= LEAVE_MS) {
        this.release(i);
        continue;
      }
      this.place(v, now, seconds, t, motion);
    }
  }

  destroy(): void {
    this.view.destroy({ children: true });
    for (const s of this.pool) s.destroy();
    this.pool.length = 0;
  }

  // ---------------------------------------------------------------- inside

  private baked(v: ItemView): Baked {
    return v.kind === 'orange' ? this.sprites.orange : this.sprites.trash[v.trash];
  }

  private add(item: PublicItem, now: number): ItemView {
    const sprite = this.pool.pop() ?? new Sprite();
    sprite.anchor.set(0.5);
    sprite.visible = true;
    const v: ItemView = {
      id: item.id,
      kind: item.kind,
      trash: TRASH_KINDS[item.id % TRASH_KINDS.length]!,
      sprite,
      x: item.x,
      y: item.y,
      born: now,
      leaving: null,
      stamp: 0,
      phase: (item.id * 2.399) % (Math.PI * 2),
      angle: (((item.id * 0.618034) % 1) - 0.5) * (Math.PI / 2),
    };
    sprite.texture = this.baked(v).texture;
    this.view.addChild(sprite);
    this.byId.set(item.id, v);
    this.list.push(v);
    return v;
  }

  private release(index: number): void {
    const v = this.list[index]!;
    this.view.removeChild(v.sprite);
    v.sprite.visible = false;
    this.pool.push(v.sprite);
    this.list[index] = this.list[this.list.length - 1]!;
    this.list.pop();
  }

  private place(v: ItemView, now: number, seconds: number, t: Transform, motion: boolean): void {
    const s = v.sprite;
    const baked = this.baked(v);
    const unit = t.scale / (baked.texture.width / baked.worldWidth);
    const size = v.kind === 'orange' ? this.sizes.orange : this.sizes.trash;
    let scale = unit * size;
    let alpha = 1;
    let dy = 0;
    let rotation = 0;
    const age = now - v.born;
    if (v.kind === 'orange') {
      if (motion && age < GROW_MS) scale *= easeOutBack(age / GROW_MS);
      if (age < FADE_IN_MS) alpha = age / FADE_IN_MS;
    } else {
      rotation = v.angle;
      if (motion) {
        if (age < GROW_MS) scale *= 1 + 0.25 * (1 - easeOut(age / GROW_MS));
        dy = Math.sin(seconds * 2.4 + v.phase) * 0.04;
        // A gentle rock with the bob, and a slow turn as it drifts.
        rotation += Math.sin(seconds * 1.7 + v.phase * 1.3) * 0.07 + Math.sin(seconds * 0.23 + v.phase) * 0.25;
      }
      if (age < FADE_IN_MS * 1.5) alpha = age / (FADE_IN_MS * 1.5);
    }
    if (v.leaving !== null) {
      const k = (now - v.leaving) / LEAVE_MS;
      alpha *= 1 - k;
      if (motion) scale *= 1 - 0.35 * k;
    }
    s.position.set(screenX(t, v.x), screenY(t, v.y + dy));
    s.scale.set(scale);
    s.rotation = rotation;
    s.alpha = alpha;
  }
}

function effectFor(effects: readonly FieldEffect[], id: number): FieldEffect | null {
  for (let i = 0; i < effects.length; i++) {
    const e = effects[i]!;
    if ((e.kind === 'eat' || e.kind === 'clean') && e.item === id) return e;
  }
  return null;
}

export function easeOut(k: number): number {
  const x = Math.min(1, Math.max(0, k));
  return 1 - (1 - x) * (1 - x) * (1 - x);
}

/** Overshoots a little, then settles: for things that pop into place. */
export function easeOutBack(k: number): number {
  const x = Math.min(1, Math.max(0, k));
  const c = 1.6;
  return 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2);
}
