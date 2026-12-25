// The demo scenes. Each one is directed once with the engine: a small script reacts to where the
// seeded game put things and presses keys, and the presses are recorded as the scene's timeline.
// Replaying the timeline with the same seed gives the same game, so the browser plays exactly
// what was checked here.
import {
  checkSettings,
  createGame,
  parseMap,
  steer,
  step,
  type Direction,
  type GameState,
  type Input,
  type ItemKind,
  type MapDef,
  type MapInput,
  type PlayerState,
  type SeatSpec,
  type Settings,
  type SettingsInput,
} from '@river/engine';
import { deepMerge } from '../merge.js';
import { checkDemo, recordStep, showTick, trashThatStopsGrowth, type DemoRun } from './demo-player.js';
import type { ConditionRules, DemoId, DemoPress, DemoScene, DemoShows } from './types.js';

type Press = Omit<DemoPress, 'tick'>;
/** Called before every step with the game as it is; returns the presses for that step. */
type Director = (state: GameState) => Press[];

interface SceneSpec {
  id: DemoId;
  shows: DemoShows;
  map: MapInput;
  settings: SettingsInput;
  seats: SeatSpec[];
  you: number | null;
  /** Makes a fresh director for each attempt. */
  director: () => Director;
  /** Give up on a seed when nothing was shown by then. */
  maxSeconds: number;
  /** Keep playing this long after the rule was shown, so its effect can be seen. */
  tailSeconds: number;
  /** A seed whose game shows the rule sooner than this is not used (for example an orange under the player). */
  minShowSeconds?: number;
}

export type DemoResult = { ok: true; scene: DemoScene } | { ok: false; problem: string };

/** Seeds tried, in order, until one gives a scene that shows its rule. */
const SEEDS = 40;
/** A pause at the start, so the viewer sees the scene before anything moves. */
const LEAD_IN_SECONDS = 0.4;
const NEVER = { min: 100_000, max: 100_000 };

// ---------------------------------------------------------------- the scenes

export function makeDemo(id: DemoId, condition: ConditionRules): DemoResult {
  const spec = SCENES[id](condition.settings);
  if (typeof spec === 'string') return { ok: false, problem: spec };
  return record(spec, condition);
}

