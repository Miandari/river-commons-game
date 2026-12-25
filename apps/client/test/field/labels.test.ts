import { describe, expect, it } from 'vitest';
import { labelBox, OWN_TAG_SIDES, placeLabels, TAG_SIDES, YOU_SIDES, type LabelBody, type LabelBox } from '../../src/field/labels.js';

const bounds = { xMin: 0, xMax: 1000, yMin: 0, yMax: 600 };

function tag(owner: number, sides = TAG_SIDES): LabelBox {
  const box = labelBox(owner, sides);
  box.w = 40;
  box.h = 20;
  box.gap = 4;
  return box;
}

describe('label placement', () => {
  it('puts a letter under its character when nothing is in the way', () => {
    const bodies: LabelBody[] = [{ x: 500, y: 300, r: 17 }];
    const labels = [tag(0)];
    placeLabels(bodies, 1, labels, 1, bounds);
    expect(labels[0]).toMatchObject({ side: 'below', x: 500, y: 300 + 17 + 4 + 10, covered: false });
  });

  it('moves a letter that would hide under the character below to another side', () => {
    // B stands right under A, as when two players meet: A's letter goes above A.
    const bodies: LabelBody[] = [
      { x: 500, y: 300, r: 17 },
      { x: 500, y: 336, r: 17 },
    ];
    const labels = [tag(0), tag(1)];
    placeLabels(bodies, 2, labels, 2, bounds);
    expect(labels[0]!.side).toBe('above');
    expect(labels[1]!.side).toBe('below');
    expect(labels.every((l) => !l.covered)).toBe(true);
  });

  it('keeps labels on the ground at its edges', () => {
    // At the bottom edge the letter goes above; at the top edge You goes below.
    const bodies: LabelBody[] = [
      { x: 300, y: 588, r: 17 },
      { x: 700, y: 12, r: 25 },
    ];
    const bottom = tag(0);
    const you = tag(1, YOU_SIDES);
    const own = tag(1, OWN_TAG_SIDES);
    placeLabels(bodies, 2, [bottom, you, own], 3, bounds);
    expect(bottom.side).toBe('above');
    expect(you.side).toBe('below');
    expect(own.side === 'right' || own.side === 'left').toBe(true);
    for (const l of [bottom, you, own]) {
      expect(l.y - l.h / 2).toBeGreaterThanOrEqual(0);
      expect(l.y + l.h / 2).toBeLessThanOrEqual(600);
    }
  });

  it('does not flicker back the moment its first side is free again', () => {
    const bodies: LabelBody[] = [
      { x: 500, y: 300, r: 17 },
      { x: 500, y: 336, r: 17 },
    ];
    const labels = [tag(0), tag(1)];
    placeLabels(bodies, 2, labels, 2, bounds);
    expect(labels[0]!.side).toBe('above');
    bodies[1]!.x = 800;
    placeLabels(bodies, 2, labels, 2, bounds);
    expect(labels[0]!.side).toBe('above');
    for (let i = 0; i < 25; i++) placeLabels(bodies, 2, labels, 2, bounds);
    expect(labels[0]!.side).toBe('below');
  });

  it('draws a label fainter only when every side covers a character', () => {
    const bodies: LabelBody[] = [
      { x: 500, y: 300, r: 17 },
      { x: 500, y: 336, r: 17 },
      { x: 500, y: 264, r: 17 },
      { x: 464, y: 300, r: 17 },
      { x: 536, y: 300, r: 17 },
    ];
    const labels = [tag(0)];
    placeLabels(bodies, 5, labels, 1, bounds);
    expect(labels[0]!.covered).toBe(true);
  });
});
