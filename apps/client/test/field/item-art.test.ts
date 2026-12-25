// The items are drawn at least as large as what can be touched, and the own player's ring keeps a
// band of ground between itself and the body.
import { describe, expect, it } from 'vitest';
import { RING_GAP, RING_REACH, ringMetrics } from '../../src/field/geometry.js';
import { DEFAULT_ORANGE, DEFAULT_TRASH, drawnBox, drawScale, MAX_TRASH_TURN, TRASH_ART, TRASH_KINDS, TRASH_TEXTURE } from '../../src/field/item-art.js';

describe('trash as drawn', () => {
  it('covers at least the touch size, as wide or as tall, at every angle it can lie at', () => {
    for (const kind of TRASH_KINDS) {
      for (let i = 0; i <= 100; i++) {
        const angle = (i / 100) * MAX_TRASH_TURN;
        const box = drawnBox(kind, angle);
        expect(Math.max(box.width, box.height), `${kind} at ${angle.toFixed(2)} rad`).toBeGreaterThanOrEqual(DEFAULT_TRASH);
      }
    }
  });

  it('is never a thin speck: its short side is at least 40% of the touch size', () => {
    for (const kind of TRASH_KINDS) expect(TRASH_ART[kind].short, kind).toBeGreaterThanOrEqual(0.4 * DEFAULT_TRASH);
  });

  it('fits its texture with room for the wet ring', () => {
    for (const kind of TRASH_KINDS) expect(TRASH_ART[kind].long, kind).toBeLessThanOrEqual(TRASH_TEXTURE - 0.4);
  });

  it('grows with the touch size, by its larger side', () => {
    expect(drawScale([1, 1], DEFAULT_TRASH)).toBe(1);
    expect(drawScale([2, 1], DEFAULT_TRASH)).toBe(2);
    expect(drawScale([0.5, 1.5], DEFAULT_TRASH)).toBe(1.5);
    expect(drawScale([1.5, 1.5], DEFAULT_ORANGE)).toBe(1);
  });
});

describe('the own player’s ring', () => {
  const radius = 0.7;
  // A laptop-sized field (about 21 CSS pixels per unit) and a small one (14), at density 1 and 2.
  for (const [cssPerUnit, density] of [[21, 1], [21, 2], [14, 1], [14, 2]] as const) {
    it(`keeps a band of ground from the body and stays within its reach at ${cssPerUnit} px a unit, density ${density}`, () => {
      const px = cssPerUnit * density;
      const ring = ringMetrics(radius, px, density);
      expect(ring.inner - radius * px).toBeCloseTo(RING_GAP * px, 6);
      // At least 2.5 CSS pixels of ground between the body's outline and the ring's dark edge.
      expect((ring.inner - radius * px) / density).toBeGreaterThanOrEqual(2.5);
      expect(ring.line / density).toBeGreaterThanOrEqual(2);
      expect(ring.edge / density).toBeGreaterThanOrEqual(1);
      // Within the room the ground keeps at the field's edge, give or take a CSS pixel on a small field.
      expect(ring.outer - density).toBeLessThanOrEqual((radius + RING_REACH) * px);
    });
  }
});
