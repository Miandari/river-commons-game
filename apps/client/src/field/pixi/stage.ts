// The Pixi application that draws a field: made for a host element, fed by a FieldSource once per
// display frame, resized to fit, and destroyed with everything it made.
import type { MapDef } from '@river/engine';
import { AccessibilitySystem, Application, CanvasRenderer, Container, extensions, Graphics, isMobile, Sprite, Texture, WebGLRenderer } from 'pixi.js';
// The server's Content-Security-Policy forbids eval; this makes Pixi build its shader code without it.
import 'pixi.js/unsafe-eval';
// Pixi's browser extensions, here so they come with the field's chunk (the stage tells Pixi not to
// import them again at init). The renderers are named here too (through stats()), so their code is
// in the chunk as well; but Pixi still asks for the one it picks with import() at the first init,
// and the bundle answers that with a re-export stub of about 50 bytes, fetched then. That fetch can
// fail when the network is away for a moment, so FieldCanvas tries again (docs/FIELD.md, Loading).
import 'pixi.js/browser';
import { drawingDensity, drawnBySoftware, glRendererName, MAX_DENSITY, type RendererInfo } from '../density.js';
import { emptyFrame, type FieldEffect, type FieldFrame, type FieldSource } from '../frame.js';
import { fitTransform, grow, layoutMap, screenX, screenY, width as rectWidth, type MapLayout, type Transform, type ViewMargins, type WorldRect } from '../geometry.js';
import { EffectLayer } from './effects.js';
import { bakeGround } from './ground.js';
import { ItemLayer, type ItemSizes } from './items.js';
import { PlayerLayer } from './players.js';
import { FieldSprites } from './sprites.js';
import { Water } from './water.js';

// On a phone or tablet (the play site's keyboard page shows the orchard picture), Pixi's
// accessibility system puts an empty off-screen button into the page ("select to enable
// accessibility for this content"). Nothing on the field is made accessible through it: each
// screen says what it shows in words. Studies never draw a field on these devices.
if (isMobile.phone || isMobile.tablet) extensions.remove(AccessibilitySystem);

export interface StageOptions {
  map: MapDef;
  playerRadius: number;
  /** Items as drawn, relative to the default sizes (orange 1.5, trash 1). */
  itemSizes: ItemSizes;
  margins: ViewMargins;
  reducedMotion: boolean;
  /** Draw the letter tags (false for the waiting-screen picture). */
  labels: boolean;
  /** The play site's labels: the own character's one tag ("You, A"), and labels moved along or out when every side is taken (players.ts). */
  playLabels?: boolean;
  /** Frames per second at most; leave out for the display's rate. */
  maxFps?: number;
}

/** What kind of renderer Pixi chose, and its name for WebGL. */
export function rendererInfo(renderer: unknown): RendererInfo {
  if (renderer instanceof CanvasRenderer) return { kind: 'canvas', name: null };
  if (!(renderer instanceof WebGLRenderer)) return { kind: 'other', name: null };
  return { kind: 'webgl', name: glRendererName(renderer.gl) };
}

/** The ground texture is kept within this many device pixels across. */
const MAX_TEXTURE = 4096;
/** Re-drawing the textures waits until resizing has paused this long. */
const REBAKE_MS = 160;

export interface FrameStats {
  /** Mean time spent preparing a frame (source and scene updates), ms, over the last second. */
  updateMs: number;
  /** The slowest frame preparation in the last second, ms. */
  worstMs: number;
  fps: number;
  /** Which of the renderers it asked for Pixi chose. */
  renderer: 'webgl' | 'canvas' | 'other';
  /** The WebGL renderer's name, if known. */
  rendererName: string | null;
  /** Drawn without a GPU (the canvas renderer, or WebGL in software): then at density 1. */
  software: boolean;
  /** Device pixels per CSS pixel the field is drawn at. */
  density: number;
}

