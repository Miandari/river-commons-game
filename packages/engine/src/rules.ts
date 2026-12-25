// Small rules shared by the core and the modules: logging events, health, points, being out.
import type { EventName, GameEvent, GameState, PlayerState } from './types.js';

/** What every hook and rule receives while a tick (or a round setup) runs. */
export interface TickContext {
  readonly state: GameState;
  /** Events of this step, in order. */
  readonly events: GameEvent[];
}

/** Seconds since the round's play started (negative during the countdown). */
export function timeOf(state: GameState, tick = state.tick): number {
  return (tick - state.timing.countdown) / state.timing.second;
}

export interface EventFields {
  value?: string | number | null;
  extra?: Record<string, unknown> | null;
  /** Where it happened, when not at the player (item events). */
  at?: { x: number; y: number };
}

export function emit(ctx: TickContext, event: EventName, player: PlayerState | null, fields: EventFields = {}): void {
  const { state } = ctx;
  const at = fields.at ?? player;
  ctx.events.push({
    game_id: state.gameId,
    round: state.round,
    tick: state.tick,
    t: timeOf(state),
    player_id: player ? player.id : '',
    seat: player ? player.seat : null,
    event,
    x: at ? at.x : null,
    y: at ? at.y : null,
    value: fields.value ?? null,
    extra: fields.extra ?? null,
  });
}

export function currentRound(player: PlayerState) {
  return player.rounds[player.rounds.length - 1]!;
}

export function addPoints(player: PlayerState, amount: number): void {
  if (amount === 0) return;
  player.score += amount;
  currentRound(player).score += amount;
}

/** Sets health (never below 0, never above maxHealth), logs the change, and puts the player out at 0. */
export function setHealth(ctx: TickContext, player: PlayerState, value: number): void {
  if (player.health === null || !player.alive) return;
  const next = Math.min(ctx.state.settings.starvation.maxHealth, Math.max(0, value));
  if (next === player.health) return;
  player.health = next;
  emit(ctx, 'health', player, { value: next });
  if (next <= 0) knockOut(ctx, player);
}

export function knockOut(ctx: TickContext, player: PlayerState): void {
  if (!player.alive) return;
  player.alive = false;
  player.onField = false;
  currentRound(player).out = { tick: ctx.state.tick, t: timeOf(ctx.state) };
  emit(ctx, 'death', player);
}

/**
 * Whether players who were out come back at the start of the next round. Only with
 * `whenOut: watch`: with `leave`, a person who ran out of health has gone on to the questions,
 * so their seat stays out for the rest of the game (computer players follow the same rule).
 */
export function revivesEachRound(settings: GameState['settings']): boolean {
  return settings.starvation.reviveEachRound && settings.starvation.whenOut === 'watch';
}

/** A person whose connection is closed. Computer players are never away. */
export function isAway(player: PlayerState): boolean {
  return !player.isBot && !player.connected;
}

/** Recomputes onField after a change to alive or the connection. */
export function updateOnField(state: GameState, player: PlayerState): void {
  const hidden = isAway(player) && state.settings.disconnect.avatarWhileAway === 'hide';
  player.onField = player.alive && !hidden;
}
