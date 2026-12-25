// Plays a demo scene through the engine. The browser uses createDemoGame and demoInputs to draw a
// scene; tests and the study check use playDemo and checkDemo to make sure it shows its rule.
import {
  createGame,
  expandSettings,
  parseMap,
  step,
  type Direction,
  type GameEvent,
  type GameState,
  type Input,
  type Settings,
  type SettingsInput,
} from '@river/engine';
import { deepMerge } from '../merge.js';
import type { DemoScene } from './types.js';

/** The rules a scene plays by: the condition's settings with the scene's changes. */
export function demoSettings(scene: DemoScene, condition: Settings): Settings {
  return expandSettings(deepMerge(condition as SettingsInput, scene.settings));
}

/** A fresh game for the scene. Call again to loop after `scene.loopTicks` ticks. */
export function createDemoGame(scene: DemoScene, condition: Settings): GameState {
  return createGame(demoSettings(scene, condition), parseMap(scene.map), scene.seats, scene.seed, { gameId: `demo-${scene.id}` });
}

/** The inputs to pass to step() when the demo game's tick is `tick`. */
export function demoInputs(scene: DemoScene, tick: number): Input[] {
  const inputs: Input[] = [];
  const seqs = new Map<number, number>();
  for (const press of scene.timeline) {
    if (press.tick > tick) break;
    const seq = (seqs.get(press.seat) ?? 0) + 1;
    seqs.set(press.seat, seq);
    if (press.tick < tick) continue;
    inputs.push(press.key === 'punish' ? { seat: press.seat, kind: 'punish', seq } : { seat: press.seat, kind: 'dir', dir: press.key, seq });
  }
  return inputs;
}

export interface DemoBody {
  seat: number;
  x: number;
  y: number;
  dir: Direction | null;
  alive: boolean;
  onField: boolean;
}

/** Where everyone was after one step. */
export interface DemoFrame {
  tick: number;
  players: DemoBody[];
}

export interface DemoRun {
  events: GameEvent[];
  frames: DemoFrame[];
}

/** Adds one step's events and positions to a run. */
export function recordStep(run: DemoRun, state: GameState, events: readonly GameEvent[]): void {
  run.events.push(...events);
  run.frames.push({
    tick: state.tick,
    players: state.players.map(({ seat, x, y, dir, alive, onField }) => ({ seat, x, y, dir, alive, onField })),
  });
}

/** Plays one loop of a scene headlessly. */
export function playDemo(scene: DemoScene, condition: Settings): DemoRun {
  const state = createDemoGame(scene, condition);
  const run: DemoRun = { events: [], frames: [] };
  for (let i = 0; i < scene.loopTicks; i++) recordStep(run, state, step(state, demoInputs(scene, state.tick)).events);
  return run;
}

export interface DemoCheck {
  ok: boolean;
  /** The tick at which the scene shows its rule, or null if it never does. */
  tick: number | null;
}

/** Plays a scene and says whether it shows what it is meant to within one loop. */
export function checkDemo(scene: DemoScene, condition: Settings): DemoCheck {
  const tick = showTick(scene, demoSettings(scene, condition), playDemo(scene, condition));
  return { ok: tick !== null, tick };
}

/** The pieces of trash at which no new oranges grow at all. */
export function trashThatStopsGrowth(settings: Settings): number | null {
  const growth = settings.oranges.growth;
  if (growth.mode === 'limit') return growth.maxTrash + 1;
  if (growth.mode === 'linear') return Math.ceil(growth.zeroAtTrash);
  return null;
}

/** The first tick at which a run shows what its scene is meant to show, or null. */
export function showTick(scene: DemoScene, settings: Settings, run: DemoRun): number | null {
  const by = (seat: number | null) => (e: GameEvent) => seat === null || e.seat === seat;
  const first = (test: (e: GameEvent) => boolean) => run.events.find(test)?.tick ?? null;

  switch (scene.shows) {
    case 'eat':
    case 'clean':
      return first((e) => e.event === scene.shows && by(scene.you)(e));

    case 'punish': {
      const punish = run.events.find((e) => e.event === 'punish');
      if (!punish) return null;
      if (settings.punishment.effect.freezeSeconds <= 0) return punish.tick;
      return first((e) => e.event === 'freeze_end' && e.tick > punish.tick);
    }

    case 'out': {
      const death = run.events.find((e) => e.event === 'death');
      const last = run.frames[run.frames.length - 1];
      const othersAlive = last?.players.every((p) => p.seat === scene.you || p.alive) ?? false;
      return death && death.seat === scene.you && othersAlive ? death.tick : null;
    }

    case 'refill': {
      let health = settings.starvation.startHealth;
      for (const e of run.events) {
        if (e.event !== 'health' || e.seat !== scene.you) continue;
        if (Number(e.value) > health) return e.tick;
        health = Number(e.value);
      }
      return null;
    }

    case 'growth_stops': {
      const needed = trashThatStopsGrowth(settings);
      if (needed === null) return null;
      const grew = first((e) => e.event === 'orange_appears' && e.tick > 0);
      const stopped = first(
        (e) => e.event === 'spawn_skipped' && e.value === 'growth_rule' && Number(e.extra?.trash) >= needed,
      );
      return grew !== null && stopped !== null && grew < stopped ? stopped : null;
    }

    case 'turns':
      return turnsTick(run, scene.you);

    case 'blocked':
      return blockedTick(run, scene.you, settings.sizes.playerRadius);

    case 'passes': {
      const r = settings.sizes.playerRadius;
      const frame = run.frames.find((f) => {
        const me = f.players.find((p) => p.seat === scene.you);
        return me && f.players.some((o) => o !== me && o.onField && Math.hypot(o.x - me.x, o.y - me.y) < r);
      });
      return frame?.tick ?? null;
    }
  }
}

/** Distance a character must travel each way for the moving scene to count. */
const TRAVEL = 2;

function turnsTick(run: DemoRun, seat: number | null): number | null {
  const travelled = { up: 0, down: 0, left: 0, right: 0 };
  let previous: DemoBody | undefined;
  for (const frame of run.frames) {
    const me = frame.players.find((p) => p.seat === seat);
    if (!me) return null;
    if (previous) {
      const dx = me.x - previous.x;
      const dy = me.y - previous.y;
      travelled[dx > 0 ? 'right' : 'left'] += Math.abs(dx);
      travelled[dy > 0 ? 'up' : 'down'] += Math.abs(dy);
    }
    previous = me;
    if (Object.values(travelled).every((d) => d >= TRAVEL)) return frame.tick;
  }
  return null;
}

/** Frames a blocked character must stand still against another before the scene counts it. */
const BLOCKED_FRAMES = 8;

function blockedTick(run: DemoRun, seat: number | null, radius: number): number | null {
  const me = (f: DemoFrame) => f.players.find((p) => p.seat === seat)!;
  const touching = (f: DemoFrame) =>
    f.players.some((o) => o.seat !== seat && o.onField && Math.hypot(o.x - me(f).x, o.y - me(f).y) <= 2 * radius + 0.02);
  let still = 0;
  let blocked = false;
  for (let i = 1; i < run.frames.length; i++) {
    const [before, now] = [me(run.frames[i - 1]!), me(run.frames[i]!)];
    if (before.x !== now.x || before.y !== now.y) {
      if (blocked) return run.frames[i]!.tick;
      still = 0;
    } else if (now.dir !== null && touching(run.frames[i]!) && ++still >= BLOCKED_FRAMES) {
      blocked = true;
    }
  }
  return null;
}
