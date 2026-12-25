import { describe, expect, it } from 'vitest';
import { createGame, expandSettings, isFree, parseMap, seatsFor, step, type MapInput } from '../src/index.js';
import { circleHitsWall } from '../src/movement.js';
import { loadMap } from '../src/node.js';
import { named, player, press, put, run, SMALL_MAP, testGame } from './helpers.js';

const STEP = 8 / 30;
const WALL_MAP: MapInput = { ...SMALL_MAP, walls: [{ xMin: -2, xMax: 2, yMin: -3, yMax: -2.5 }] };

describe('turning', () => {
  it('turns at once when the way is free and keeps moving at speed', () => {
    const g = testGame();
    put(g, 1, 0, -5);
    put(g, 2, 5, 5);
    const { events } = run(g, 1, [press(1, 'right')]);
    expect(named(events, 'move')).toMatchObject([{ seat: 1, value: 'right', x: 0, y: -5, extra: { queued: false } }]);
    expect(player(g, 1).x).toBeCloseTo(STEP, 12);
    run(g, 14);
    expect(player(g, 1).x).toBeCloseTo(4, 12);
    expect(player(g, 1).y).toBe(-5);
  });

  it('queues a turn into a wall and retries it every tick until the way is free', () => {
    const g = testGame({ map: WALL_MAP });
    put(g, 1, -1, -4, 'right');
    const { events } = run(g, 1, [press(1, 'up')]);
    expect(named(events, 'move')[0]!.extra).toEqual({ queued: true });
    const trace: { x: number; dir: string | null }[] = [];
    for (let i = 0; i < 20; i++) {
      step(g);
      trace.push({ x: player(g, 1).x, dir: player(g, 1).dir });
    }
    const turned = trace.findIndex((s) => s.dir === 'up');
    expect(turned).toBeGreaterThan(0);
    // The 0.75 box clears the wall's right end (x = 2) once the centre passes 2.375.
    expect(trace[turned - 1]!.x).toBeLessThan(2.375 + STEP);
    expect(trace[turned]!.x).toBeGreaterThanOrEqual(2.375);
    expect(trace.slice(turned).every((s) => s.dir === 'up')).toBe(true);
    expect(player(g, 1).queued).toBeNull();
    // The circle (radius 0.7) still catches the wall's corner, slides off it and goes on up.
    run(g, 20);
    expect(player(g, 1).x).toBeCloseTo(2 + 0.7, 6);
    expect(player(g, 1).y).toBeGreaterThan(-2.5);
  });

  it('another key replaces the queued turn', () => {
    const g = testGame();
    put(g, 1, 9.45, -5, 'up');
    run(g, 1, [press(1, 'right')]);
    expect(player(g, 1)).toMatchObject({ dir: 'up', queued: 'right' });
    run(g, 1, [press(1, 'left')]);
    expect(player(g, 1)).toMatchObject({ dir: 'left', queued: null });
  });

  it('treats the bounds as walls for the free test (the box reaches 1.875 from the centre)', () => {
    const world = testGame().world;
    // The outer wall face is at bounds + radius = 10.15.
    expect(isFree(world, 8.27, 0, 'right')).toBe(true);
    expect(isFree(world, 8.28, 0, 'right')).toBe(false);
    expect(isFree(world, 9.45, 0, 'up')).toBe(true);
    expect(isFree(world, 9.45, 9.45, 'down')).toBe(true);
    expect(isFree(world, 0, -8.3, 'down')).toBe(false);
  });
});

describe('walls and bounds', () => {
  it('clamps the centre to the bounds and keeps the direction', () => {
    const g = testGame();
    put(g, 1, 8, -5, 'right');
    run(g, 30);
    expect(player(g, 1)).toMatchObject({ x: 9.45, dir: 'right' });
  });

  it('stops a circle at an inner wall', () => {
    const g = testGame({ map: WALL_MAP });
    put(g, 1, 0, -6, 'up');
    run(g, 30);
    expect(player(g, 1).y).toBeCloseTo(-3 - 0.7, 12);
  });

  it('stops a circle on a wall corner at the right distance, and lets it pass beside', () => {
    const g = testGame({ map: WALL_MAP });
    put(g, 1, 2.3, -6, 'up');
    put(g, 2, -2.75, -7, 'up');
    run(g, 30);
    expect(player(g, 1).y).toBeCloseTo(-3 - Math.sqrt(0.7 ** 2 - 0.3 ** 2), 12);
    expect(player(g, 2).y).toBeGreaterThan(-2);
    expect(circleHitsWall(g.world, player(g, 1).x, player(g, 1).y)).toBe(false);
  });
});