export class FieldStage {
  private readonly app = new Application();
  private readonly layout: MapLayout;
  private readonly viewRect: WorldRect;
  private readonly frame: FieldFrame = emptyFrame();
  private readonly fx: FieldEffect[] = [];
  private readonly root = new Container();
  /** How far the punish key reaches, around one character (frame.reach), kept on the ground. */
  private readonly reach = new Sprite();
  private readonly reachClip = new Graphics();
  private readonly groundSprite = new Sprite();
  private groundTexture: Texture | null = null;
  private groundScale = 1;
  private water: Water | null = null;
  private sprites: FieldSprites | null = null;
  private items: ItemLayer | null = null;
  private players: PlayerLayer | null = null;
  private effects: EffectLayer | null = null;
  private transform: Transform;
  private density = 1;
  private renderer: RendererInfo = { kind: 'other', name: null };
  private rebakeTimer: ReturnType<typeof setTimeout> | null = null;
  private source: FieldSource | null = null;
  private motion: boolean;
  private destroyed = false;
  private started = false;
  private readonly timings: number[] = [];
  private readonly onTick = () => this.tick();

  private constructor(private readonly options: StageOptions) {
    this.layout = layoutMap(options.map, options.playerRadius);
    this.viewRect = grow(this.layout.ground, options.margins);
    this.transform = fitTransform(this.viewRect, 1, 1);
    this.motion = !options.reducedMotion;
  }

  /** The world rectangle this stage shows (for sizing its box). */
  static viewOf(map: MapDef, playerRadius: number, margins: ViewMargins): WorldRect {
    return grow(layoutMap(map, playerRadius).ground, margins);
  }

  /** Makes the stage in `host`, at this CSS size. Resolves to null if `cancelled()` became true meanwhile. */
  static async create(host: HTMLElement, options: StageOptions, size: { width: number; height: number }, cancelled: () => boolean): Promise<FieldStage | null> {
    const stage = new FieldStage(options);
    stage.density = Math.min(MAX_DENSITY, Math.max(1, window.devicePixelRatio || 1));
    // If this throws (the renderer's module could not be fetched), nothing was made: the caller may
    // try again with a new stage.
    await stage.app.init({
      width: Math.max(1, size.width),
      height: Math.max(1, size.height),
      backgroundAlpha: 0,
      antialias: true,
      resolution: stage.density,
      autoDensity: true,
      // WebGL where the GPU draws it; where the browser would only emulate it in software, Pixi's
      // canvas renderer is smoother.
      preference: ['webgl', 'canvas'],
      failIfMajorPerformanceCaveat: true,
      autoStart: false,
      // Imported above with the chunk: no fetch for them at init.
      skipExtensionImports: true,
    });
    if (cancelled()) {
      stage.app.destroy(true, { children: true, texture: true, textureSource: true });
      return null;
    }
    try {
      // Drawn without a GPU, density 1: the layout below resizes the renderer to it.
      stage.renderer = rendererInfo(stage.app.renderer);
      stage.density = drawingDensity(stage.renderer, window.devicePixelRatio || 1);
      const canvas = stage.app.canvas;
      canvas.style.display = 'block';
      canvas.setAttribute('aria-hidden', 'true');
      host.appendChild(canvas);
      if (options.maxFps) stage.app.ticker.maxFPS = options.maxFps;
      stage.app.stage.addChild(stage.root);
      stage.root.addChild(stage.groundSprite);
      stage.relayout(size.width, size.height);
      stage.bakeAll();
      stage.app.ticker.add(stage.onTick);
    } catch (error) {
      stage.destroy();
      throw error;
    }
    return stage;
  }

  get canvas(): HTMLCanvasElement {
    return this.app.canvas;
  }

  setSource(source: FieldSource | null): void {
    this.source = source;
  }

  start(): void {
    if (this.destroyed || this.started) return;
    this.started = true;
    this.app.ticker.start();
  }

  stop(): void {
    if (this.destroyed || !this.started) return;
    this.started = false;
    this.app.ticker.stop();
  }

  setReducedMotion(reduced: boolean): void {
    this.motion = !reduced;
  }

