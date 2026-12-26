// The quiet living picture of the field on the waiting screen: a few oranges that grow in and
// later go, and a little trash on the water that comes and goes. Not the game's rules: just a
// picture of the place. Seeded, so it looks the same each time. On the play site's first page a
// few characters stand in it too: yours (seat 1, with its ring) and computer players.
import type { Direction, MapDef, PublicItem, Rect } from '@river/engine';
import { copyPlayer, playerSlot, type FieldEffect, type FieldFrame, type FieldSource } from './frame.js';

interface Timed extends PublicItem {
  until: number;
}

/** Share of the cells that hold an item at a time. */
const ORANGE_SHARE = 0.015;
const TRASH_SHARE = 0.01;
const ORANGE_LIFE_MS: [number, number] = [9000, 20000];
const TRASH_LIFE_MS: [number, number] = [12000, 26000];

/** Where the characters stand, as shares of their region's width and height (seat order), and where they look. */
const STANDS: readonly { region: 'orchard' | 'river'; fx: number; fy: number; dir: Direction | null }[] = [
  { region: 'orchard', fx: 0.38, fy: 0.55, dir: 'right' },
  { region: 'river', fx: 0.62, fy: 0.45, dir: 'left' },
  { region: 'orchard', fx: 0.74, fy: 0.3, dir: null },
  { region: 'orchard', fx: 0.14, fy: 0.25, dir: 'up' },
];

interface Standing {
  seat: number;
  letter: string;
  x: number;
  y: number;
  dir: Direction | null;
}

export class OrchardScene implements FieldSource {
  private readonly orchardCells: [number, number][];
  private readonly riverCells: [number, number][];
  private readonly items: Timed[] = [];
  private readonly drawn: PublicItem[] = [];
  private readonly random: () => number;
  private nextId = 1;
  private start: number | null = null;
  private readonly standing: Standing[];

  private readonly counts: { oranges?: number; trash?: number };

  /**
   * `players` characters stand still in the picture: seat 1 is You, the others are computer
   * players. `counts` says how many oranges and pieces of trash it keeps (by default a share of
   * the orchard, and of the river at most 5).
   */
  constructor(map: MapDef, seed = 7, players = 0, counts: { oranges?: number; trash?: number } = {}) {
    this.random = lcg(seed);
    this.counts = counts;
    this.orchardCells = cellsOf(map, map.orchards);
    this.riverCells = cellsOf(map, map.rivers);
    this.standing = STANDS.slice(0, Math.max(0, Math.min(players, STANDS.length))).flatMap((stand, i) => {
      const regions = stand.region === 'orchard' ? map.orchards : map.rivers;
      const cells = stand.region === 'orchard' ? this.orchardCells : this.riverCells;
      const r = regions[0];
      if (!r) return [];
      const cell = nearest(cells, r.xMin + stand.fx * (r.xMax - r.xMin), r.yMin + stand.fy * (r.yMax - r.yMin));
      return cell ? [{ seat: i + 1, letter: String.fromCharCode(65 + i), x: cell[0], y: cell[1], dir: stand.dir }] : [];
    });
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
    this.standing.forEach((p, i) => copyPlayer(playerSlot(frame, i), { ...p, alive: true, onField: true, away: false, isBot: p.seat !== 1, frozen: false }));
    frame.playerCount = this.standing.length;
    frame.you = this.standing.length ? 1 : null;
  }

  takeEffects(_out: FieldEffect[]): void {}

  /** Tops the field up to its share of items; at the start some are already grown (staggered ends). */
  private populate(now: number, first: boolean): void {
    const want = (cells: number, share: number) => Math.max(cells > 0 ? 1 : 0, Math.round(cells * share));
    const oranges = this.counts.oranges ?? want(this.orchardCells.length, ORANGE_SHARE);
    const trash = this.counts.trash ?? Math.min(5, want(this.riverCells.length, TRASH_SHARE));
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
      // Nothing grows under a character or its label.
      if (this.standing.some((p) => Math.abs(p.x - x) < 3 && Math.abs(p.y - y) < 4)) continue;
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

function nearest(cells: readonly [number, number][], x: number, y: number): [number, number] | null {
  let best: [number, number] | null = null;
  let distance = Infinity;
  for (const cell of cells) {
    const d = (cell[0] - x) ** 2 + (cell[1] - y) ** 2;
    if (d < distance) {
      distance = d;
      best = cell;
    }
  }
  return best;
}

function lcg(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
