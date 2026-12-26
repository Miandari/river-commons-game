// The characters: a round body in the player's colour, eyes that look where it is going, a letter
// under it, and for the own one a ring and the word You. One that is out fades away; one that is
// away is drawn faint; one that cannot move has a pale halo. Labels go where they cover nobody
// and stay on the ground (labels.ts). The play site's labels (`playLabels`) give the own character
// one tag, "You, A", above everything, and move a label along or out when every side is taken.
import type { Direction } from '@river/engine';
import { Container, Sprite } from 'pixi.js';
import type { DrawnPlayer } from '../frame.js';
import { RING_REACH, screenX, screenY, type Transform, type WorldRect } from '../geometry.js';
import { labelBox, ONE_TAG_SIDES, OWN_TAG_SIDES, placeLabels, TAG_SIDES, YOU_SIDES, type Bounds, type LabelBody, type LabelBox } from '../labels.js';
import type { FieldSprites } from './sprites.js';

interface PlayerView {
  seat: number;
  root: Container;
  shadow: Sprite;
  ring: Sprite;
  halo: Sprite;
  body: Sprite;
  eyes: Container;
  eyeL: Sprite;
  eyeR: Sprite;
  pupilL: Sprite;
  pupilR: Sprite;
  tag: Sprite;
  you: Sprite;
  /** Where the tag and You go, kept from frame to frame. */
  tagBox: LabelBox;
  youBox: LabelBox;
  /** Where the character was when its labels were last placed (screen pixels). */
  labelX: number;
  labelY: number;
  /** What the tag was drawn for, so it is only redrawn when that changes. */
  tagLetter: string;
  tagAway: boolean;
  tagBot: boolean;
  /** The letter in the own character's one tag ("You, A"), with playLabels. */
  youLetter: string;
  lookX: number;
  lookY: number;
  nextBlink: number;
  /** Fading: from this alpha at this time toward `fadeTo`. */
  alpha: number;
  fadeTo: number;
  stamp: number;
  shown: boolean;
}

const LOOK_MS = 90;
/** A label that would cover a character on every side is drawn this faint. */
const COVERED_ALPHA = 0.6;
/** Space between a character and its letter, world units (the own one's ring adds RING_REACH). */
const TAG_GAP = 0.12;
const FADE_OUT_MS = 800;
const FADE_IN_MS = 260;
const BLINK_MS = 130;
const AWAY_ALPHA = 0.5;

/** Standing still, a character looks a little down, toward the viewer. */
const REST = [0, 0.35] as const;
const LOOK: Readonly<Record<Direction, readonly [number, number]>> = {
  up: [0, -1],
  down: [0, 1],
  left: [-1, 0],
  right: [1, 0],
};

export class PlayerLayer {
  readonly view = new Container();
  /** Letter tags go over the characters, beside whoever is close (labels.ts). */
  readonly tags = new Container();
  /** The word You goes above everything, so the own character is always easy to find. */
  readonly top = new Container();
  private readonly bySeat = new Map<number, PlayerView>();
  private readonly list: PlayerView[] = [];
  private stamp = 0;
  private last = 0;
  // The label layout's working arrays, reused every frame.
  private readonly bodies: LabelBody[] = [];
  private readonly boxes: LabelBox[] = [];
  private readonly shown: PlayerView[] = [];
  private readonly bounds: Bounds = { xMin: 0, xMax: 0, yMin: 0, yMax: 0 };

  constructor(
    private sprites: FieldSprites,
    private readonly radius: number,
    private readonly showLabels: boolean,
    /** Labels stay on this world rectangle (the ground). */
    private readonly ground: WorldRect,
    /** The play site's labels: one tag for the own character, and labels moved along or out when every side is taken. */
    private readonly playLabels = false,
  ) {}

  retexture(sprites: FieldSprites): void {
    this.sprites = sprites;
    for (const v of this.list) {
      this.setTextures(v);
      v.tagLetter = '';
      v.youLetter = '';
    }
  }

  update(now: number, players: readonly DrawnPlayer[], count: number, you: number | null, t: Transform, motion: boolean): void {
    const stamp = ++this.stamp;
    const elapsed = this.last ? Math.min(100, now - this.last) : 0;
    this.last = now;
    const unit = t.scale / this.sprites.sizes.cssScale;
    this.shown.length = 0;
    for (let i = 0; i < count; i++) {
      const p = players[i]!;
      let v = this.bySeat.get(p.seat);
      if (!v) v = this.add(p.seat, now, p.onField);
      v.stamp = stamp;
      if (this.place(v, p, p.seat === you, now, elapsed, t, unit, motion)) this.shown.push(v);
    }
    for (const v of this.list) {
      if (v.stamp !== stamp) {
        v.root.visible = false;
        v.tag.visible = false;
        v.you.visible = false;
      }
    }
    this.placeLabels(you, t);
  }

