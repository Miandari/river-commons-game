// The quiet living picture of the field on the waiting screen: no players, a few oranges that grow
// in and later go, and a little trash on the water that comes and goes. Not the game's rules: just
// a picture of the place. Seeded, so it looks the same each time.
import type { MapDef, PublicItem, Rect } from '@river/engine';
import type { FieldEffect, FieldFrame, FieldSource } from './frame.js';

interface Timed extends PublicItem {
  until: number;
}

/** Share of the cells that hold an item at a time. */
const ORANGE_SHARE = 0.015;
const TRASH_SHARE = 0.01;
const ORANGE_LIFE_MS: [number, number] = [9000, 20000];
const TRASH_LIFE_MS: [number, number] = [12000, 26000];

export class OrchardScene implements FieldSource {
  private readonly orchardCells: [number, number][];
  private readonly riverCells: [number, number][];
  private readonly items: Timed[] = [];
  private readonly drawn: PublicItem[] = [];
  private readonly random: () => number;
  private nextId = 1;
  private start: number | null = null;

  constructor(map: MapDef, seed = 7) {
    this.random = lcg(seed);
    this.orchardCells = cellsOf(map, map.orchards);
    this.riverCells = cellsOf(map, map.rivers);
  }

  fill(now: number, frame: FieldFrame): void {
    if (this.start === null) {
      this.start = now;
      this.populate(now, true);
    }
    let kept = 0;
    for (const item of this.items) if (item.until > now) this.items[kept++] = item;
    this.items.length = kept;
    this.populate(now, false);
    this.drawn.length = 0;
    for (const item of this.items) this.drawn.push(item);
    frame.items = this.drawn;
    frame.playerCount = 0;
    frame.you = null;
  }

  takeEffects(_out: FieldEffect[]): void {}

  /** Tops the field up to its share of items; at the start some are already grown (staggered ends). */
  private populate(now: number, first: boolean): void {
    const want = (cells: number, share: number) => Math.max(cells > 0 ? 1 : 0, Math.round(cells * share));
    const oranges = want(this.orchardCells.length, ORANGE_SHARE);
    const trash = Math.min(5, want(this.riverCells.length, TRASH_SHARE));
    let haveOranges = 0;
    let haveTrash = 0;
    for (const item of this.items) item.kind === 'orange' ? haveOranges++ : haveTrash++;
    // New items arrive one at a time, now and then, so the picture changes slowly.
    const limit = first ? Infinity : this.random() < 0.02 ? 1 : 0;
    let added = 0;
    while (haveOranges < oranges && added < limit) {
      if (!this.add('orange', this.orchardCells, now, ORANGE_LIFE_MS, first)) break;
      haveOranges++;
      added++;
    }
    while (haveTrash < trash && added < limit) {
      if (!this.add('trash', this.riverCells, now, TRASH_LIFE_MS, first)) break;
      haveTrash++;
      added++;
    }
  }

  private add(kind: PublicItem['kind'], cells: [number, number][], now: number, life: [number, number], first: boolean): boolean {
    for (let attempt = 0; attempt < 20; attempt++) {
      const cell = cells[Math.floor(this.random() * cells.length)];
      if (!cell) return false;
      const [x, y] = cell;
      if (this.items.some((i) => Math.abs(i.x - x) < 2 && Math.abs(i.y - y) < 2)) continue;
      const span = life[0] + this.random() * (life[1] - life[0]);
      this.items.push({ id: this.nextId++, kind, x, y, until: now + (first ? span * this.random() + 2000 : span) });
      return true;
    }
    return false;
  }
}

function cellsOf(map: MapDef, regions: readonly Rect[]): [number, number][] {
  const out: [number, number][] = [];
  const inWall = (x: number, y: number) => map.walls.some((w) => x + 0.75 > w.xMin && x - 0.75 < w.xMax && y + 0.75 > w.yMin && y - 0.75 < w.yMax);
  for (const r of regions) {
    for (let y = r.yMin; y <= r.yMax; y++) for (let x = r.xMin; x <= r.xMax; x++) if (!inWall(x, y)) out.push([x, y]);
  }
  return out;
}

function lcg(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