const SCENES: Record<DemoId, (s: Settings) => SceneSpec | string> = {
  moving: () => ({
    id: 'moving',
    shows: 'turns',
    map: demoMap('moving', [[-4.5, -2.5]]),
    settings: quiet('moving', 1),
    seats: people(1),
    you: 1,
    // Right to the edge, then up and a change of mind to the left, then down to the edge.
    director: () =>
      route(1, [
        { key: 'right', after: 'lead_in' },
        { key: 'up', after: 'stopped' },
        { key: 'left', after: 'travelled', units: 3 },
        { key: 'down', after: 'travelled', units: 4 },
      ]),
    maxSeconds: 10,
    tailSeconds: 1,
  }),

  eating: () => ({
    id: 'eating',
    shows: 'eat',
    map: demoMap('eating', [[-5, -2.5]]),
    settings: quiet('eating', 1, { oranges: { initial: 1 } }),
    seats: people(1),
    you: 1,
    director: () => collect(1, 'orange', LEAD_IN_SECONDS),
    maxSeconds: 6,
    tailSeconds: 1,
    minShowSeconds: 0.7,
  }),

  cleaning: () => ({
    id: 'cleaning',
    shows: 'clean',
    map: demoMap('cleaning', [[-5, 0.5]]),
    settings: quiet('cleaning', 1, { trash: { initial: 1 } }),
    seats: people(1),
    you: 1,
    director: () => collect(1, 'trash', LEAD_IN_SECONDS),
    maxSeconds: 6,
    tailSeconds: 1,
    minShowSeconds: 0.7,
  }),

  growth: (s) => {
    const needed = trashThatStopsGrowth(s);
    if (needed === null) return 'oranges grow whatever the trash in this condition';
    if (needed > MAX_DEMO_TRASH) return `the river would need ${needed} pieces of trash, more than a demo can show`;
    // Trash comes fast enough to stop the oranges after about 2.5 seconds, but not before a few have grown.
    const gap = Math.min(0.9, Math.max(0.15, 2.5 / needed));
    return {
      id: 'growth',
      shows: 'growth_stops',
      map: demoMap('growth', [[0, 0.5]], Math.max(3, Math.ceil((needed + 6) / DEMO_COLUMNS))),
      settings: quiet('growth', 1, {
        trash: { interval: { min: gap, max: gap * 1.15 } },
        oranges: { interval: { min: 0.3, max: 0.4 } },
      }),
      seats: people(1),
      you: 1,
      director: () => () => [],
      maxSeconds: 3 + needed * gap * 1.15,
      tailSeconds: 2.5,
    };
  },

  blocking: (s) => {
    const r = s.sizes.playerRadius;
    // Four units of open ground between the two players.
    const other: [number, number] = [-5 + 2 * r + 4, -2.5];
    if (!s.movement.playersBlock) {
      return {
        id: 'blocking',
        shows: 'passes',
        map: demoMap('blocking', [[-5, -2.5], other]),
        settings: quiet('blocking', 2),
        seats: people(2),
        you: 1,
        director: () => route(1, [{ key: 'right', after: 'lead_in' }]),
        maxSeconds: 4,
        tailSeconds: 0.8,
      };
    }
    return {
      id: 'blocking',
      shows: 'blocked',
      map: demoMap('blocking', [[-5, -2.5], other]),
      settings: quiet('blocking', 2),
      seats: people(2),
      you: 1,
      // You walk into the other player and wait; then they step aside and you walk on.
      director: () => {
        const mine = route(1, [{ key: 'right', after: 'lead_in' }]);
        const theirs = route(2, [{ key: 'up', after: 'held_up', seat: 1, seconds: 0.7 }]);
        return (state) => [...mine(state), ...theirs(state)];
      },
      maxSeconds: 6,
      tailSeconds: 1,
    };
  },

  health: (s) => {
    const { maxHealth, lossPerSecond } = s.starvation;
    // Start low enough that the bar visibly falls and an orange visibly refills it.
    const startHealth = Math.min(maxHealth, Math.max(4 * lossPerSecond, 0.4 * maxHealth));
    return {
      id: 'health',
      shows: 'refill',
      map: demoMap('health', [[-5, -2.5]]),
      settings: quiet('health', 1, { starvation: { enabled: true, startHealth }, oranges: { initial: 1 } }),
      seats: people(1),
      you: 1,
      director: () => collect(1, 'orange', 1.5),
      maxSeconds: 8,
      tailSeconds: 1.5,
      minShowSeconds: 1.5,
    };
  },

  out: (s) => {
    const { maxHealth, lossPerSecond } = s.starvation;
    const startHealth = Math.min(maxHealth, 3 * lossPerSecond);
    return {
      id: 'out',
      shows: 'out',
      map: demoMap('out', [[-5, -2.5], [5, -2.5]]),
      settings: quiet('out', 2, { starvation: { enabled: true, startHealth }, oranges: { initial: 1 } }),
      seats: people(2),
      you: 1,
      // The other player reaches the orange and plays on; you do not, and run out of health.
      director: () => collect(2, 'orange', 0.2),
      maxSeconds: 6,
      tailSeconds: 1.5,
    };
  },

  punishment: (s) => {
    const p = s.punishment;
    const r = s.sizes.playerRadius;
    const leader = p.who === 'leader';
    const punisher = leader ? p.leaderSeat : 1;
    const target = punisher === 1 ? 2 : 1;
    const seats = Math.max(punisher, target);
    // The target walks past the punisher close enough to be in range but, when players block,
    // not so close that they bump into each other.
    const gap = s.movement.playersBlock ? Math.max(2 * r + 0.05, Math.min(p.range * 0.6, 2.5)) : Math.min(p.range * 0.5, 2.5);
    if (gap >= p.range) return `the range (${p.range}) is too short to reach another player who is not touching`;
    const starts: [number, number][] = Array.from({ length: seats }, (_, i) => [-5 + 3 * i, 3]);
    starts[punisher - 1] = [1, -3.5];
    starts[target - 1] = [-5.5, -3.5 + gap];
    const usesHealth = p.cost.health > 0 || p.effect.health > 0;
    return {
      id: 'punishment',
      shows: 'punish',
      map: demoMap('punishment', starts),
      settings: quiet('punishment', seats, {
        // The condition's own cost and effect, which quiet() sets aside for the other scenes.
        punishment: { enabled: true, cost: p.cost, effect: p.effect },
        ...(usesHealth ? { starvation: { enabled: true } } : {}),
      }),
      seats: people(seats),
      you: leader ? null : 1,
      director: () => {
        const walk = route(target, [{ key: 'right', after: 'start' }]);
        let pressed = false;
        return (state) => {
          const presses = walk(state);
          const [a, b] = [seatOf(state, punisher), seatOf(state, target)];
          const inRange = Math.hypot(a.x - b.x, a.y - b.y) <= p.range - 0.05 && b.x <= a.x;
          if (!pressed && inRange && state.tick >= ticks(state, LEAD_IN_SECONDS)) {
            pressed = true;
            presses.push({ seat: punisher, key: 'punish' });
          }
          return presses;
        };
      },
      maxSeconds: 6 + p.effect.freezeSeconds,
      tailSeconds: p.effect.freezeSeconds > 0 ? 0.8 : 1.5,
    };
  },
};

