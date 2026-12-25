// The modules a game may use, and the calls the core makes into them. To add a module, write it
// against EngineModule and add it to MODULES; the core does not change.
// The dispatchers loop over MODULES directly so a tick allocates nothing here.
import type { TickContext } from '../rules.js';
import type { GameState, Item, PlayerState, PressInput } from '../types.js';
import { punishment } from './punishment.js';
import { starvation } from './starvation.js';
import type { EngineModule } from './types.js';

export type { EngineModule } from './types.js';
export type { PunishmentPrivateFields } from './punishment.js';

/** In the order their hooks run within each step of a tick. */
export const MODULES: readonly EngineModule[] = [starvation, punishment];

export function initModules(state: GameState): void {
  for (const module of MODULES) {
    if (module.enabled(state.settings)) state.modules[module.id] = module.init(state);
  }
}

export function roundStartHooks(ctx: TickContext): void {
  for (const m of MODULES) {
    const data = ctx.state.modules[m.id];
    if (data !== undefined) m.onRoundStart?.(ctx, data);
  }
}

export function roundEndHooks(ctx: TickContext): void {
  for (const m of MODULES) {
    const data = ctx.state.modules[m.id];
    if (data !== undefined) m.onRoundEnd?.(ctx, data);
  }
}

/** Hands a press to the module that handles its kind. Presses no enabled module handles are dropped. */
export function pressHook(ctx: TickContext, input: PressInput, player: PlayerState): void {
  for (const m of MODULES) {
    const data = ctx.state.modules[m.id];
    if (data !== undefined && m.presses?.includes(input.kind)) return m.onPress?.(ctx, data, input, player);
  }
}

export function beforeMoveHooks(ctx: TickContext): void {
  for (const m of MODULES) {
    const data = ctx.state.modules[m.id];
    if (data !== undefined) m.beforeMove?.(ctx, data);
  }
}

export function afterTouchHooks(ctx: TickContext, player: PlayerState, item: Item): void {
  for (const m of MODULES) {
    const data = ctx.state.modules[m.id];
    if (data !== undefined) m.afterTouch?.(ctx, data, player, item);
  }
}

export function tickHooks(ctx: TickContext): void {
  for (const m of MODULES) {
    const data = ctx.state.modules[m.id];
    if (data !== undefined) m.onTick?.(ctx, data);
  }
}

/** Whether any module keeps this player from moving. */
export function isHeld(state: GameState, player: PlayerState): boolean {
  for (const m of MODULES) {
    const data = state.modules[m.id];
    if (data !== undefined && m.holds?.(state, data, player)) return true;
  }
  return false;
}

export function publicModuleFields(state: GameState, player: PlayerState): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const m of MODULES) {
    const data = state.modules[m.id];
    if (data !== undefined) Object.assign(out, m.publicFields?.(state, data, player));
  }
  return out;
}

export function privateModuleFields(state: GameState, viewer: PlayerState): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const m of MODULES) {
    const data = state.modules[m.id];
    if (data !== undefined) Object.assign(out, m.privateFields?.(state, data, viewer));
  }
  return out;
}
