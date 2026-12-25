// The river_sim.c policies (SPEC 6), each in small scenes on the 19 x 19 test field:
// orchard rows -9..0, bank 1..3, river rows 4..9.
import { describe, expect, it } from 'vitest';
import { chase, growthLimit, inRiver, playersInRiver, waitPoint } from '../src/bots/helpers.js';
import { HUMAN_RATES } from '../src/bots/human-rates.js';
import { readHumanRates } from '../src/cli/reference.js';
import {
  botPolicyByLetter,
  expandSettings,
  getBotPolicy,
  listBotPolicies,
  observe,
  parseMap,
  buildLayout,
  type BotDecision,
  type GameState,
  type Rng,
  type SettingsInput,
} from '../src/index.js';
import { loadMap } from '../src/node.js';
import { named, place, put, run, testGame } from './helpers.js';
import { botInputs } from '../src/bots/run.js';

/** A game with one bot of this policy on seat 1 and idle bots on seats 2 to 4 (out of the way). */
function scene(policy: string, settings: SettingsInput = {}): GameState {
  const seats = [{ seat: 1, bot: { policy } }, ...[2, 3, 4].map((seat) => ({ seat, bot: { policy: 'idle' } }))];
  const g = testGame({ seats, settings });
  put(g, 1, -5, -5);
  put(g, 2, 5, -8);
  put(g, 3, 7, -8);
  put(g, 4, 9, -8);
  return g;
}

function fill(g: GameState, trash: number, oranges = 0): void {
  for (let i = 0; i < trash; i++) place(g, 'trash', i - 9, 7);
  for (let i = 0; i < oranges; i++) place(g, 'orange', i - 9, -2);
}

/** Seat 1's policy deciding once, with the memory given (or its own) and an optional fixed random draw. */
function decide(g: GameState, memory?: unknown, draw?: number): BotDecision {
  const bot = g.bots[1]!;
  const rng: Rng | undefined = draw === undefined ? undefined : { random: () => draw, int: () => 0, uniform: (min) => min, pick: (items) => items[0] };
  return getBotPolicy(bot.policy)!.decide({
    obs: observe(g, 1),
    memory: memory ?? bot.memory,
    rng: rng ?? { random: () => 0.5, int: () => 0, uniform: (min) => min, pick: (items) => items[0] },
    config: bot.config,
  });
}

const role = (d: BotDecision) => (d.kind === 'seek' ? d.item : d.kind);

describe('the registry', () => {
  it('holds the five river_sim.c policies under their letters', () => {
    expect(['g', 'c', 'r', 'a', 'h'].map((l) => botPolicyByLetter(l)?.name)).toEqual([
      'greedy',
      'cleaner',
      'wait_for_failure',
      'step_in_early',
      'human_like',
    ]);
    expect(listBotPolicies().slice(0, 7)).toEqual(['greedy', 'cleaner', 'wait_for_failure', 'step_in_early', 'human_like', 'idle', 'random']);
  });
});

describe('greedy', () => {
  it('chases the nearest orange and never cleans', () => {
    const g = scene('greedy');
    place(g, 'trash', -5, 4);
    place(g, 'orange', 0, -2);
    place(g, 'orange', -6, -8);
    expect(decide(g)).toEqual({ kind: 'seek', item: 'orange', otherwise: { x: -5, y: -4.5 } });
    const { events } = run(g, 30 * 3, () => botInputs(g));
    expect(named(events, 'eat').map((e) => [e.seat, e.extra?.x, e.extra?.y])).toEqual([
      [1, -6, -8],
      [1, 0, -2],
    ]);
    expect(named(events, 'clean')).toEqual([]);
  });

  it('waits in the middle of the orchard when there is nothing to eat', () => {
    const g = scene('greedy');
    put(g, 1, -5, -9);
    run(g, 30 * 2, () => botInputs(g));
    // It cannot stand still (nobody can), so it turns back and forth around its spot.
    expect(g.players[0]!.x).toBe(-5);
    expect(Math.abs(g.players[0]!.y + 4.5)).toBeLessThanOrEqual(1.7);
  });
});

