import { describe, expect, it } from 'vitest';
import { labelBox, ONE_TAG_SIDES, OWN_TAG_SIDES, placeLabels, TAG_SIDES, YOU_SIDES, type LabelBody, type LabelBox } from '../../src/field/labels.js';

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

  describe('on the play site (further)', () => {
    /** Two boxes of [x, y, w, h] by centre overlap. */
    const overlaps = (a: LabelBox, b: LabelBox) => Math.abs(a.x - b.x) < (a.w + b.w) / 2 && Math.abs(a.y - b.y) < (a.h + b.h) / 2;
    const coversBody = (l: LabelBox, b: LabelBody) => Math.abs(l.x - b.x) < (l.w + b.r * 1.7) / 2 && Math.abs(l.y - b.y) < (l.h + b.r * 1.7) / 2;

    it('places labels exactly as the studies do while a side is free', () => {
      const bodies: LabelBody[] = [
        { x: 500, y: 300, r: 17 },
        { x: 500, y: 336, r: 17 },
      ];
      const studies = [tag(0), tag(1)];
      const play = [tag(0), tag(1)];
      placeLabels(bodies, 2, studies, 2, bounds);
      placeLabels(bodies, 2, play, 2, bounds, true);
      expect(play.map((l) => [l.side, l.x, l.y, l.nudge])).toEqual(studies.map((l) => [l.side, l.x, l.y, 0]));
    });

    it('moves a label that covers something on every side along it, or out, until it is free', () => {
      // The crowd that leaves the studies' label faint: one character on each side of it.
      const bodies: LabelBody[] = [
        { x: 500, y: 300, r: 17 },
        { x: 500, y: 336, r: 17 },
        { x: 500, y: 264, r: 17 },
        { x: 464, y: 300, r: 17 },
        { x: 536, y: 300, r: 17 },
      ];
      const labels = [tag(0)];
      placeLabels(bodies, 5, labels, 1, bounds, true);
      const label = labels[0]!;
      expect(label.covered).toBe(false);
      expect(label.nudge).toBeGreaterThan(0);
      for (const body of bodies) expect(coversBody(label, body)).toBe(false);
      // Still near its own character.
      expect(Math.hypot(label.x - 500, label.y - 300)).toBeLessThan(80);
    });

    it('gives the own character one tag above it, and keeps the others\' labels off it, at the bottom edge too', () => {
      // A and C side by side in the bottom corner, as when a game starts: "You, A" goes above A,
      // and C's letter finds a place that covers neither A, C nor "You, A".
      const bodies: LabelBody[] = [
        { x: 30, y: 585, r: 25 },
        { x: 70, y: 585, r: 17 },
        { x: 400, y: 585, r: 17 },
      ];
      const you = tag(0, ONE_TAG_SIDES);
      you.w = 56;
      const c = tag(1);
      c.w = 90;
      const b = tag(2);
      b.w = 90;
      placeLabels(bodies, 3, [you, c, b], 3, bounds, true);
      expect(you.side).toBe('above');
      expect(overlaps(you, c)).toBe(false);
      for (const label of [you, c, b]) {
        expect(label.covered).toBe(false);
        for (const body of bodies) expect(coversBody(label, body)).toBe(false);
        expect(label.y + label.h / 2).toBeLessThanOrEqual(600);
        expect(label.x - label.w / 2).toBeGreaterThanOrEqual(0);
      }
    });

    it('keeps a label where it was moved while that place is free, then goes back to its side', () => {
      const bodies: LabelBody[] = [
        { x: 500, y: 300, r: 17 },
        { x: 500, y: 336, r: 17 },
        { x: 500, y: 264, r: 17 },
        { x: 464, y: 300, r: 17 },
        { x: 536, y: 300, r: 17 },
      ];
      const labels = [tag(0)];
      placeLabels(bodies, 5, labels, 1, bounds, true);
      const moved = { side: labels[0]!.side, nudge: labels[0]!.nudge };
      // The one below walks away: its side is free again, but the label waits a moment before going back.
      bodies[1]!.x = 900;
      placeLabels(bodies, 5, labels, 1, bounds, true);
      expect({ side: labels[0]!.side, nudge: labels[0]!.nudge }).toEqual(moved);
      for (let i = 0; i < 25; i++) placeLabels(bodies, 5, labels, 1, bounds, true);
      expect({ side: labels[0]!.side, nudge: labels[0]!.nudge }).toEqual({ side: 'below', nudge: 0 });
    });
  });
});