describe('wall corners', () => {
  // The fence of inner-walls has a gap from x = -12.5 to -8.5, between y 3.75 and 4.25.
  const fence = () => {
    const map = loadMap('inner-walls');
    const settings = expandSettings({ starvation: { enabled: false }, rounds: { countdownSeconds: 0 } });
    const g = createGame(settings, map, [{ seat: 1, connected: true }], 1);
    return g;
  };

  it('a turn the probe allows gets through the gap: the circle slides off the fence end', () => {
    const g = fence();
    put(g, 1, -12, 2.5);
    expect(isFree(g.world, -12, 2.5, 'up')).toBe(true);
    run(g, 60, [press(1, 'up')]);
    expect(player(g, 1)).toMatchObject({ dir: 'up', queued: null });
    expect(player(g, 1).x).toBeCloseTo(-12.5 + 0.7, 6);
    expect(player(g, 1).y).toBeGreaterThan(4.25 + 0.7);
  });

  it('a slide never takes more than one step of movement in a tick', () => {
    const g = fence();
    put(g, 1, -12, 3, 'up');
    let last = { x: -12, y: 3 };
    for (let i = 0; i < 20; i++) {
      step(g);
      const p = player(g, 1);
      expect(Math.abs(p.x - last.x) + Math.abs(p.y - last.y)).toBeLessThanOrEqual(STEP + 1e-12);
      expect(circleHitsWall(g.world, p.x, p.y)).toBe(false);
      last = { x: p.x, y: p.y };
    }
  });

  it('a corner inside the probe box stops the circle, as the queued turn there says', () => {
    const g = fence();
    put(g, 1, -12.3, 2.5);
    expect(isFree(g.world, -12.3, 2.5, 'up')).toBe(false);
    put(g, 1, -12.3, 2.5, 'up');
    run(g, 30);
    expect(player(g, 1).x).toBe(-12.3);
    expect(player(g, 1).y).toBeCloseTo(3.75 - Math.sqrt(0.7 ** 2 - 0.2 ** 2), 12);
  });

  it('a gap narrower than a player stops it at both corners, with no slide', () => {
    const narrow: MapInput = { ...SMALL_MAP, walls: [{ xMin: -9.5, xMax: -0.6, yMin: 2, yMax: 2.5 }, { xMin: 0.6, xMax: 9.5, yMin: 2, yMax: 2.5 }] };
    const g = testGame({ map: narrow });
    put(g, 1, 0, 0, 'up');
    run(g, 30);
    expect(player(g, 1).x).toBe(0);
    expect(player(g, 1).y).toBeCloseTo(2 - Math.sqrt(0.7 ** 2 - 0.6 ** 2), 12);
  });
});

describe('small players', () => {
  // A probe wider than the player would touch the wall the player stands against.
  const small = { sizes: { playerRadius: 0.3 } };

  it('turn along a bound they touch', () => {
    const g = testGame({ settings: small });
    put(g, 1, 0, 9.45, 'up');
    expect(isFree(g.world, 0, 9.45, 'left')).toBe(true);
    expect(isFree(g.world, 0, 9.45, 'right')).toBe(true);
    run(g, 10, [press(1, 'left')]);
    expect(player(g, 1)).toMatchObject({ dir: 'left', queued: null, y: 9.45 });
    expect(player(g, 1).x).toBeCloseTo(-10 * STEP, 12);
  });

  it('turn along an inner wall they stopped at', () => {
    const g = testGame({ settings: small, map: WALL_MAP });
    put(g, 1, 0, -5, 'up');
    run(g, 30);
    expect(player(g, 1).y).toBeCloseTo(-3 - 0.3, 12);
    run(g, 10, [press(1, 'right')]);
    expect(player(g, 1)).toMatchObject({ dir: 'right', queued: null });
    expect(player(g, 1).x).toBeCloseTo(10 * STEP, 12);
  });
});

