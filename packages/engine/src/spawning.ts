// Spawning as in CleanUpGameManager.cs (SPEC 4.2): wait a uniform interval, then spawn; repeat.
// Positions are whole-number cells drawn uniformly from the free cells of the kind's regions,
// so a region is picked with chance proportional to its free cells.
import { placeItem } from './items.js';
import { random, randomInt, STREAMS, uniform } from './rng.js';
import { emit, type TickContext } from './rules.js';
import type { GameState } from './types.js';

export type SpawnKind = 'trash' | 'oranges';

function intervalTicks(state: GameState, kind: SpawnKind): number {
  const { min, max } = state.settings[kind].interval;
  return Math.max(1, Math.round(uniform(state.rng[STREAMS[kind]]!, min, max) * state.timing.second));
}

/** Round setup: the `initial` items, then the first wait of each kind. */
export function startSpawning(ctx: TickContext): void {
  const { state } = ctx;
  for (const kind of ['trash', 'oranges'] as const) {
    for (let i = 0; i < state.settings[kind].initial; i++) spawnOne(ctx, kind, false);
    state.spawnAt[kind] = state.timing.countdown + intervalTicks(state, kind);
  }
}

/** Step 6: trash, then oranges. A skipped spawn still uses up its interval. */
export function spawnDue(ctx: TickContext): void {
  const { state } = ctx;
  for (const kind of ['trash', 'oranges'] as const) {
    if (state.tick !== state.spawnAt[kind]) continue;
    for (let i = 0; i < state.settings[kind].perSpawn; i++) spawnOne(ctx, kind, true);
    state.spawnAt[kind] = state.tick + intervalTicks(state, kind);
  }
}

function spawnOne(ctx: TickContext, kind: SpawnKind, applyGrowthRule: boolean): void {
  const { state } = ctx;
  const { layout, cells } = state;
  const item = kind === 'trash' ? 'trash' : 'orange';
  const rng = state.rng[STREAMS[kind]]!;
  const regions = kind === 'trash' ? layout.rivers : layout.orchards;
  const avoidOverlap = state.settings.spawn.avoidOverlap;
  const choices = (r: number) => (avoidOverlap ? cells.free[r]! : layout.regions[r]!.cells);

  let total = 0;
  for (const r of regions) total += choices(r).length;
  if (total === 0) {
    emit(ctx, 'spawn_skipped', null, { value: 'no_free_cell', extra: { kind: item } });
    return;
  }

  // One draw picks both the region (weighted by its free cells) and the cell within it.
  let k = randomInt(rng, total);
  let region = regions[0]!;
  for (const r of regions) {
    const n = choices(r).length;
    if (k < n) {
      region = r;
      break;
    }
    k -= n;
  }

  if (applyGrowthRule && kind === 'oranges') {
    const trash = countedTrash(state, region);
    if (!growthAllows(state, trash, rng)) {
      emit(ctx, 'spawn_skipped', null, { value: 'growth_rule', extra: { kind: item, region: layout.regions[region]!.id, trash } });
      return;
    }
  }
  placeItem(ctx, item, choices(region)[k]!);
}

/** The trash an orchard's growth rule counts: what lies in the rivers that feed it. */
export function countedTrash(state: GameState, orchard: number): number {
  let trash = 0;
  for (const river of state.layout.regions[orchard]!.feeds) trash += state.cells.held[river]!;
  return trash;
}

function growthAllows(state: GameState, trash: number, rng: number[]): boolean {
  const growth = state.settings.oranges.growth;
  switch (growth.mode) {
    case 'always':
      return true;
    case 'limit':
      return trash <= growth.maxTrash;
    case 'linear': {
      const chance = Math.min(1, Math.max(0, (growth.zeroAtTrash - trash) / (growth.zeroAtTrash - growth.fullAtTrash)));
      return random(rng) < chance;
    }
  }
}