// ---------------------------------------------------------------- recording

function record(spec: SceneSpec, condition: ConditionRules): DemoResult {
  const checked = checkSettings(deepMerge(condition.settings as SettingsInput, spec.settings));
  if (!checked.ok) return { ok: false, problem: `its settings do not fit this condition (${checked.problems.join('; ')})` };
  const settings = checked.value;
  const map = parseMap(spec.map);
  const second = settings.tickRate;
  const maxTicks = Math.round(spec.maxSeconds * second);
  const tailTicks = Math.round(spec.tailSeconds * second);
  const minShow = Math.round((spec.minShowSeconds ?? 0) * second);

  for (let seed = 1; seed <= SEEDS; seed++) {
    const scene = direct(spec, settings, map, seed, { maxTicks, tailTicks });
    if (!scene || scene.loopTicks - tailTicks < minShow) continue;
    if (checkDemo(scene, condition.settings).ok) return { ok: true, scene };
  }
  return { ok: false, problem: `no game showed ${DESCRIPTIONS[spec.shows]} within ${spec.maxSeconds} seconds` };
}

/**
 * Plays one seeded game with the scene's director until the rule has been shown and its tail has
 * played, and returns the scene with the presses made. Null if the rule was not shown in time.
 */
function direct(spec: SceneSpec, settings: Settings, map: MapDef, seed: number, limits: { maxTicks: number; tailTicks: number }): DemoScene | null {
  const scene: DemoScene = { ...sceneData(spec), seed, timeline: [], loopTicks: 0 };
  const state = createGame(settings, map, spec.seats, seed, { gameId: `demo-${spec.id}` });
  const director = spec.director();
  const seqs = new Map<number, number>();
  const run: DemoRun = { events: [], frames: [] };
  let shown: number | null = null;
  while (shown === null ? state.tick < limits.maxTicks : state.tick < shown + limits.tailTicks) {
    const presses = director(state).map((press) => ({ ...press, tick: state.tick }));
    scene.timeline.push(...presses);
    recordStep(run, state, step(state, presses.map((press) => toInput(press, seqs))).events);
    shown ??= showTick(scene, settings, run);
  }
  if (shown === null) return null;
  return { ...scene, loopTicks: state.tick };
}

function sceneData(spec: SceneSpec): Omit<DemoScene, 'seed' | 'timeline' | 'loopTicks'> {
  const { id, shows, map, settings, seats, you } = spec;
  return { id, shows, map, settings, seats, you };
}

function toInput(press: DemoPress, seqs: Map<number, number>): Input {
  const seq = (seqs.get(press.seat) ?? 0) + 1;
  seqs.set(press.seat, seq);
  return press.key === 'punish' ? { seat: press.seat, kind: 'punish', seq } : { seat: press.seat, kind: 'dir', dir: press.key, seq };
}

const DESCRIPTIONS: Record<DemoShows, string> = {
  turns: 'a character moving in all four directions',
  eat: 'an orange being eaten',
  clean: 'trash being removed',
  growth_stops: 'oranges stopping because of the trash',
  blocked: 'one player blocking another',
  passes: 'one player walking through another',
  refill: 'health being refilled by an orange',
  out: 'a player running out of health while another plays on',
  punish: 'a punishment reaching its target',
};

// ---------------------------------------------------------------- directors

/** One key press of a route, and when to make it. */
type Leg = { key: Direction } & (
  | { after: 'start' }
  | { after: 'lead_in' }
  /** Once this seat has stood still for a moment (against an edge or a player). */
  | { after: 'stopped' }
  /** Once this seat has moved this far since its last press. */
  | { after: 'travelled'; units: number }
  /** Once another seat has been held up (moving but standing still) for this long. */
  | { after: 'held_up'; seat: number; seconds: number }
);

