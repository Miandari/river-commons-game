import { step, type GameEvent, type Settings, type SettingsInput } from '@river/engine';
import { describe, expect, it } from 'vitest';
import {
  buildInstructions,
  checkDemo,
  createDemoGame,
  demoInputs,
  demoSettings,
  playDemo,
  type ConditionRules,
  type DemoId,
  type DemoScene,
} from '../src/index.js';
import { condition, shipped, SHIPPED_CONDITIONS } from './helpers.js';

const scenes = (rules: ConditionRules) => {
  const made = buildInstructions(rules);
  return { warnings: made.warnings, scenes: new Map(made.pages.flatMap((p) => (p.demo ? [[p.demo.id, p.demo] as const] : []))) };
};

/** The event each scene is there to show, checked straight from the engine's events. */
const SHOWN: Record<DemoId, (events: GameEvent[], scene: DemoScene, s: Settings) => boolean> = {
  moving: (events, scene) => new Set(events.filter((e) => e.event === 'move' && e.seat === scene.you).map((e) => e.value)).size === 4,
  eating: (events, scene) => events.some((e) => e.event === 'eat' && e.seat === scene.you),
  cleaning: (events, scene) => events.some((e) => e.event === 'clean' && e.seat === scene.you),
  growth: (events) =>
    events.some((e) => e.event === 'orange_appears' && e.tick > 0) && events.some((e) => e.event === 'spawn_skipped' && e.value === 'growth_rule'),
  blocking: (events, scene) => events.some((e) => e.event === 'move' && e.seat === scene.you),
  health: (events, scene, s) => {
    const health = events.filter((e) => e.event === 'health' && e.seat === scene.you).map((e) => Number(e.value));
    return health.some((h, i) => h > (i === 0 ? s.starvation.startHealth : health[i - 1]!));
  },
  out: (events, scene) => events.some((e) => e.event === 'death' && e.seat === scene.you) && !events.some((e) => e.event === 'death' && e.seat !== scene.you),
  punishment: (events) => events.some((e) => e.event === 'punish'),
};

function expectEveryScene(rules: ConditionRules, expected: DemoId[]) {
  const made = scenes(rules);
  expect(made.warnings).toEqual([]);
  expect([...made.scenes.keys()].sort()).toEqual([...expected].sort());
  for (const scene of made.scenes.values()) {
    const run = playDemo(scene, rules.settings);
    expect(SHOWN[scene.id](run.events, scene, demoSettings(scene, rules.settings)), scene.id).toBe(true);
    expect(checkDemo(scene, rules.settings), scene.id).toMatchObject({ ok: true });
  }
}

const ALL: DemoId[] = ['moving', 'eating', 'cleaning', 'growth', 'blocking', 'health', 'out', 'punishment'];
const without = (...ids: DemoId[]) => ALL.filter((id) => !ids.includes(id));

