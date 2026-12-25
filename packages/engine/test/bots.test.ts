import { describe, expect, it } from 'vitest';
import {
  botInputs,
  botPolicyByLetter,
  countItems,
  createGame,
  expandSettings,
  getBotPolicy,
  listBotPolicies,
  nearestRegion,
  observe,
  parseMap,
  regionCentre,
  registerBotPolicy,
  seatsFor,
  step,
  steer,
  type BotDecision,
  type BotPolicy,
  type GameState,
  type Input,
} from '../src/index.js';
import { navigate } from '../src/bots/navigate.js';
import { loadMap } from '../src/node.js';
import { named, place, player, put, QUIET, run, SMALL_MAP, testGame } from './helpers.js';

const fixed = (name: string, decision: BotDecision): BotPolicy<null> => ({ name, init: () => null, decide: () => decision });

registerBotPolicy(fixed('test-press-up', { kind: 'press', dir: 'up' }));
registerBotPolicy(fixed('test-seek-orange', { kind: 'seek', item: 'orange', otherwise: { y: -8 } }));
registerBotPolicy(fixed('test-goto', { kind: 'goto', x: 6, y: -2 }));
registerBotPolicy(fixed('test-punisher', { kind: 'none', punish: true }));
registerBotPolicy(fixed('test-goto-far-left', { kind: 'goto', x: -8, y: -4.5 }));
registerBotPolicy({ name: 'test-stay', init: () => null, decide: ({ obs }) => ({ kind: 'goto', x: obs.self.x, y: obs.self.y }) });
registerBotPolicy<{ decisions: number; seen: number[] }>({
  name: 'test-counter',
  init: ({ seat }) => ({ decisions: 0, seen: [seat] }),
  decide: ({ memory, obs }) => {
    memory.decisions += 1;
    memory.seen.push(obs.view.tick);
    return { kind: 'none' };
  },
});

const bots = (...policies: string[]) => policies.map((policy, i) => ({ seat: i + 1, bot: { policy } }));

/** Steps with bots playing, collecting their inputs. */
function playBots(g: GameState, ticks: number): Input[] {
  const all: Input[] = [];
  for (let i = 0; i < ticks; i++) {
    const inputs = botInputs(g);
    all.push(...inputs);
    step(g, inputs);
  }
  return all;
}

describe('registry', () => {
  it('holds idle and random, by name and by letter', () => {
    expect(listBotPolicies()).toEqual(expect.arrayContaining(['idle', 'random']));
    expect(getBotPolicy('idle')?.name).toBe('idle');
    expect(botPolicyByLetter('x')?.name).toBe('random');
    expect(getBotPolicy('nobody')).toBeUndefined();
  });

  it('refuses a second policy with the same name or letter', () => {
    expect(() => registerBotPolicy(fixed('idle', { kind: 'none' }))).toThrowError('A bot policy named "idle" is already registered.');
    expect(() => registerBotPolicy({ ...fixed('other', { kind: 'none' }), letter: 'i' })).toThrowError(
      'Bot policies "idle" and "other" both use the letter "i".',
    );
  });

  it('createGame names an unknown policy and lists the known ones', () => {
    let message = '';
    try {
      createGame(expandSettings({}), parseMap(SMALL_MAP), bots('cleanr'), 1);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/seat 1: there is no bot policy "cleanr"; known policies are /);
    for (const name of ['greedy', 'cleaner', 'wait_for_failure', 'step_in_early', 'human_like', 'idle', 'random']) {
      expect(message).toMatch(new RegExp(`\\b${name}\\b`));
    }
  });

  it('seatsFor puts the condition bots on their seats', () => {
    const settings = expandSettings({ bots: { seats: [{ seat: 3, policy: 'idle', hungerBelow: 10 }] } });
    expect(seatsFor(settings)).toEqual([{ seat: 1 }, { seat: 2 }, { seat: 3, bot: { policy: 'idle', hungerBelow: 10 } }, { seat: 4 }]);
    expect(seatsFor(settings, 2)).toEqual([{ seat: 1 }, { seat: 2 }]);
  });
});

