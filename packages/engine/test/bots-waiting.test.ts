// How computer players wait with nothing to chase (params.wait). The default is river_sim.c's,
// and research games must not change; `edge` (the play site's) parks them so they stand still.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { botInputs, checkSettings, createGame, expandSettings, step, type BotConfig, type GameState, type SeatSpec } from '../src/index.js';
import { loadCondition } from '../src/node.js';
import { put, testGame } from './helpers.js';

const REVERSE: Record<string, string> = { up: 'down', down: 'up', left: 'right', right: 'left' };
const POLICIES = ['greedy', 'cleaner', 'human_like', 'step_in_early', 'wait_for_failure'];

/** points-2023 with bots.coordinate, as the play site's rules have it. */
function coordinated() {
  const { settings, map } = loadCondition('points-2023');
  return { settings: expandSettings({ ...structuredClone(settings), bots: { ...settings.bots, coordinate: true } } as never), map };
}

/** A whole game of bots: the SHA-256 of everything step() returned. */
function gameHash(condition: { settings: GameState['settings']; map: GameState['map'] }, seats: SeatSpec[], seed: number): string {
  const g = createGame(condition.settings, condition.map, seats, seed);
  const hash = createHash('sha256');
  while (g.phase !== 'ended') hash.update(JSON.stringify(step(g, botInputs(g))));
  return hash.digest('hex');
}

/** Turn-backs per seat and minute of play: a press of the way opposite to where the bot was going, and those within half a second of its last one. */
function turnBacks(policy: string, params: BotConfig['params'], seeds: number[]) {
  const condition = coordinated();
  let all = 0;
  let quick = 0;
  for (const seed of seeds) {
    const g = createGame(condition.settings, condition.map, [1, 2, 3, 4].map((seat) => ({ seat, bot: { policy, ...(params ? { params } : {}) } })), seed);
    const last = new Map<number, number>();
    while (g.phase !== 'ended') {
      const inputs = botInputs(g);
      if (g.phase === 'playing') {
        for (const input of inputs) {
          if (input.kind !== 'dir') continue;
          const p = g.players.find((q) => q.seat === input.seat)!;
          const going = p.queued ?? p.dir;
          if (!going || REVERSE[going] !== input.dir) continue;
          all += 1;
          const before = last.get(input.seat);
          if (before !== undefined && g.tick - before <= g.timing.second / 2) quick += 1;
          last.set(input.seat, g.tick);
        }
      }
      step(g, inputs);
    }
  }
  const seatMinutes = (seeds.length * 4 * condition.settings.rounds.durationSeconds) / 60;
  return { all: all / seatMinutes, quick: quick / seatMinutes };
}

describe('waiting with nothing to chase', () => {
  it('by default is river_sim.c\'s, byte for byte as before params.wait existed', () => {
    // Recorded before the option was added. Change these only when research bots are meant to change.
    const mixed: SeatSpec[] = ['greedy', 'cleaner', 'human_like', 'step_in_early'].map((policy, i) => ({ seat: i + 1, bot: { policy } }));
    expect(gameHash(coordinated(), mixed, 7)).toBe('e1b17a99e0bb61535c6c398991cc0bd30c3fbe1202c4e7904749af2cc1bb4f31');
    const hungry: SeatSpec[] = ['wait_for_failure', 'human_like', 'cleaner', 'greedy'].map((policy, i) => ({ seat: i + 1, bot: { policy, hungerBelow: 10 } }));
    expect(gameHash(loadCondition('starvation-2024'), hungry, 11)).toBe('d6ce051f1439ca0f6c33c22b92aa0969f6ed55f054ff12f0a83dc341c933c7ff');
    // Naming the default changes nothing.
    const middle = mixed.map((s) => ({ ...s, bot: { ...s.bot!, params: { wait: 'middle' } } }));
    expect(gameHash(coordinated(), middle, 7)).toBe('e1b17a99e0bb61535c6c398991cc0bd30c3fbe1202c4e7904749af2cc1bb4f31');
  });

  it('shakes back and forth by default, which is why the play site parks its bots', () => {
    expect(turnBacks('greedy', undefined, [1]).quick).toBeGreaterThan(100);
    expect(turnBacks('human_like', undefined, [1]).quick).toBeGreaterThan(50);
  });

  it.each(POLICIES)('with wait: edge, %s turns back seldom', (policy) => {
    const { all, quick } = turnBacks(policy, { wait: 'edge' }, [1, 2]);
    // A cleaner still turns whenever trash comes or goes (its job changes); none shakes in place.
    expect(quick).toBeLessThan(12);
    expect(all).toBeLessThan(policy === 'cleaner' ? 60 : 20);
  });

  it('with wait: edge, parks against the bound across the orchard and stands still; by default it shakes', () => {
    const where = (params?: BotConfig['params']) => {
      const g = testGame({ seats: [{ seat: 1, bot: { policy: 'greedy', ...(params ? { params } : {}) } }] });
      put(g, 1, 0, -2);
      const ys: number[] = [];
      for (let i = 0; i < g.timing.second * 5; i++) {
        step(g, botInputs(g));
        ys.push(g.players[0]!.y);
      }
      return { g, last2s: ys.slice(-g.timing.second * 2) };
    };
    const parked = where({ wait: 'edge' });
    expect(new Set(parked.last2s)).toEqual(new Set([parked.g.map.bounds.yMin]));
    const shaking = where();
    expect(new Set(shaking.last2s).size).toBeGreaterThan(5);
  });

  it('wait takes middle or edge, nothing else', () => {
    const seat = (params: unknown) => checkSettings({ bots: { seats: [{ seat: 1, policy: 'greedy', params }] } });
    expect(seat({ wait: 'edge' }).ok).toBe(true);
    expect(seat({ wait: 'middle', other: 3 }).ok).toBe(true);
    expect(seat({ wait: 'top' })).toEqual({ ok: false, problems: [expect.stringContaining('bots.seats[1].params.wait: must be middle or edge')] });
  });
});
