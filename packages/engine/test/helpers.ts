import { createGame, expandSettings, parseMap, step } from '../src/index.js';
import type { Direction, GameEvent, GameState, Input, MapInput, PositionRow, SeatSpec, SettingsInput } from '../src/index.js';
import { placeItem } from '../src/items.js';
import { cellIndex, type ItemKind } from '../src/map/index.js';

/** A 19 x 19 field: orchard rows -9..0, bank 1..3, river rows 4..9, four fixed starts. */
export const SMALL_MAP: MapInput = {
  id: 'small',
  bounds: { xMin: -9.45, xMax: 9.45, yMin: -9.45, yMax: 9.45 },
  cells: { xMin: -9, xMax: 9, yMin: -9, yMax: 9 },
  orchards: [{ id: 'orchard', xMin: -9, xMax: 9, yMin: -9, yMax: 0 }],
  rivers: [{ id: 'river', xMin: -9, xMax: 9, yMin: 4, yMax: 9 }],
  starts: {
    mode: 'fixed',
    points: [
      [-5, -5],
      [5, -5],
      [-5, 5],
      [5, 5],
    ],
  },
};

/** Settings for rule tests: no countdown, nothing spawns on its own, starvation off. */
export const QUIET: SettingsInput = {
  id: 'quiet',
  rounds: { countdownSeconds: 0 },
  trash: { interval: { min: 10_000, max: 10_000 } },
  oranges: { interval: { min: 10_000, max: 10_000 } },
  starvation: { enabled: false },
};

export interface TestGameOptions {
  settings?: SettingsInput;
  map?: MapInput;
  seats?: SeatSpec[];
  seed?: number;
}

/** A game on the small map; settings are deep-merged over QUIET. */
export function testGame(options: TestGameOptions = {}): GameState {
  const settings = expandSettings(merge(QUIET, options.settings ?? {}) as SettingsInput);
  const seats = options.seats ?? [{ seat: 1, connected: true }, { seat: 2, connected: true }];
  return createGame(settings, parseMap(options.map ?? SMALL_MAP), seats, options.seed ?? 1, { gameId: 'test' });
}

export function merge(base: object, over: object): object {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(over)) {
    const prev = out[key];
    const bothObjects = [prev, value].every((v) => v && typeof v === 'object' && !Array.isArray(v));
    out[key] = bothObjects ? merge(prev as object, value as object) : value;
  }
  return out;
}

export function player(state: GameState, seat: number) {
  return state.players.find((p) => p.seat === seat)!;
}

/** Moves a player somewhere directly (test setup only). */
export function put(state: GameState, seat: number, x: number, y: number, dir: Direction | null = null): void {
  Object.assign(player(state, seat), { x, y, dir, queued: null });
}

/** Places an item; its event comes out of the next step. */
export function place(state: GameState, kind: ItemKind, x: number, y: number) {
  const cell = cellIndex(state.layout, x, y);
  if (cell < 0) throw new Error(`(${x}, ${y}) is not a cell`);
  return placeItem({ state, events: state.pending }, kind, cell);
}

let seq = 0;
export const press = (seat: number, dir: Direction): Input => ({ seat, kind: 'dir', dir, seq: ++seq });
export const punish = (seat: number): Input => ({ seat, kind: 'punish', seq: ++seq });

export interface Run {
  events: GameEvent[];
  positions: PositionRow[];
}

/** Steps `ticks` times; `inputs` go into the first step only unless a function is given. */
export function run(state: GameState, ticks: number, inputs: readonly Input[] | ((tick: number) => readonly Input[]) = []): Run {
  const out: Run = { events: [], positions: [] };
  for (let i = 0; i < ticks; i++) {
    const given = typeof inputs === 'function' ? inputs(i) : i === 0 ? inputs : [];
    const result = step(state, given);
    out.events.push(...result.events);
    out.positions.push(...result.positions);
  }
  return out;
}

export const named = (events: readonly GameEvent[], name: string) => events.filter((e) => e.event === name);