describe('botInputs', () => {
  it('decides 5 times a second and acts only through Input objects', () => {
    const g = testGame({ seats: bots('test-counter', 'random') });
    const inputs = playBots(g, 60);
    expect(g.bots[1]!.memory).toEqual({ decisions: 10, seen: [1, 0, 6, 12, 18, 24, 30, 36, 42, 48, 54] });
    for (const input of inputs) {
      expect(input).toEqual({ seat: 2, kind: 'dir', dir: expect.stringMatching(/up|down|left|right/), seq: expect.any(Number) });
    }
    expect(inputs.map((i) => i.kind === 'dir' && i.seq)).toEqual(inputs.map((_, i) => i + 1));
  });

  it('presses only when the wanted direction changes', () => {
    const g = testGame({ seats: bots('test-press-up') });
    const inputs = playBots(g, 60);
    expect(inputs).toEqual([{ seat: 1, kind: 'dir', dir: 'up', seq: 1 }]);
  });

  it('each bot has its own random stream', () => {
    const presses = (other: string) => playBots(testGame({ seats: bots('random', other) }), 30 * 20).filter((i) => i.seat === 1);
    expect(presses('idle').length).toBeGreaterThan(5);
    expect(presses('random')).toEqual(presses('idle'));
  });

  it('keeps policy memory as plain data in the state', () => {
    const g = testGame({ seats: bots('test-counter') });
    playBots(g, 30);
    const copy = JSON.parse(JSON.stringify(g)) as GameState;
    playBots(copy, 30);
    expect((copy.bots[1]!.memory as { decisions: number }).decisions).toBe(10);
  });

  it('steers toward a goto point', () => {
    const g = testGame({ seats: bots('test-goto') });
    playBots(g, 30 * 3);
    const p = player(g, 1);
    expect(Math.abs(p.x - 6) + Math.abs(p.y + 2)).toBeLessThan(2);
  });

  function twoSeekers(coordinate: boolean) {
    const g = testGame({ seats: bots('test-seek-orange', 'test-seek-orange'), settings: { bots: { coordinate } } });
    put(g, 1, -1, -5);
    put(g, 2, 1, -5);
    place(g, 'orange', 0, -8);
    place(g, 'orange', 8, -8);
    return g;
  }

  it('without coordination, seeking bots each chase their nearest item', () => {
    const g = twoSeekers(false);
    expect(botInputs(g).map((i) => i.kind === 'dir' && i.dir)).toEqual(['down', 'down']);
  });

  it('with coordination, no two bots chase the same item (nearest pair first)', () => {
    const g = twoSeekers(true);
    expect(botInputs(g).map((i) => i.kind === 'dir' && i.dir)).toEqual(['down', 'right']);
    const { events } = run(g, 30 * 2, () => botInputs(g));
    expect(named(events, 'eat').map((e) => e.seat).sort()).toEqual([1, 2]);
  });

  it('a seeking bot with nothing to seek goes to its otherwise point', () => {
    const g = testGame({ seats: bots('test-seek-orange') });
    put(g, 1, -5, 2);
    playBots(g, 30 * 2);
    expect(player(g, 1).x).toBe(-5);
    expect(player(g, 1).y).toBeLessThan(-6);
  });

  it('hungerBelow sends any policy to eat when its health is low', () => {
    const g = testGame({
      settings: { starvation: { enabled: true } },
      seats: [{ seat: 1, bot: { policy: 'idle', hungerBelow: 25 } }, { seat: 2, bot: { policy: 'idle' } }],
    });
    put(g, 2, 9, 9);
    place(g, 'orange', -5, -1);
    const { events } = run(g, 30 * 8, () => botInputs(g));
    expect(named(events, 'eat').map((e) => [e.seat, Math.round(e.t)])).toEqual([[1, 6]]);
  });

  it('steps aside when another player blocks its way', () => {
    const g = testGame({ seats: [{ seat: 1, bot: { policy: 'test-goto' } }, { seat: 2, connected: true }] });
    put(g, 1, 6, -8);
    put(g, 2, 6, -6.5);
    playBots(g, 30 * 3);
    expect(Math.abs(player(g, 1).x - 6) + Math.abs(player(g, 1).y + 2)).toBeLessThan(2);
  });

  it('two bots pressed together, one arrived and one blocked on its way, both get free', () => {
    // The scene that froze a wait_for_failure game for good: the lower bot heads left for an
    // orange, but the upper one, already where it wants to be, leans on it from above and a little ahead.
    const g = testGame({ seats: bots('test-goto-far-left', 'test-stay') });
    put(g, 1, 0, -5);
    put(g, 2, -0.1, -5 + Math.sqrt(1.4 ** 2 - 0.1 ** 2), 'down');
    playBots(g, 30 * 2);
    expect(player(g, 1).x).toBeLessThan(-6);
    expect(Math.abs(player(g, 1).y + 4.5)).toBeLessThan(2);
  });

  it('hunger sends a bot to eat only while there is an orange to eat', () => {
    const g = testGame({
      settings: { starvation: { enabled: true } },
      seats: [{ seat: 1, bot: { policy: 'cleaner', hungerBelow: 25 } }, { seat: 2, bot: { policy: 'idle' } }],
    });
    put(g, 1, 0, 0);
    put(g, 2, 9, -9);
    player(g, 1).health = 20;
    place(g, 'trash', 0, 6);
    expect(botInputs(g)).toEqual([{ seat: 1, kind: 'dir', dir: 'up', seq: 1 }]);
    place(g, 'orange', 0, -6);
    step(g);
    for (let i = 0; i < 5; i++) step(g);
    expect(botInputs(g)).toEqual([{ seat: 1, kind: 'dir', dir: 'down', seq: 2 }]);
  });

  it('does not count waiting out the countdown as being stuck', () => {
    const g = testGame({ seats: bots('test-goto'), settings: { rounds: { countdownSeconds: 2 } } });
    put(g, 1, -5, -2);
    const inputs = playBots(g, 59);
    expect(inputs.map((i) => i.kind === 'dir' && i.dir)).toEqual(['right']);
  });

  it('punishes through a punish input, only when punishment is on', () => {
    const on = testGame({ seats: bots('test-punisher', 'idle'), settings: { punishment: { enabled: true } } });
    expect(botInputs(on)).toEqual([{ seat: 1, kind: 'punish', seq: 1 }]);
    const off = testGame({ seats: bots('test-punisher', 'idle') });
    expect(botInputs(off)).toEqual([]);
  });

  it('stays quiet when out, in breaks and after the end', () => {
    const g = testGame({ seats: bots('test-press-up'), settings: { rounds: { durationSeconds: 1, count: 2, breakSeconds: 1 } } });
    playBots(g, 31);
    expect(g.phase).toBe('break');
    expect(botInputs(g)).toEqual([]);
  });
});

