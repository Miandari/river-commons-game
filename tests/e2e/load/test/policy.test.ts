import { describe, expect, it } from 'vitest';
import { chooseTarget, HUNGRY_BELOW, pressFor, steer, type Seen } from '../policy.js';

const me = { seat: 1, x: 0, y: -5, dir: null, alive: true } as const;
const field = (items: Seen['items'], dir: Seen['players'][number]['dir'] = null): Seen => ({ players: [{ ...me, dir }], items });
const orange = (x: number, y: number) => ({ kind: 'orange', x, y });
const trash = (x: number, y: number) => ({ kind: 'trash', x, y });

describe('the load clients plan', () => {
  it('goes for the nearest orange when hungry, whatever the river holds', () => {
    const seen = field([orange(10, -5), orange(2, -6), trash(0, 8), trash(1, 8), trash(2, 8), trash(3, 8), trash(4, 8)]);
    expect(chooseTarget(seen, 1, HUNGRY_BELOW - 1, 'cleaner')).toEqual({ target: orange(2, -6), why: 'eat' });
  });

  it('cleans from the number of pieces its role says', () => {
    const items = (n: number) => [orange(2, -6), ...Array.from({ length: n }, (_, i) => trash(i, 8))];
    expect(chooseTarget(field(items(1)), 1, 30, 'cleaner').why).toBe('clean');
    expect(chooseTarget(field(items(2)), 1, 30, 'helper').why).toBe('eat');
    expect(chooseTarget(field(items(3)), 1, 30, 'helper').why).toBe('clean');
    expect(chooseTarget(field(items(4)), 1, 30, 'eater').why).toBe('eat');
    expect(chooseTarget(field(items(5)), 1, 30, 'eater').why).toBe('clean');
  });

  it('cleans when there is no orange, and has nothing to do on an empty field or when out', () => {
    expect(chooseTarget(field([trash(3, 8)]), 1, 30, 'eater')).toEqual({ target: trash(3, 8), why: 'clean' });
    expect(chooseTarget(field([]), 1, 30, 'eater')).toEqual({ target: null, why: 'none' });
    expect(chooseTarget({ players: [{ ...me, alive: false }], items: [orange(1, 1)] }, 1, 30, 'eater').target).toBeNull();
  });

  it('steers along the larger gap and stops when there', () => {
    expect(steer({ x: 0, y: 0 }, { x: 5, y: 2 })).toBe('right');
    expect(steer({ x: 0, y: 0 }, { x: -1, y: -4 })).toBe('down');
    expect(steer({ x: 0, y: 0 }, { x: 0.1, y: -0.2 })).toBeNull();
  });

  it('presses only when the way changes, and now and then the same key again', () => {
    const seen = field([orange(10, -5)], 'right');
    expect(pressFor(field([orange(10, -5)], null), 1, 30, 'eater', () => 0.5)).toBe('right');
    expect(pressFor(seen, 1, 30, 'eater', () => 0.5)).toBeNull();
    expect(pressFor(seen, 1, 30, 'eater', () => 0.05)).toBe('right');
  });

  it('turns sideways when blocked, toward the target if it can', () => {
    const blocked = field([orange(10, -2)], 'right');
    expect(pressFor(blocked, 1, 30, 'eater', () => 0.5, true)).toBe('up');
    const below = field([orange(10, -9)], 'right');
    expect(pressFor(below, 1, 30, 'eater', () => 0.5, true)).toBe('down');
    const ahead = field([orange(10, -5)], 'right');
    expect(pressFor(ahead, 1, 30, 'eater', () => 0.2, true)).toBe('down');
    expect(pressFor(ahead, 1, 30, 'eater', () => 0.7, true)).toBe('up');
  });
});