  destroy(): void {
    this.view.destroy({ children: true });
    this.tags.destroy({ children: true });
    this.top.destroy({ children: true });
  }

  // ---------------------------------------------------------------- inside

  private add(seat: number, now: number, onField: boolean): PlayerView {
    const sprite = () => {
      const s = new Sprite();
      s.anchor.set(0.5);
      return s;
    };
    const root = new Container();
    const eyes = new Container();
    const v: PlayerView = {
      seat,
      root,
      shadow: sprite(),
      ring: sprite(),
      halo: sprite(),
      body: sprite(),
      eyes,
      eyeL: sprite(),
      eyeR: sprite(),
      pupilL: sprite(),
      pupilR: sprite(),
      tag: sprite(),
      you: sprite(),
      tagBox: labelBox(0, TAG_SIDES),
      youBox: labelBox(0, YOU_SIDES),
      labelX: 0,
      labelY: 0,
      tagLetter: '',
      tagAway: false,
      tagBot: false,
      youLetter: '',
      lookX: 0,
      lookY: 0.4,
      nextBlink: now + 1500 + ((seat * 1777) % 2500),
      alpha: onField ? 1 : 0,
      fadeTo: onField ? 1 : 0,
      stamp: 0,
      shown: onField,
    };
    eyes.addChild(v.eyeL, v.eyeR, v.pupilL, v.pupilR);
    root.addChild(v.shadow, v.halo, v.ring, v.body, eyes);
    this.setTextures(v);
    this.view.addChild(root);
    this.tags.addChild(v.tag);
    this.top.addChild(v.you);
    this.bySeat.set(seat, v);
    this.list.push(v);
    return v;
  }

  private setTextures(v: PlayerView): void {
    const s = this.sprites;
    v.shadow.texture = s.shadow.texture;
    v.ring.texture = s.ring.texture;
    v.halo.texture = s.frozen.texture;
    v.body.texture = s.body(v.seat).texture;
    v.eyeL.texture = s.eye.texture;
    v.eyeR.texture = s.eye.texture;
    v.pupilL.texture = s.pupil.texture;
    v.pupilR.texture = s.pupil.texture;
    v.you.texture = s.label('You', true).texture;
  }

  /** Draws one character; returns whether it shows (its labels are placed after all characters). */
  private place(v: PlayerView, p: DrawnPlayer, own: boolean, now: number, elapsed: number, t: Transform, unit: number, motion: boolean): boolean {
    const r = this.radius;
    // Fading in and out with presence on the field.
    const target = p.onField ? (p.away ? AWAY_ALPHA : 1) : 0;
    if (target !== v.fadeTo) v.fadeTo = target;
    const step = elapsed / (target > v.alpha ? FADE_IN_MS : FADE_OUT_MS);
    v.alpha = target > v.alpha ? Math.min(target, v.alpha + step) : Math.max(target, v.alpha - step);
    const visible = v.alpha > 0.002;
    // With the play site's labels, the own character's letter is in its one tag ("You, A").
    const oneTag = this.playLabels && own;
    v.root.visible = visible;
    v.tag.visible = visible && this.showLabels && !oneTag;
    v.you.visible = visible && own && this.showLabels;
    if (!visible) return false;

    const x = screenX(t, p.x);
    const y = screenY(t, p.y);
    v.root.position.set(x, y);
    v.root.alpha = v.alpha;
    // Going out: a little smaller as it fades (not with reduced motion).
    const shrink = !p.onField && motion ? 0.8 + 0.2 * v.alpha : 1;
    v.root.scale.set(unit * shrink);

    // Child positions are in CSS pixels at the baked scale.
    const k = this.sprites.sizes.cssScale;
    v.shadow.position.set(0.1 * k, 0.26 * k);
    v.ring.visible = own;
    v.halo.visible = p.frozen;

    // Eyes ease toward the way the character faces.
    const [lx, ly] = p.dir ? LOOK[p.dir] : REST;
    const ease = motion ? 1 - Math.exp(-elapsed / LOOK_MS) : 1;
    v.lookX += (lx - v.lookX) * ease;
    v.lookY += (ly - v.lookY) * ease;
    const ex = v.lookX * 0.18 * r * k;
    const ey = (v.lookY * 0.18 * r - 0.1 * r) * k;
    const gap = 0.32 * r * k;
    v.eyeL.position.set(ex - gap, ey);
    v.eyeR.position.set(ex + gap, ey);
    const px = v.lookX * 0.085 * k;
    const py = v.lookY * 0.09 * k;
    v.pupilL.position.set(ex - gap + px, ey + py);
    v.pupilR.position.set(ex + gap + px, ey + py);
    let blink = 1;
    if (motion) {
      if (now >= v.nextBlink + BLINK_MS) v.nextBlink = now + 2600 + ((v.seat * 7919 + Math.floor(now)) % 3400);
      if (now >= v.nextBlink) blink = 0.15;
    }
    v.eyeL.scale.set(1, blink);
    v.eyeR.scale.set(1, blink);
    v.pupilL.visible = blink === 1;
    v.pupilR.visible = blink === 1;

    if (this.showLabels && (p.letter !== v.tagLetter || p.away !== v.tagAway || p.isBot !== v.tagBot)) {
      v.tagLetter = p.letter;
      v.tagAway = p.away;
      v.tagBot = p.isBot;
      v.tag.texture = this.sprites.label(tagText(p)).texture;
    }
    const youWords = oneTag ? p.letter : '';
    if (this.showLabels && own && youWords !== v.youLetter) {
      v.youLetter = youWords;
      v.you.texture = this.sprites.label(oneTag ? `You, ${p.letter}` : 'You', true).texture;
    }
    return true;
  }