describe('policy helpers', () => {
  it('count items and find the nearest region', () => {
    const g = testGame({ seats: bots('idle') });
    place(g, 'trash', 0, 5);
    place(g, 'trash', 1, 5);
    const obs = observe(g, 1);
    expect([countItems(obs, 'trash'), countItems(obs, 'orange')]).toEqual([2, 0]);
    const river = nearestRegion(g.layout, 'river', { x: 0, y: 0 });
    expect(river.id).toBe('river');
    expect(regionCentre(river)).toEqual({ x: 0, y: 6.5 });
  });
});

describe('finding the way around inner walls', () => {
  const settings = expandSettings(QUIET);
  const fenced = loadMap('inner-walls');

  it('heads for the nearer gap in the fence instead of pushing into it', () => {
    const g = createGame(settings, fenced, bots('idle'), 1);
    const toRiver = (x: number) => navigate(g.world, g.layout, { x, y: 2.5, dir: null }, { x, y: 8 });
    expect([toRiver(5), toRiver(-5), toRiver(-10.5)]).toEqual(['right', 'left', 'up']);
  });

  // Each of these once held a bot in place for the rest of a simulated game.
  it('turns back toward the gap when going on leads into the corner under the fence', () => {
    const g = createGame(settings, fenced, bots('idle'), 1);
    expect(navigate(g.world, g.layout, { x: -23.76, y: 2.2, dir: 'left' }, { x: -26, y: 6 })).toBe('right');
  });

  it('leaves a bound it is pinned against instead of waiting for a turn the fence never allows', () => {
    const g = createGame(settings, fenced, bots('idle'), 1);
    expect(navigate(g.world, g.layout, { x: -27.45, y: 2, dir: 'left' }, { x: -26, y: 7 })).toBe('right');
  });

  it('does not swing back into the dead end under a rock on a tie', () => {
    const g = createGame(settings, fenced, bots('idle'), 1);
    expect(navigate(g.world, g.layout, { x: -15.87, y: -11.02, dir: 'down' }, { x: 0, y: 10 })).toBe('right');
  });

  it('heads round a rock when the point it wants is inside it', () => {
    const g = createGame(settings, fenced, bots('idle'), 1);
    expect(navigate(g.world, g.layout, { x: -14.78, y: -10.17, dir: null }, { x: -14.78, y: -6 })).toMatch(/^(left|right)$/);
  });

  it('a bot left with nothing but a queued turn into a rock gets going', () => {
    const g = createGame(settings, fenced, bots('test-goto-far-left'), 1); // heads for (-8, -4.5)
    put(g, 1, -14.78, -10.17);
    Object.assign(player(g, 1), { dir: null, queued: 'up' });
    playBots(g, 30 * 2);
    expect(player(g, 1).queued).toBeNull();
    expect(Math.abs(player(g, 1).x + 8) + Math.abs(player(g, 1).y + 4.5)).toBeLessThan(2);
  });

  it('steers straight on a map without inner walls', () => {
    const g = testGame();
    const from = { x: 0, y: 0, dir: null };
    expect(navigate(g.world, g.layout, from, { x: 3, y: 5 })).toBe(steer(g.world, from, { x: 3, y: 5 }));
  });

  it('gets a cleaner from the orchard round the fence to the trash behind it', () => {
    const g = createGame(settings, fenced, bots('cleaner'), 1);
    put(g, 1, 0, -2);
    place(g, 'trash', 0, 7);
    const { events } = run(g, 30 * 6, () => botInputs(g));
    expect(named(events, 'clean').map((e) => e.seat)).toEqual([1]);
  });
});

describe('steer', () => {
  it('goes along the longer axis and around a wall in the way', () => {
    const world = testGame({ map: { ...SMALL_MAP, walls: [{ xMin: -1, xMax: 1, yMin: 0.5, yMax: 1 }] } }).world;
    expect(steer(world, { x: 0, y: 0 }, { x: 5, y: 1 })).toBe('right');
    expect(steer(world, { x: 0, y: 0 }, { x: 1, y: -5 })).toBe('down');
    expect(steer(world, { x: 0, y: 0 }, { x: 0.5, y: 6 })).toBe('right');
    expect(steer(world, { x: 0, y: 0 }, { x: 0.1, y: 0.1 })).toBeNull();
  });
});