/** Presses keys for one seat, one leg after another. */
function route(seat: number, legs: readonly Leg[]): Director {
  let next = 0;
  let travelled = 0;
  let stillTicks = 0;
  let heldTicks = 0;
  let last: { x: number; y: number } | null = null;
  let otherLast: { x: number; y: number } | null = null;
  return (state) => {
    const me = seatOf(state, seat);
    const moved = last ? Math.abs(me.x - last.x) + Math.abs(me.y - last.y) : 0;
    travelled += moved;
    stillTicks = last && moved === 0 ? stillTicks + 1 : 0;
    last = { x: me.x, y: me.y };
    const leg = legs[next];
    if (!leg) return [];
    if (leg.after === 'held_up') {
      const other = seatOf(state, leg.seat);
      const held = otherLast !== null && other.dir !== null && other.x === otherLast.x && other.y === otherLast.y;
      heldTicks = held ? heldTicks + 1 : 0;
      otherLast = { x: other.x, y: other.y };
    }
    if (!due(state, leg, { travelled, stillTicks, heldTicks })) return [];
    next++;
    travelled = 0;
    return [{ seat, key: leg.key }];
  };
}

function due(state: GameState, leg: Leg, seen: { travelled: number; stillTicks: number; heldTicks: number }): boolean {
  switch (leg.after) {
    case 'start':
      return true;
    case 'lead_in':
      return state.tick >= ticks(state, LEAD_IN_SECONDS);
    case 'stopped':
      return seen.stillTicks >= ticks(state, 0.3);
    case 'travelled':
      return seen.travelled >= leg.units;
    case 'held_up':
      return seen.heldTicks >= ticks(state, leg.seconds);
  }
}

/** Walks one seat to the nearest item of a kind, starting after `waitSeconds`. */
function collect(seat: number, kind: ItemKind, waitSeconds: number): Director {
  return (state) => {
    if (state.tick < ticks(state, waitSeconds)) return [];
    const me = seatOf(state, seat);
    let best: { x: number; y: number } | null = null;
    for (const item of state.items) {
      if (item.kind !== kind) continue;
      if (!best || Math.abs(item.x - me.x) + Math.abs(item.y - me.y) < Math.abs(best.x - me.x) + Math.abs(best.y - me.y)) best = item;
    }
    if (!best || !me.onField) return [];
    const dir = steer(state.world, me, best);
    return dir && dir !== (me.queued ?? me.dir) ? [{ seat, key: dir }] : [];
  };
}

function seatOf(state: GameState, seat: number): PlayerState {
  return state.players.find((p) => p.seat === seat)!;
}

function ticks(state: GameState, seconds: number): number {
  return Math.round(seconds * state.timing.second);
}

// ---------------------------------------------------------------- the stage

/** Demo fields are 13 cells wide: orchard rows -4..-1, bank rows 0..1, river from row 2 up. */
export const DEMO_COLUMNS = 13;
const MAX_DEMO_TRASH = 120;

function demoMap(id: DemoId, starts: [number, number][], riverRows = 3): MapInput {
  const top = 1 + riverRows;
  return {
    id: `demo-${id}`,
    name: 'Demo',
    bounds: { xMin: -6.45, xMax: 6.45, yMin: -4.45, yMax: top + 0.45 },
    cells: { xMin: -6, xMax: 6, yMin: -4, yMax: top },
    orchards: [{ id: 'orchard', xMin: -6, xMax: 6, yMin: -4, yMax: -1 }],
    rivers: [{ id: 'river', xMin: -6, xMax: 6, yMin: 2, yMax: top }],
    walls: [],
    starts: { mode: 'fixed', points: starts },
  };
}

function people(count: number): SeatSpec[] {
  return Array.from({ length: count }, (_, i) => ({ seat: i + 1, connected: true }));
}

/**
 * The changes every scene makes to the condition: one short round with no countdown, nothing
 * spawning unless the scene asks, no bots, and only the rules the scene is about.
 */
function quiet(id: DemoId, seats: number, extra: SettingsInput = {}): SettingsInput {
  const base: SettingsInput = {
    id: `demo-${id}`,
    label: '',
    map: `demo-${id}`,
    group: { size: seats, min: seats },
    rounds: { count: 1, durationSeconds: 600, countdownSeconds: 0, breakSeconds: 0 },
    trash: { interval: NEVER, initial: 0 },
    oranges: { interval: NEVER, initial: 0 },
    starvation: { enabled: false },
    punishment: { enabled: false, cost: { points: 0, health: 0 }, effect: { points: 0, health: 0 } },
    bots: { seats: [] },
    seed: null,
  };
  return deepMerge(base, extra);
}