  /** Places the shown characters' labels where they cover nobody, on the ground. */
  private placeLabels(you: number | null, t: Transform): void {
    if (!this.showLabels) return;
    const { bodies, boxes, shown, bounds } = this;
    const r = this.radius * t.scale;
    const ring = RING_REACH * t.scale;
    bounds.xMin = screenX(t, this.ground.xMin);
    bounds.xMax = screenX(t, this.ground.xMax);
    bounds.yMin = screenY(t, this.ground.yMax);
    bounds.yMax = screenY(t, this.ground.yMin);
    const one = this.playLabels;
    let boxCount = 0;
    for (let i = 0; i < shown.length; i++) {
      const v = shown[i]!;
      const own = v.seat === you;
      const body = bodies[i] ?? (bodies[i] = { x: 0, y: 0, r: 0 });
      // A character that jumped (a new round, a demo starting over) starts its labels afresh.
      if (Math.abs(v.root.position.x - v.labelX) + Math.abs(v.root.position.y - v.labelY) > 4 * r) {
        v.tagBox.side = v.tagBox.sides[0]!;
        v.youBox.side = v.youBox.sides[0]!;
      }
      v.labelX = body.x = v.root.position.x;
      v.labelY = body.y = v.root.position.y;
      body.r = own ? r + ring : r;
      v.tagBox.sides = own ? OWN_TAG_SIDES : TAG_SIDES;
      v.youBox.sides = one ? ONE_TAG_SIDES : YOU_SIDES;
      sizeBox(v.tagBox, v.tag, i, own ? 0.1 * t.scale : TAG_GAP * t.scale);
      sizeBox(v.youBox, v.you, i, 0.06 * t.scale);
      // You first: it matters most. Then the letters (with one tag, the own one has none).
      if (own) boxes[boxCount++] = v.youBox;
    }
    for (const v of shown) if (!(one && v.seat === you)) boxes[boxCount++] = v.tagBox;
    placeLabels(bodies, shown.length, boxes, boxCount, bounds, one);
    for (const v of shown) {
      if (!(one && v.seat === you)) putLabel(v.tag, v.tagBox, v.root.alpha);
      if (v.seat === you) putLabel(v.you, v.youBox, v.root.alpha);
    }
  }
}

/** "B", "B (computer)", "B (away)". */
function tagText(p: DrawnPlayer): string {
  if (p.away) return `${p.letter} (away)`;
  if (p.isBot) return `${p.letter} (computer)`;
  return p.letter;
}

function sizeBox(box: LabelBox, sprite: Sprite, owner: number, gap: number): void {
  box.owner = owner;
  box.w = sprite.texture.width;
  box.h = sprite.texture.height;
  box.gap = gap;
}

/** Labels keep their CSS size and sit on whole pixels. */
function putLabel(s: Sprite, box: LabelBox, alpha: number): void {
  s.anchor.set(0.5);
  s.position.set(Math.round(box.x), Math.round(box.y));
  s.alpha = alpha * (box.covered ? COVERED_ALPHA : 1);
}