describe('players block', () => {
  it('stop at contact without pushing', () => {
    const g = testGame();
    put(g, 1, -3, -5, 'right');
    put(g, 2, 3, -5);
    run(g, 30);
    expect(player(g, 2).x).toBe(3);
    expect(player(g, 1).x).toBeCloseTo(3 - 1.4, 12);
  });

  it('two players meeting head on both stop at contact', () => {
    const g = testGame();
    put(g, 1, -3, -5, 'right');
    put(g, 2, 3, -5, 'left');
    run(g, 30);
    expect(player(g, 2).x - player(g, 1).x).toBeCloseTo(1.4, 12);
    const before = [player(g, 1).x, player(g, 2).x];
    run(g, 5);
    expect([player(g, 1).x, player(g, 2).x]).toEqual(before);
  });

  it('a stopped player moves on as soon as the way clears', () => {
    const g = testGame();
    put(g, 1, -3, -5, 'right');
    put(g, 2, 3, -5);
    run(g, 30);
    run(g, 1, [press(2, 'up')]);
    run(g, 10);
    expect(player(g, 1).x).toBeGreaterThan(3 - 1.4 + 1);
  });

  it('a glancing contact stops at the touching distance', () => {
    const g = testGame();
    put(g, 1, -3, -5, 'right');
    put(g, 2, 3, -4.5);
    run(g, 30);
    const p1 = player(g, 1);
    const p2 = player(g, 2);
    expect(Math.hypot(p2.x - p1.x, p2.y - p1.y)).toBeCloseTo(1.4, 12);
  });

  it('players pass through each other when playersBlock is off', () => {
    const g = testGame({ settings: { movement: { playersBlock: false } } });
    put(g, 1, -3, -5, 'right');
    put(g, 2, 3, -5);
    run(g, 30);
    expect(player(g, 1).x).toBeCloseTo(5, 12);
  });
});

describe('starting positions', () => {
  it('random starts lie in the orchard, apart from each other and from walls', () => {
    for (const mapId of ['open-field', 'inner-walls']) {
      const map = loadMap(mapId);
      const settings = expandSettings({ group: { size: 8, min: 3 } });
      for (let seed = 1; seed <= 30; seed++) {
        const g = createGame(settings, map, seatsFor(settings), seed);
        for (const p of g.players) {
          expect(p.x).toBeGreaterThanOrEqual(-27);
          expect(p.x).toBeLessThanOrEqual(28);
          expect(p.y).toBeGreaterThanOrEqual(-14);
          expect(p.y).toBeLessThanOrEqual(2);
          expect(circleHitsWall(g.world, p.x, p.y)).toBe(false);
          for (const q of g.players) if (q !== p) expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeGreaterThanOrEqual(1.4);
        }
      }
    }
  });

  it('random starts are not rounded to cells and depend on the seed', () => {
    const settings = expandSettings({});
    const map = loadMap('open-field');
    const a = createGame(settings, map, seatsFor(settings), 1).players.map((p) => [p.x, p.y]);
    const b = createGame(settings, map, seatsFor(settings), 2).players.map((p) => [p.x, p.y]);
    expect(a.flat().some((v) => !Number.isInteger(v))).toBe(true);
    expect(a).not.toEqual(b);
  });

  it('fixed starts are used in seat order', () => {
    const g = testGame({ seats: [{ seat: 2 }, { seat: 1 }, { seat: 3 }] });
    expect(g.players.map((p) => [p.seat, p.x, p.y])).toEqual([
      [1, -5, -5],
      [2, 5, -5],
      [3, -5, 5],
    ]);
  });

  it('a start region too small for the seats gives a readable error at createGame', () => {
    const tiny = parseMap({ ...SMALL_MAP, orchards: [{ id: 'orchard', xMin: 0, xMax: 0, yMin: 0, yMax: 0 }], starts: { mode: 'random' } });
    const settings = expandSettings({});
    expect(() => createGame(settings, tiny, seatsFor(settings), 1)).toThrowError(
      'Cannot create the game: the start regions of map "small" have room for only 1 of the 4 players.',
    );
  });

  it('a crowded start region falls back to a packing, so no later round fails to start', () => {
    // Two players fit on the cell row x 0..2 only near its two ends: random draws often fail there.
    const row = parseMap({ ...SMALL_MAP, orchards: [{ id: 'orchard', xMin: 0, xMax: 2, yMin: -1, yMax: -1 }], starts: { mode: 'random' } });
    const settings = expandSettings({
      group: { size: 2, min: 1 },
      rounds: { count: 5, durationSeconds: 1, countdownSeconds: 0, breakSeconds: 0 },
      starvation: { enabled: false },
    });
    let packed = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const g = createGame(settings, row, seatsFor(settings), seed);
      const starts: number[][] = [];
      for (let round = 1; g.phase !== 'ended'; ) {
        if (g.round === round) {
          starts.push(g.players.flatMap((p) => [p.x, p.y]));
          round++;
        }
        step(g);
      }
      expect(starts).toHaveLength(5);
      for (const [x1, y1, x2, y2] of starts) {
        expect(Math.hypot(x2! - x1!, y2! - y1!)).toBeGreaterThanOrEqual(1.4);
        if (x1 === 0 && y1 === -1) packed++;
      }
    }
    expect(packed).toBeGreaterThan(0);
  });
});
