// The quiet picture of the field: on the play site's first page four characters stand in it, yours
// with its ring and three labelled computer players, and nothing grows under them.
import { loadMap } from '@river/engine/node';
import { describe, expect, it } from 'vitest';
import { emptyFrame } from '../../src/field/frame.js';
import { pictureLabel } from '../../src/field/OrchardPicture.js';
import { OrchardScene } from '../../src/field/orchard-scene.js';

const map = loadMap('open-field');
const inside = (r: { xMin: number; xMax: number; yMin: number; yMax: number }, p: { x: number; y: number }) => p.x >= r.xMin && p.x <= r.xMax && p.y >= r.yMin && p.y <= r.yMax;

describe('the orchard picture', () => {
  it('has no players on the waiting screen', () => {
    const frame = emptyFrame();
    new OrchardScene(map).fill(0, frame);
    expect(frame.playerCount).toBe(0);
    expect(frame.you).toBeNull();
    expect(frame.items.length).toBeGreaterThan(0);
  });

  it('puts your character and three computer players in it, on the ground, with nothing under them', () => {
    const scene = new OrchardScene(map, 7, 4);
    const frame = emptyFrame();
    for (let t = 0; t <= 60_000; t += 500) scene.fill(t, frame);
    expect(frame.playerCount).toBe(4);
    expect(frame.you).toBe(1);
    const players = frame.players.slice(0, 4);
    expect(players.map((p) => [p.seat, p.letter, p.isBot, p.onField])).toEqual([
      [1, 'A', false, true],
      [2, 'B', true, true],
      [3, 'C', true, true],
      [4, 'D', true, true],
    ]);
    // One stands in the river, the others in the orchard.
    expect(players.filter((p) => inside(map.rivers[0]!, p)).map((p) => p.seat)).toEqual([2]);
    expect(players.filter((p) => inside(map.orchards[0]!, p)).map((p) => p.seat)).toEqual([1, 3, 4]);
    for (const item of frame.items) for (const p of players) expect(Math.abs(item.x - p.x) >= 3 || Math.abs(item.y - p.y) >= 4).toBe(true);
  });

  it('says who is in it', () => {
    expect(pictureLabel(0)).toBe('The orchard and the river, seen from above');
    expect(pictureLabel(4)).toBe('The orchard and the river, seen from above, with your character and 3 computer players');
  });
});