describe('demo scenes', () => {
  it.each(SHIPPED_CONDITIONS)('show their rule within one loop in %s', (id) => {
    const rules = shipped(id);
    const s = rules.settings;
    expectEveryScene(rules, without(...(s.starvation.enabled ? [] : (['health', 'out'] as const)), ...(s.punishment.enabled ? [] : (['punishment'] as const))));
  });

  const VARIANTS: [string, SettingsInput, DemoId[]][] = [
    ['players walk through each other', { movement: { playersBlock: false } }, without('punishment')],
    ['linear growth', { oranges: { growth: { mode: 'linear', fullAtTrash: 0, zeroAtTrash: 20 } } }, without('punishment')],
    ['a river that must stay clean', { oranges: { growth: { mode: 'limit', maxTrash: 0 } } }, without('punishment')],
    ['many pieces of trash allowed', { oranges: { growth: { mode: 'limit', maxTrash: 40 } } }, without('punishment')],
    ['oranges that add health', { starvation: { onOrange: { mode: 'add', amount: 10 }, startHealth: 20, maxHealth: 40 } }, without('punishment')],
    ['fast health loss', { starvation: { lossPerSecond: 5 } }, without('punishment')],
    ['fast players at 60 ticks a second', { tickRate: 60, movement: { speed: 16 } }, without('punishment')],
    ['big players', { sizes: { playerRadius: 1.2 } }, without('punishment')],
    ['a leader on seat 3', { group: { size: 4, min: 3 }, punishment: { enabled: true, who: 'leader', leaderSeat: 3 } }, ALL],
    ['punishment by points and health', { punishment: { enabled: true, cost: { points: 1 }, effect: { points: 3, health: 5, freezeSeconds: 0 } } }, ALL],
    ['a long reach', { punishment: { enabled: true, range: 12 } }, ALL],
    ['a short reach without blocking', { movement: { playersBlock: false }, punishment: { enabled: true, range: 1 } }, ALL],
    ['oranges grow whatever the trash', { oranges: { growth: { mode: 'always' } } }, without('growth', 'punishment')],
  ];
  it.each(VARIANTS)('show their rule with %s', (_name, changes, expected) => {
    expectEveryScene(condition(changes), expected);
  });

  it('show the leader pressing, without a "You" in the scene', () => {
    const rules = condition({ group: { size: 4, min: 3 }, punishment: { enabled: true, who: 'leader', leaderSeat: 3 } });
    const scene = scenes(rules).scenes.get('punishment')!;
    expect(scene.you).toBeNull();
    expect(scene.seats.map((s) => s.seat)).toEqual([1, 2, 3]);
    expect(playDemo(scene, rules.settings).events.find((e) => e.event === 'punish')?.seat).toBe(3);
  });

  it('show a freeze to its end', () => {
    const rules = shipped('punishment-freeze');
    const run = playDemo(scenes(rules).scenes.get('punishment')!, rules.settings);
    const punish = run.events.find((e) => e.event === 'punish')!;
    const thaw = run.events.find((e) => e.event === 'freeze_end')!;
    expect((thaw.tick - punish.tick) / rules.settings.tickRate).toBeCloseTo(3, 1);
  });

  it('are left out, with a warning, when the condition makes them impossible', () => {
    const made = scenes(condition({ punishment: { enabled: true, range: 1 } }));
    expect(made.scenes.has('punishment')).toBe(false);
    expect(made.warnings).toEqual(['The "punishment" page has no demo: the range (1) is too short to reach another player who is not touching.']);
  });

  it('are plain data that plays the same after a trip through JSON', () => {
    for (const id of SHIPPED_CONDITIONS) {
      const rules = shipped(id);
      for (const scene of scenes(rules).scenes.values()) {
        const copy = JSON.parse(JSON.stringify(scene)) as DemoScene;
        expect(copy).toEqual(scene);
        expect(playDemo(copy, rules.settings)).toEqual(playDemo(scene, rules.settings));
      }
    }
  });

  it('have their presses in order and inside the loop', () => {
    for (const scene of scenes(shipped('punishment-points')).scenes.values()) {
      const ticks = scene.timeline.map((p) => p.tick);
      expect(ticks).toEqual([...ticks].sort((a, b) => a - b));
      expect(ticks.every((t) => t >= 0 && t < scene.loopTicks)).toBe(true);
      expect(scene.loopTicks).toBeLessThanOrEqual(12 * 30);
    }
  });

  it('loop the same way every time, as the browser plays them', () => {
    const rules = shipped('starvation-2024');
    const scene = scenes(rules).scenes.get('eating')!;
    const loops: GameEvent[][] = [];
    for (let loop = 0; loop < 3; loop++) {
      const state = createDemoGame(scene, rules.settings);
      const events: GameEvent[] = [];
      while (state.tick < scene.loopTicks) events.push(...step(state, demoInputs(scene, state.tick)).events);
      loops.push(events);
    }
    expect(loops[1]).toEqual(loops[0]);
    expect(loops[2]).toEqual(loops[0]);
  });

  it('give each seat its own increasing press numbers', () => {
    const scene = { timeline: [{ tick: 2, seat: 1, key: 'up' }, { tick: 5, seat: 2, key: 'left' }, { tick: 5, seat: 1, key: 'punish' }] } as DemoScene;
    expect(demoInputs(scene, 0)).toEqual([]);
    expect(demoInputs(scene, 2)).toEqual([{ seat: 1, kind: 'dir', dir: 'up', seq: 1 }]);
    expect(demoInputs(scene, 5)).toEqual([
      { seat: 2, kind: 'dir', dir: 'left', seq: 1 },
      { seat: 1, kind: 'punish', seq: 2 },
    ]);
  });

  it('keep the condition rules they show and change only timing and spawning', () => {
    const rules = condition({ points: { orange: 3 }, oranges: { growth: { mode: 'limit', maxTrash: 2 } } });
    const growth = scenes(rules).scenes.get('growth')!;
    const s = demoSettings(growth, rules.settings);
    expect(s.points.orange).toBe(3);
    expect(s.oranges.growth).toEqual({ mode: 'limit', maxTrash: 2 });
    expect(s.rounds.countdownSeconds).toBe(0);
    expect(s.bots.seats).toEqual([]);
  });

  it('are quick to make', () => {
    const started = performance.now();
    for (const id of SHIPPED_CONDITIONS) buildInstructions(shipped(id));
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
