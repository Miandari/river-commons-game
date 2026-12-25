// Which items to draw when others are drawn in the past. An item appears as soon as a snapshot has
// it. An item the server removed stays until the drawing time reaches that snapshot, so another
// player is seen to reach an orange before it goes; one the own player took goes at once.
import type { PublicItem } from '@river/engine';
import type { FieldEffect } from '../field/frame.js';

interface Gone {
  item: PublicItem;
  /** Server time of the first snapshot without it. */
  at: number;
}

export class ItemTimeline {
  private readonly current = new Map<number, PublicItem>();
  private readonly gone: Gone[] = [];
  /** Items the fx messages said were eaten or cleaned, by id. */
  private readonly taken = new Map<number, { kind: 'eat' | 'clean'; mine: boolean }>();
  private readonly drawn: PublicItem[] = [];
  private round = 0;

  /** A new snapshot's items. */
  onSnapshot(items: readonly PublicItem[], round: number, serverTime: number): void {
    if (round !== this.round) {
      // A new round clears the field: nothing lingers and nothing pops.
      this.round = round;
      this.current.clear();
      this.gone.length = 0;
      this.taken.clear();
    }
    const seen = new Set<number>();
    for (const item of items) {
      seen.add(item.id);
      if (!this.current.has(item.id)) this.current.set(item.id, item);
    }
    for (const [id, item] of this.current) {
      if (seen.has(id)) continue;
      this.current.delete(id);
      this.gone.push({ item, at: serverTime });
    }
  }

  /** An eat or clean this browser was told about; `mine` when the own player did it. */
  onTaken(id: number, kind: 'eat' | 'clean', mine: boolean): void {
    this.taken.set(id, { kind, mine });
  }

  /**
   * The items to draw at server time `renderTime`. Effects for items that leave now go to
   * `effects`. The returned array is reused by the next call.
   */
  itemsAt(renderTime: number, effects: FieldEffect[]): readonly PublicItem[] {
    let kept = 0;
    for (const g of this.gone) {
      const taken = this.taken.get(g.item.id);
      if (g.at > renderTime && !taken?.mine) {
        this.gone[kept++] = g;
        continue;
      }
      if (taken) {
        effects.push({ kind: taken.kind, item: g.item.id, x: g.item.x, y: g.item.y });
        this.taken.delete(g.item.id);
      }
    }
    this.gone.length = kept;
    const out = this.drawn;
    out.length = 0;
    for (const item of this.current.values()) out.push(item);
    for (const g of this.gone) out.push(g.item);
    // Ids taken that no snapshot ever showed (or long gone) need not be kept.
    if (this.taken.size > 64) this.taken.clear();
    return out;
  }
}