describe('cleaner', () => {
  it('cleans whenever there is trash, even with an orange closer, then eats', () => {
    const g = scene('cleaner');
    place(g, 'orange', -5, -7);
    place(g, 'trash', -5, 6);
    expect(role(decide(g))).toBe('trash');
    const { events } = run(g, 30 * 4, () => botInputs(g));
    expect(events.filter((e) => e.event === 'clean' || e.event === 'eat').map((e) => [e.event, e.seat])).toEqual([
      ['clean', 1],
      ['eat', 1],
    ]);
  });

  it('waits in the middle of the river while another bot takes the only trash', () => {
    const g = testGame({ seats: [1, 2].map((seat) => ({ seat, bot: { policy: 'cleaner' } })), settings: { bots: { coordinate: true } } });
    put(g, 1, -5, 5);
    put(g, 2, 5, 5);
    place(g, 'trash', -9, 9);
    expect(botInputs(g).map((i) => i.kind === 'dir' && [i.seat, i.dir])).toEqual([
      [1, 'left'],
      [2, 'up'],
    ]);
    run(g, 18, () => botInputs(g));
    expect(g.items).toHaveLength(1);
    expect(g.players[1]!.x).toBe(5);
    expect(Math.abs(g.players[1]!.y - 6.5)).toBeLessThanOrEqual(1.7);
  });
});

describe('wait_for_failure', () => {
  const check = (trash: number, oranges: number, cleaning: boolean) => {
    const g = scene('wait_for_failure');
    fill(g, trash, oranges);
    const memory = { cleaning };
    const decision = decide(g, memory);
    expect(role(decision)).toBe(memory.cleaning ? 'trash' : 'orange');
    return memory.cleaning;
  };

  it('eats while the oranges grow or while any are left', () => {
    expect(check(5, 0, false)).toBe(false);
    expect(check(6, 1, false)).toBe(false);
  });

  it('cleans once the oranges have stopped and are gone, until 2 pieces are left', () => {
    expect(check(6, 0, false)).toBe(true);
    expect(check(3, 0, true)).toBe(true);
    expect(check(2, 0, true)).toBe(false);
    expect(check(2, 0, false)).toBe(false);
  });

  it('follows the condition growth rule', () => {
    const g = scene('wait_for_failure', { oranges: { growth: { mode: 'limit', maxTrash: 2 } } });
    fill(g, 3);
    const memory = { cleaning: false };
    decide(g, memory);
    expect(memory.cleaning).toBe(true);
  });
});

describe('step_in_early', () => {
  const check = (trash: number, cleaning: boolean, someoneInRiver = false) => {
    const g = scene('step_in_early');
    fill(g, trash);
    if (someoneInRiver) put(g, 4, 9, 4);
    const memory = { cleaning };
    expect(role(decide(g, memory))).toBe(memory.cleaning ? 'trash' : 'orange');
    return memory.cleaning;
  };

  it('steps in when the trash is one short of stopping the oranges and nobody is in the river', () => {
    expect(check(3, false)).toBe(false);
    expect(check(4, false)).toBe(true);
    expect(check(4, false, true)).toBe(false);
  });

  it('cleans until one piece is left', () => {
    expect(check(2, true)).toBe(true);
    expect(check(1, true)).toBe(false);
  });
});

describe('human_like', () => {
  const chance = (perSecond: number) => 1 - (1 - perSecond) ** 0.2;
  const fresh = () => getBotPolicy('human_like')!.init({ seat: 1, config: { policy: 'human_like' }, settings: expandSettings({}) }) as { cleaning: boolean };

  /** Whether one decision with this random draw toggles the role. */
  const toggles = (g: GameState, draw: number, memory = fresh()) => {
    const before = memory.cleaning;
    decide(g, memory, draw);
    return memory.cleaning !== before;
  };

  it('uses the rates in config/bots/human_rates.csv', () => {
    expect(readHumanRates()).toEqual(HUMAN_RATES);
  });

  it('goes to the river with the per-second chance turned into a chance per 0.2 s', () => {
    const g = scene('human_like');
    place(g, 'orange', 0, -2);
    const p = chance(HUMAN_RATES.enter[0][0]);
    expect(toggles(g, p - 1e-9)).toBe(true);
    expect(toggles(g, p + 1e-9)).toBe(false);
  });

  it('uses the counts of others in the river, up to 2', () => {
    for (const others of [0, 1, 2, 3]) {
      const g = scene('human_like');
      place(g, 'orange', 0, -2);
      for (let k = 0; k < others; k++) put(g, 2 + k, 2 * k, 6);
      const p = chance(HUMAN_RATES.enter[0][Math.min(2, others)]!);
      expect([toggles(g, p - 1e-9), toggles(g, p + 1e-9)], `${others} others`).toEqual([true, false]);
    }
  });

  it('leaves at the leave rate, not counting itself in the river', () => {
    const g = scene('human_like');
    put(g, 1, -5, 6);
    place(g, 'orange', 0, -2);
    const p = chance(HUMAN_RATES.leave[0][0]);
    const memory = { ...fresh(), cleaning: true };
    expect(toggles(g, p - 1e-9, { ...memory })).toBe(true);
    expect(toggles(g, p + 1e-9, { ...memory })).toBe(false);
  });

  it('counts the oranges as stopped after 5 seconds without a new one', () => {
    const between = (chance(HUMAN_RATES.enter[0][0]) + chance(HUMAN_RATES.enter[1][0])) / 2;
    const g = scene('human_like');
    const memory = fresh();
    expect(toggles(g, between, memory)).toBe(false);
    run(g, Math.round(30 * 5.2));
    expect(toggles(g, between, { ...memory })).toBe(true);
    place(g, 'orange', 0, -2);
    expect(toggles(g, between, memory)).toBe(false);
  });

  it('stays out of the river during the countdown and starts each round afresh', () => {
    const counting = scene('human_like', { rounds: { countdownSeconds: 2 } });
    expect(toggles(counting, 0)).toBe(false);
    const g = scene('human_like');
    const memory = { ...fresh(), cleaning: true, round: 0 };
    decide(g, memory, 0.999);
    expect(memory).toMatchObject({ cleaning: false, round: 1 });
  });
});

