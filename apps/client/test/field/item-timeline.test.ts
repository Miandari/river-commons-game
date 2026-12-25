import type { PublicItem } from '@river/engine';
import { describe, expect, it } from 'vitest';
import type { FieldEffect } from '../../src/field/frame.js';
import { ItemTimeline } from '../../src/game/item-timeline.js';

const orange = (id: number, x = id, y = -5): PublicItem => ({ id, kind: 'orange', x, y });

describe('ItemTimeline', () => {
  it('shows items as soon as a snapshot has them', () => {
    const t = new ItemTimeline();
    t.onSnapshot([orange(1), orange(2)], 1, 1000);
    expect(t.itemsAt(800, []).map((i) => i.id)).toEqual([1, 2]);
  });

  it("keeps another player's eaten orange until the drawing time reaches its snapshot, then pops it", () => {
    const t = new ItemTimeline();
    t.onSnapshot([orange(1)], 1, 1000);
    t.onSnapshot([], 1, 1033);
    t.onTaken(1, 'eat', false);
    const effects: FieldEffect[] = [];
    expect(t.itemsAt(950, effects).map((i) => i.id)).toEqual([1]);
    expect(effects).toEqual([]);
    expect(t.itemsAt(1040, effects)).toEqual([]);
    expect(effects).toEqual([{ kind: 'eat', item: 1, x: 1, y: -5 }]);
  });

  it('takes away what the own player took at once', () => {
    const t = new ItemTimeline();
    t.onSnapshot([orange(1)], 1, 1000);
    t.onSnapshot([], 1, 1033);
    t.onTaken(1, 'clean', true);
    const effects: FieldEffect[] = [];
    expect(t.itemsAt(900, effects)).toEqual([]);
    expect(effects[0]).toMatchObject({ kind: 'clean', item: 1 });
  });

  it('clears the field without effects when a new round starts', () => {
    const t = new ItemTimeline();
    t.onSnapshot([orange(1)], 1, 1000);
    t.onSnapshot([orange(7)], 2, 1100);
    const effects: FieldEffect[] = [];
    expect(t.itemsAt(0, effects).map((i) => i.id)).toEqual([7]);
    expect(effects).toEqual([]);
  });
});
