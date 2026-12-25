import { describe, expect, it } from 'vitest';
import { botInputs, createGame, step, type GameState, type Input, type SeatSpec } from '../src/index.js';
import { loadCondition } from '../src/node.js';

const { settings, map } = loadCondition('starvation-2024');
const randomSeats: SeatSpec[] = [1, 2, 3, 4].map((seat) => ({ seat, bot: { policy: 'random' } }));

/** Plays a game for `ticks`, with bots and a scripted person on seat 1 when there is one. */
function play(state: GameState, ticks: number) {
  const out: unknown[] = [];
  for (let i = 0; i < ticks && state.phase !== 'ended'; i++) {
    const person: Input[] = state.bots[1] ? [] : i % 47 === 0 ? [{ seat: 1, kind: 'dir', dir: (['up', 'left', 'down', 'right'] as const)[(i / 47) % 4]!, seq: i }] : [];
    out.push(step(state, [...person, ...botInputs(state)]));
  }
  return out;
}

describe('determinism', () => {
  it('the same seed and inputs give the same events and positions, tick for tick', () => {
    const a = play(createGame(settings, map, randomSeats, 7), 30 * 120);
    const b = play(createGame(settings, map, randomSeats, 7), 30 * 120);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    const c = play(createGame(settings, map, randomSeats, 8), 30 * 120);
    expect(JSON.stringify(c)).not.toBe(JSON.stringify(a));
  });

  it('the state is plain data: a copy made mid-game goes on exactly like the original', () => {
    const seats: SeatSpec[] = [{ seat: 1, connected: true }, ...randomSeats.slice(1)];
    const original = createGame(settings, map, seats, 3);
    play(original, 30 * 20);
    const cloned = structuredClone(original);
    const viaJson = JSON.parse(JSON.stringify(original)) as GameState;
    const rest = JSON.stringify(play(original, 30 * 60));
    expect(JSON.stringify(play(cloned, 30 * 60))).toBe(rest);
    expect(JSON.stringify(play(viaJson, 30 * 60))).toBe(rest);
  });

  it('bots deciding differently do not change when trash appears', () => {
    const points = loadCondition('points-2023');
    const spawnTicks = (policy: string) => {
      const g = createGame(points.settings, points.map, [1, 2, 3, 4].map((seat) => ({ seat, bot: { policy } })), 11);
      const ticks: number[] = [];
      for (let i = 0; i < 30 * 120; i++) {
        for (const e of step(g, botInputs(g)).events) if (e.event === 'trash_appears') ticks.push(e.tick);
      }
      return ticks;
    };
    const idle = spawnTicks('idle');
    expect(idle.length).toBeGreaterThan(70);
    expect(spawnTicks('random')).toEqual(idle);
  });
});