describe('policy helpers', () => {
  const small = testGame().layout;

  it('inRiver means inside the drawn water of any river, on any map', () => {
    expect([3.5, 3.4, 9.5, 9.6].map((y) => inRiver(small, { x: 0, y }))).toEqual([true, false, true, false]);
    const settings = expandSettings({});
    const two = buildLayout(loadMap('two-orchards'), settings);
    expect([-0.6, 0.5, 1.5].map((x) => inRiver(two, { x, y: 10 }))).toEqual([true, false, true]);
  });

  it('playersInRiver counts players on the field, leaving one out if asked', () => {
    const g = scene('idle');
    put(g, 2, 0, 5);
    put(g, 3, 2, 5);
    g.players[2]!.onField = false;
    expect([playersInRiver(observe(g, 1)), playersInRiver(observe(g, 2), 2)]).toEqual([1, 0]);
  });

  it('waitPoint is on the middle line along the region, level with the player', () => {
    const river = small.regions[small.rivers[0]!]!;
    expect(waitPoint(river, { x: 3, y: -8 })).toEqual({ x: 3, y: 6.5 });
    expect(waitPoint(river, { x: 30, y: 0 })).toEqual({ x: 9, y: 6.5 });
    const tall = buildLayout(
      parseMap({
        id: 'tall',
        bounds: { xMin: -5.45, xMax: 5.45, yMin: -5.45, yMax: 5.45 },
        cells: { xMin: -5, xMax: 5, yMin: -5, yMax: 5 },
        orchards: [{ id: 'o', xMin: -5, xMax: -1, yMin: -5, yMax: 5 }],
        rivers: [{ id: 'r', xMin: 3, xMax: 5, yMin: -5, yMax: 5 }],
      }),
      expandSettings({}),
    );
    expect(waitPoint(tall.regions[tall.rivers[0]!]!, { x: -3, y: 2 })).toEqual({ x: 4, y: 2 });
  });

  it('growthLimit is the most trash at which oranges still grow', () => {
    const limit = (growth: NonNullable<SettingsInput['oranges']>['growth']) => growthLimit(expandSettings({ oranges: { growth } }));
    expect(limit({ mode: 'limit', maxTrash: 5 })).toBe(5);
    expect(limit({ mode: 'linear', fullAtTrash: 0, zeroAtTrash: 10 })).toBe(9);
    expect(limit({ mode: 'linear', fullAtTrash: 0, zeroAtTrash: 7.5 })).toBe(7);
    expect(limit({ mode: 'always' })).toBe(Infinity);
  });

  it('chase seeks trash in the nearest river or oranges in the nearest orchard', () => {
    const obs = observe(scene('idle'), 1);
    expect(chase(obs, true)).toEqual({ kind: 'seek', item: 'trash', otherwise: { x: -5, y: 6.5 } });
    expect(chase(obs, false)).toEqual({ kind: 'seek', item: 'orange', otherwise: { x: -5, y: -4.5 } });
  });
});
