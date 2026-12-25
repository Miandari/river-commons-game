// One tick of the game, in the order of SPEC 4:
// 1 inputs, 2 module presses (punishment), 3 movement, 4 touches, 5 module ticks (health),
// 6 spawns, 7 end checks, 8 position sample.
import { beginPlay, setupRound } from './game.js';
import { beforeMoveHooks, isHeld, pressHook, roundEndHooks, tickHooks } from './modules/index.js';
import { applyPress, movePlayer, nearestFreeSpot } from './movement.js';
import { emit, revivesEachRound, timeOf, updateOnField, type TickContext } from './rules.js';
import { spawnDue } from './spawning.js';
import { rotation, takeTouchedItems } from './touches.js';
import { CONTROL_KINDS, DIRECTIONS } from './types.js';
import type { ControlInput, DirInput, EndReason, GameState, Input, PlayerState, PositionRow, PressInput, StepResult } from './types.js';

/** Advances the game by one tick and returns what happened in it. Mutates the state. */
export function step(state: GameState, inputs: readonly Input[] = []): StepResult {
  const events = state.pending.length ? state.pending.splice(0) : [];
  const positions: PositionRow[] = [];
  if (state.phase === 'ended') return { events, positions };

  state.tick += 1;
  const ctx: TickContext = { state, events };
  const presses = applyInputs(ctx, inputs);

  if (state.phase === 'playing') {
    for (const { input, player } of presses) pressHook(ctx, input, player);
    beforeMoveHooks(ctx);
    moveEveryone(state);
    takeTouchedItems(ctx);
    tickHooks(ctx);
    spawnDue(ctx);
    // Sampled before the end check, which moves nobody, so that a next round set up at once
    // (breakSeconds 0) cannot leak its start positions into this round's last sample.
    samplePositions(state, positions);
    checkRoundEnd(ctx);
  } else if (state.phase === 'countdown') {
    if (state.tick >= state.phaseEnd) beginPlay(ctx);
    samplePositions(state, positions);
  } else if (state.phase === 'break' && state.tick >= state.phaseEnd) {
    setupRound(ctx, state.round + 1);
  }
  return { events, positions };
}

interface Press {
  input: PressInput;
  player: PlayerState;
}

/**
 * Step 1: direction presses and connection changes now, in arrival order; other presses for step 2.
 * Inputs for no seat in the game, or of a shape no client can send, are dropped.
 */
function applyInputs(ctx: TickContext, inputs: readonly Input[]): Press[] {
  const presses: Press[] = [];
  for (const input of inputs) {
    const player = ctx.state.players.find((p) => p.seat === input.seat);
    if (!player || !wellFormed(input)) continue;
    if (input.kind === 'control') applyControl(ctx, player, input);
    else if (input.kind === 'dir') applyDirection(ctx, player, input);
    else {
      player.lastSeq = Math.max(player.lastSeq, input.seq);
      if (ctx.state.phase === 'playing') presses.push({ input, player });
    }
  }
  return presses;
}

/** The server checks inputs too; this keeps a bad one from ever reaching the state (lastSeq, dir). */
function wellFormed(input: Input): boolean {
  if (input.kind === 'control') return CONTROL_KINDS.includes(input.control);
  if (!Number.isSafeInteger(input.seq)) return false;
  return input.kind !== 'dir' || DIRECTIONS.includes(input.dir);
}

function applyDirection(ctx: TickContext, player: PlayerState, input: DirInput): void {
  const { state } = ctx;
  player.lastSeq = Math.max(player.lastSeq, input.seq);
  const fieldPhase = state.phase === 'countdown' || state.phase === 'playing';
  if (!fieldPhase || !player.onField) {
    const ignored = !fieldPhase ? state.phase : player.alive ? 'away' : 'out';
    emit(ctx, 'move', player, { value: input.dir, extra: { queued: false, ignored } });
    return;
  }
  const queued = applyPress(state.world, player, input.dir);
  emit(ctx, 'move', player, { value: input.dir, extra: { queued } });
}

function applyControl(ctx: TickContext, player: PlayerState, input: ControlInput): void {
  const wasOnField = player.onField;
  switch (input.control) {
    case 'join':
    case 'reconnect':
      player.connected = true;
      break;
    case 'leave':
    case 'disconnect':
      player.connected = false;
      break;
    case 'tab_hidden':
      player.tabHidden = true;
      break;
    case 'tab_visible':
      player.tabHidden = false;
      break;
  }
  updateOnField(ctx.state, player);
  if (player.onField && !wasOnField) returnToField(ctx.state, player);
  emit(ctx, input.control, player, { extra: input.extra ?? null });
}

/**
 * A player who was hidden while away (avatarWhileAway: hide) comes back standing still, and where
 * nobody else stands: someone may have moved onto the spot meanwhile.
 */
function returnToField(state: GameState, player: PlayerState): void {
  player.dir = null;
  player.queued = null;
  const others = state.players.filter((p) => p !== player);
  const spot = nearestFreeSpot(state.world, player.x, player.y, others);
  player.x = spot.x;
  player.y = spot.y;
}

/** Step 3: everyone on the field, in an order that rotates by one seat each tick. */
function moveEveryone(state: GameState): void {
  const { players, world } = state;
  for (let i = 0; i < players.length; i++) {
    const player = rotation(state, i);
    if (player.onField) movePlayer(world, player, players, isHeld(state, player));
  }
}

/** Step 7: a round ends when its time is up or when everyone is out. */
function checkRoundEnd(ctx: TickContext): void {
  const { state } = ctx;
  const allOut = !state.players.some((p) => p.alive);
  if (allOut) endRound(ctx, 'all_out');
  else if (state.tick >= state.phaseEnd) endRound(ctx, 'time');
}

function endRound(ctx: TickContext, reason: EndReason): void {
  const { state } = ctx;
  state.endReason = reason;
  emit(ctx, 'round_end', null, { value: reason });
  roundEndHooks(ctx);
  // A next round needs someone to play it: without revival (or with whenOut: leave, where those
  // who ran out have gone on), a round that ends with nobody alive ends the game, so no empty
  // round is ever set up.
  const nobodyLeft = !state.players.some((p) => p.alive) && !revivesEachRound(state.settings);
  if (state.round >= state.settings.rounds.count || nobodyLeft) {
    state.phase = 'ended';
    state.phaseEnd = state.tick;
    emit(ctx, 'game_end', null, { value: reason });
  } else if (state.timing.break > 0) {
    state.phase = 'break';
    state.phaseEnd = state.tick + state.timing.break;
  } else {
    setupRound(ctx, state.round + 1);
  }
}

/** Step 8: every player's position, 10 times a second, on the play clock (t = 0, 0.1, 0.2...). */
function samplePositions(state: GameState, out: PositionRow[]): void {
  if ((state.tick - state.timing.countdown) % state.timing.sample !== 0) return;
  const t = timeOf(state);
  for (const p of state.players) {
    out.push({
      game_id: state.gameId,
      round: state.round,
      tick: state.tick,
      t,
      player_id: p.id,
      seat: p.seat,
      x: p.x,
      y: p.y,
      dir: p.dir ?? '',
      alive: p.alive,
      connected: p.connected,
      health: p.health,
    });
  }
}
