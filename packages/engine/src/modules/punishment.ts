// Punishment (SPEC 4.5): a key press punishes the nearest other player within range.
// Every freeze is closed by a freeze_end, so analysis can pair it with its punish event: when it
// runs out (no extra), when the frozen player is out (reason out), or when the round ends first
// (reason round_end).
import { addPoints, emit, setHealth, type TickContext } from '../rules.js';
import type { GameState, PlayerState } from '../types.js';
import type { EngineModule } from './types.js';

interface SeatTimers {
  /** First tick at which this seat may punish again. */
  readyAt: number;
  /** First tick at which this seat may move again (0 = not frozen). */
  frozenUntil: number;
}

export type PunishmentData = Record<number, SeatTimers>;

export interface PunishmentPrivateFields {
  punish: {
    /** Whether this seat may punish at all in this game. */
    allowed: boolean;
    /** Ticks until the next punishment is possible (0 = now). */
    readyInTicks: number;
  };
  /** Ticks until this seat may move again (0 = not frozen). */
  frozenTicks: number;
}

const seconds = (state: GameState, s: number) => Math.round(s * state.timing.second);

function endFreeze(ctx: TickContext, timers: SeatTimers, player: PlayerState, reason: 'out' | 'round_end' | null): void {
  timers.frozenUntil = 0;
  emit(ctx, 'freeze_end', player, { extra: reason ? { reason } : null });
}

function mayPunish(state: GameState, player: PlayerState): boolean {
  const rules = state.settings.punishment;
  return rules.who === 'everyone' || player.seat === rules.leaderSeat;
}

/** The nearest other player on the field within range (ties go to the lower seat). */
function targetOf(state: GameState, punisher: PlayerState): { target: PlayerState; distance: number } | null {
  const range = state.settings.punishment.range;
  let best: { target: PlayerState; distance: number } | null = null;
  for (const other of state.players) {
    if (other === punisher || !other.onField) continue;
    const distance = Math.hypot(other.x - punisher.x, other.y - punisher.y);
    if (distance <= range && (!best || distance < best.distance)) best = { target: other, distance };
  }
  return best;
}

export const punishment: EngineModule<PunishmentData> = {
  id: 'punishment',
  enabled: (settings) => settings.punishment.enabled,
  presses: ['punish'],

  init(state) {
    return Object.fromEntries(state.players.map((p) => [p.seat, { readyAt: 0, frozenUntil: 0 }]));
  },

  onRoundStart(_ctx, data) {
    for (const timers of Object.values(data)) {
      timers.readyAt = 0;
      timers.frozenUntil = 0;
    }
  },

  onPress(ctx, data, _input, punisher) {
    const { state } = ctx;
    const rules = state.settings.punishment;
    const timers = data[punisher.seat]!;
    const miss = (reason: string) => emit(ctx, 'punish_miss', punisher, { extra: { reason } });
    if (!punisher.onField) return miss('out');
    if (!mayPunish(state, punisher)) return miss('not_allowed');
    if (state.tick < timers.readyAt) return miss('cooldown');
    const found = targetOf(state, punisher);
    if (!found) return miss('no_target');

    const { target, distance } = found;
    // At least one tick, so a burst of presses in one tick punishes once.
    timers.readyAt = state.tick + Math.max(1, seconds(state, rules.cooldownSeconds));
    const freezeTicks = seconds(state, rules.effect.freezeSeconds);
    if (freezeTicks > 0) {
      const own = data[target.seat]!;
      own.frozenUntil = Math.max(own.frozenUntil, state.tick + freezeTicks);
    }
    emit(ctx, 'punish', punisher, {
      value: target.id,
      extra: { target: target.seat, distance, cost: { ...rules.cost }, effect: { ...rules.effect } },
    });
    addPoints(punisher, -rules.cost.points);
    addPoints(target, -rules.effect.points);
    if (rules.cost.health > 0 && punisher.health !== null) setHealth(ctx, punisher, punisher.health - rules.cost.health);
    if (rules.effect.health > 0 && target.health !== null) setHealth(ctx, target, target.health - rules.effect.health);
  },

  beforeMove(ctx, data) {
    for (const player of ctx.state.players) {
      const timers = data[player.seat]!;
      if (timers.frozenUntil > 0 && ctx.state.tick >= timers.frozenUntil) endFreeze(ctx, timers, player, null);
    }
  },

  // After the health step, so it sees players knocked out this tick by a punishment or by starvation.
  onTick(ctx, data) {
    for (const player of ctx.state.players) {
      const timers = data[player.seat]!;
      if (timers.frozenUntil > 0 && !player.alive) endFreeze(ctx, timers, player, 'out');
    }
  },

  onRoundEnd(ctx, data) {
    for (const player of ctx.state.players) {
      const timers = data[player.seat]!;
      if (timers.frozenUntil > 0) endFreeze(ctx, timers, player, 'round_end');
    }
  },

  holds: (state, data, player) => player.alive && data[player.seat]!.frozenUntil > state.tick,

  privateFields(state, data, viewer): PunishmentPrivateFields & Record<string, unknown> {
    const timers = data[viewer.seat]!;
    return {
      punish: { allowed: mayPunish(state, viewer), readyInTicks: Math.max(0, timers.readyAt - state.tick) },
      frozenTicks: Math.max(0, timers.frozenUntil - state.tick),
    };
  },
};
