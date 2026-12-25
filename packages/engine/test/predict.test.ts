import { describe, expect, it } from 'vitest';
import { movementWorld, predictTick, privateView, step, type Direction, type Input, type MapInput, type PrivateView } from '../src/index.js';
import { seedStream, randomInt } from '../src/rng.js';
import { player, put, SMALL_MAP, testGame } from './helpers.js';

const WALLED: MapInput = {
  ...SMALL_MAP,
  walls: [
    { xMin: -2, xMax: 2, yMin: -3, yMax: -2.5 },
    { xMin: 4.5, xMax: 5.5, yMin: -9.5, yMax: -6.5 },
  ],
};
const DIRS: Direction[] = ['up', 'down', 'left', 'right'];

describe('predictTick', () => {
  it('moves the own player exactly as step() does', () => {
    const g = testGame({ map: WALLED, seats: [{ seat: 1, connected: true }, { seat: 2, connected: true }, { seat: 3, connected: true }] });
    put(g, 1, 0, -5);
    put(g, 2, 3, -4);
    put(g, 3, -4, -6);
    const world = movementWorld(g.settings, g.map);
    expect(world).toEqual(g.world);
    const me = { x: 0, y: -5, dir: null as Direction | null, queued: null as Direction | null };
    const rng = seedStream(5, 'predict');
    let seq = 0;
    for (let tick = 0; tick < 3000; tick++) {
      const dirs = randomInt(rng, 6) === 0 ? [DIRS[randomInt(rng, 4)]!] : [];
      const others = g.players.filter((p) => p.seat !== 1).map((p) => ({ x: p.x, y: p.y, onField: p.onField }));
      // The others stand still, so it does not matter where player 1 falls in the rotation.
      const predicted = predictTick(world, me, others, dirs);
      const inputs: Input[] = dirs.map((dir) => ({ seat: 1, kind: 'dir', dir, seq: ++seq }));
      const { events } = step(g, inputs);
      const p = player(g, 1);
      expect([me.x, me.y, me.dir, me.queued]).toEqual([p.x, p.y, p.dir, p.queued]);
      expect(predicted.queued).toEqual(events.filter((e) => e.event === 'move').map((e) => e.extra!.queued));
    }
  });

  it('reconciles through the views: restart from privateView.me and replay the presses not yet applied', () => {
    const g = testGame({ map: WALLED, seats: [{ seat: 1, connected: true }, { seat: 2, connected: true }] });
    put(g, 1, -1, -4);
    put(g, 2, 3, -6);
    const world = movementWorld(g.settings, g.map);
    const others = [{ x: 3, y: -6, onField: true }];
    const lag = 3; // ticks between the server stepping and the browser hearing of it
    const heard: PrivateView[] = [];
    const sent: { tick: number; dir: Direction; seq: number }[] = [];
    const rng = seedStream(9, 'reconcile');
    let seq = 0;
    let waitingTurns = 0;
    for (let tick = 0; tick < 1500; tick++) {
      const dir = randomInt(rng, 8) === 0 ? DIRS[randomInt(rng, 4)]! : null;
      const inputs: Input[] = [];
      if (dir) {
        sent.push({ tick: g.tick + 1, dir, seq: ++seq });
        inputs.push({ seat: 1, kind: 'dir', dir, seq });
      }
      step(g, inputs);
      heard.push(privateView(g, 1));
      if (heard.length <= lag) continue;

      const view = heard[heard.length - 1 - lag]!;
      if (view.me.queued) waitingTurns++;
      const me = { x: view.me.x, y: view.me.y, dir: view.me.dir, queued: view.me.queued };
      for (let t = view.me.tick + 1; t <= g.tick; t++) {
        const presses = sent.filter((p) => p.seq > view.lastSeq && p.tick === t).map((p) => p.dir);
        predictTick(world, me, others, presses);
      }
      const p = player(g, 1);
      expect(me).toEqual({ x: p.x, y: p.y, dir: p.dir, queued: p.queued });
    }
    expect(waitingTurns).toBeGreaterThan(20);
  });

  it('holds still while held, but still takes the turn', () => {
    const world = testGame().world;
    const me = { x: 0, y: 0, dir: null as Direction | null, queued: null as Direction | null };
    predictTick(world, me, [], ['left'], true);
    expect(me).toEqual({ x: 0, y: 0, dir: 'left', queued: null });
  });
});