  /** Draws one frame now (for a still picture). */
  renderOnce(): void {
    if (!this.destroyed) this.tick(true);
  }

  resize(cssWidth: number, cssHeight: number): void {
    if (this.destroyed || cssWidth < 1 || cssHeight < 1) return;
    this.relayout(cssWidth, cssHeight);
    if (this.rebakeTimer) clearTimeout(this.rebakeTimer);
    this.rebakeTimer = setTimeout(() => {
      this.rebakeTimer = null;
      if (!this.destroyed) this.bakeAll();
    }, REBAKE_MS);
    if (!this.started) this.tick(true);
  }

  /** Re-draws the labels once the fonts have loaded (labels drawn before that use a fallback font). */
  refreshLabels(): void {
    if (!this.destroyed) this.bakeAll();
  }

  /** The frame drawn last (read only), for the dev harness's motion checks. */
  get lastFrame(): Readonly<FieldFrame> {
    return this.frame;
  }

  /** How long preparing frames takes, from the last second of frames. Zeros once destroyed. */
  stats(): FrameStats {
    if (this.destroyed) return { updateMs: 0, worstMs: 0, fps: 0, renderer: 'other', rendererName: null, software: false, density: 0 };
    const n = this.timings.length;
    let sum = 0;
    let worst = 0;
    for (const ms of this.timings) {
      sum += ms;
      if (ms > worst) worst = ms;
    }
    const { kind, name } = this.renderer;
    return { updateMs: n ? sum / n : 0, worstMs: worst, fps: this.app.ticker.FPS, renderer: kind, rendererName: name, software: drawnBySoftware(this.renderer), density: this.density };
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.rebakeTimer) clearTimeout(this.rebakeTimer);
    this.app.ticker.remove(this.onTick);
    this.items?.destroy();
    this.players?.destroy();
    this.effects?.destroy();
    this.water?.destroy();
    this.sprites?.destroy();
    this.groundTexture?.destroy(true);
    this.app.destroy(true, { children: true });
  }

  // ---------------------------------------------------------------- inside

  private relayout(cssWidth: number, cssHeight: number): void {
    this.app.renderer.resize(cssWidth, cssHeight, this.density);
    this.transform = fitTransform(this.viewRect, cssWidth, cssHeight);
    // Water textures are small: re-made at once so the river never shows stretched streaks.
    this.water?.destroy();
    this.water = new Water(this.layout.rivers, this.transform, this.density);
    this.root.addChildAt(this.water.view, 1);
    this.placeGround();
    this.clipReach();
  }

  /** The reach circle is drawn on the ground only, never over the margin around it. */
  private clipReach(): void {
    const t = this.transform;
    const g = this.layout.ground;
    const x = screenX(t, g.xMin);
    const y = screenY(t, g.yMax);
    this.reachClip.clear().rect(x, y, screenX(t, g.xMax) - x, screenY(t, g.yMin) - y).fill(0xffffff);
  }

  private bakeAll(): void {
    const t = this.transform;
    const groundDensity = Math.min(this.density, MAX_TEXTURE / Math.max(1, rectWidth(this.viewRect) * t.scale));
    const ground = bakeGround(this.layout, this.options.map.id, { view: this.viewRect, cssScale: t.scale, density: groundDensity });
    this.groundTexture?.destroy(true);
    this.groundTexture = ground;
    this.groundScale = t.scale;
    this.groundSprite.texture = ground;
    this.placeGround();

    const sprites = new FieldSprites({ px: t.scale * this.density, cssScale: t.scale, density: this.density, playerRadius: this.options.playerRadius });
    const old = this.sprites;
    this.sprites = sprites;
    if (!this.items || !this.players || !this.effects) {
      this.items = new ItemLayer(sprites, this.options.itemSizes);
      this.effects = new EffectLayer(sprites);
      this.players = new PlayerLayer(sprites, this.options.playerRadius, this.options.labels, this.layout.ground, this.options.playLabels ?? false);
      this.reach.anchor.set(0.5);
      this.reach.visible = false;
      this.reach.mask = this.reachClip;
      this.root.addChild(this.items.view, this.reachClip, this.reach, this.effects.below, this.players.view, this.players.tags, this.effects.above, this.players.top);
      this.clipReach();
    } else {
      this.items.retexture(sprites);
      this.effects.retexture(sprites);
      this.players.retexture(sprites);
      // Its texture goes with the old sprites; the next frame gives it the new one.
      this.reach.texture = Texture.EMPTY;
      this.reach.visible = false;
    }
    old?.destroy();
  }

  private placeGround(): void {
    const t = this.transform;
    this.groundSprite.position.set(t.offsetX, t.offsetY);
    this.groundSprite.scale.set(t.scale / this.groundScale);
  }

  /** One frame; `settled` for a frame that stays on screen as it is (nothing fades or grows in). */
  private tick(settled = false): void {
    const items = this.items;
    const players = this.players;
    const effects = this.effects;
    if (!items || !players || !effects) return;
    const begin = performance.now();
    const now = begin;
    const t = this.transform;
    const frame = this.frame;
    const fx = this.fx;
    fx.length = 0;
    if (this.source) {
      this.source.fill(now, frame);
      this.source.takeEffects(fx);
    }
    items.update(now, frame.items, fx, t, this.motion, this.onItemLeft, settled);
    for (const e of fx) {
      if (e.kind !== 'punish') continue;
      for (let i = 0; i < frame.playerCount; i++) {
        const p = frame.players[i]!;
        if (p.seat === e.target || p.seat === e.by) effects.pulse(now, p.x, p.y);
      }
    }
    players.update(now, frame.players, frame.playerCount, frame.you, t, this.motion);
    this.drawReach(frame, t);
    effects.update(now, t, this.motion);
    if (this.motion) this.water?.update(now / 1000, t.scale);
    this.record(performance.now() - begin);
    if (!this.started) this.app.render();
  }

  /** The faint circle of the punish key's reach, around its character while it is on the field. */
  private drawReach(frame: FieldFrame, t: Transform): void {
    const sprite = this.reach;
    const reach = frame.reach;
    const sprites = this.sprites;
    let player = null;
    if (reach && sprites) {
      for (let i = 0; i < frame.playerCount; i++) {
        const p = frame.players[i]!;
        if (p.seat === reach.seat && p.onField) player = p;
      }
    }
    if (!reach || !sprites || !player) {
      sprite.visible = false;
      return;
    }
    const baked = sprites.reach(reach.radius);
    if (sprite.texture !== baked.texture) sprite.texture = baked.texture;
    sprite.position.set(screenX(t, player.x), screenY(t, player.y));
    sprite.scale.set(t.scale / sprites.sizes.cssScale);
    sprite.visible = true;
  }

  private readonly onItemLeft = (x: number, y: number, effect: FieldEffect | null) => {
    const now = performance.now();
    if (!effect || !this.effects) return;
    if (effect.kind === 'eat') this.effects.pop(now, x, y, this.awayFromNearest(x, y));
    else if (effect.kind === 'clean') this.effects.ripple(now, x, y);
  };

  /** The screen direction from the character nearest (x, y) to that point, or null if none is near. */
  private awayFromNearest(x: number, y: number): number | null {
    const frame = this.frame;
    let best = 4;
    let angle: number | null = null;
    for (let i = 0; i < frame.playerCount; i++) {
      const p = frame.players[i]!;
      const d = Math.hypot(p.x - x, p.y - y);
      if (p.onField && d < best && d > 1e-6) {
        best = d;
        // Screen y points down, so the world's dy changes sign.
        angle = Math.atan2(-(y - p.y), x - p.x);
      }
    }
    return angle;
  }

  private record(ms: number): void {
    this.timings.push(ms);
    const keep = Math.max(30, Math.round(this.app.ticker.FPS || 60));
    while (this.timings.length > keep) this.timings.shift();
  }
}
