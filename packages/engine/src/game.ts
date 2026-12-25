// Creating a game and setting up each round (SPEC 4.4).
import { getBotPolicy, listBotPolicies } from './bots/index.js';
import { clearItems, emptyCells } from './items.js';
import { buildLayout, startAreas, type Layout, type MapDef } from './map/index.js';
import { initModules, roundStartHooks } from './modules/index.js';
import { movementWorld } from './movement.js';
import { seedStream, STREAMS } from './rng.js';
import { emit, revivesEachRound, updateOnField, type TickContext } from './rules.js';
import type { Settings } from './settings/index.js';
import { startSpawning } from './spawning.js';
import { packedStarts, placeStarts } from './starts.js';
import type { BotConfig, BotSeatState, GameState, MoveWorld, PlayerState, SeatSpec, Timing } from './types.js';
import { listOr } from './util/words.js';

export interface CreateOptions {
  /** Used in every event and position row, e.g. `pilot-01-0007`. Default `game`. */
  gameId?: string;
}

/** Seats 1..count, with the condition's bot seats played by bots and the rest by people. */
export function seatsFor(settings: Settings, count = settings.group.size): SeatSpec[] {
  return Array.from({ length: count }, (_, i) => {
    const seat = i + 1;
    const bot = settings.bots.seats.find((b) => b.seat === seat);
    if (!bot) return { seat };
    const { seat: _seat, ...config } = bot;
    return { seat, bot: structuredClone(config) };
  });
}

export function createGame(
  settings: Settings,
  map: MapDef,
  seats: readonly SeatSpec[],
  seed: number,
  options: CreateOptions = {},
): GameState {
  const layout = buildLayout(map, settings);
  const world = movementWorld(settings, map);
  checkSeats(map, layout, world, seats, seed);
  const gameId = options.gameId ?? 'game';
  const ordered = [...seats].sort((a, b) => a.seat - b.seat);
  const players = ordered.map((spec, i) => newPlayer(spec, i, gameId));
  const state: GameState = {
    gameId,
    seed,
    settings,
    map,
    layout,
    world,
    timing: timingFor(settings),
    phase: 'countdown',
    round: 1,
    tick: 0,
    phaseEnd: 0,
    endReason: null,
    players,
    items: [],
    nextItemId: 1,
    cells: emptyCells(layout),
    spawnAt: { trash: 0, oranges: 0 },
    rng: seedStreams(seed, players),
    modules: {},
    bots: {},
    pending: [],
  };
  for (const p of players) updateOnField(state, p);
  initModules(state);
  for (const spec of ordered) if (spec.bot) state.bots[spec.seat] = newBot(spec.seat, spec.bot, settings);

  const ctx: TickContext = { state, events: state.pending };
  emit(ctx, 'game_start', null, { extra: { seed, seats: players.length, bots: Object.keys(state.bots).length } });
  setupRound(ctx, 1);
  return state;
}

function timingFor(settings: Settings): Timing {
  const second = settings.tickRate;
  const ticks = (s: number) => Math.round(s * second);
  return {
    countdown: ticks(settings.rounds.countdownSeconds),
    play: Math.max(1, ticks(settings.rounds.durationSeconds)),
    break: ticks(settings.rounds.breakSeconds),
    second,
    sample: second / 10,
    decide: second / 5,
  };
}

function newPlayer(spec: SeatSpec, index: number, gameId: string): PlayerState {
  return {
    seat: spec.seat,
    id: `${gameId}-p${spec.seat}`,
    letter: String.fromCharCode(65 + index),
    isBot: Boolean(spec.bot),
    x: 0,
    y: 0,
    dir: null,
    queued: null,
    alive: true,
    onField: true,
    health: null,
    score: 0,
    rounds: [],
    connected: spec.connected ?? Boolean(spec.bot),
    tabHidden: false,
    lastSeq: 0,
  };
}

function seedStreams(seed: number, players: readonly PlayerState[]): GameState['rng'] {
  const names = [STREAMS.trash, STREAMS.oranges, STREAMS.starts, ...players.map((p) => STREAMS.bot(p.seat))];
  return Object.fromEntries(names.map((name) => [name, seedStream(seed, name)]));
}

function newBot(seat: number, config: BotConfig, settings: Settings): BotSeatState {
  const policy = getBotPolicy(config.policy)!;
  const own = structuredClone(config);
  return { policy: policy.name, config: own, memory: policy.init({ seat, config: own, settings }), seq: 0, lastSeen: null };
}

/**
 * Resets the field for a round (SPEC 4.4): items cleared, players who were out back if
 * reviveEachRound (and whenOut is watch: see revivesEachRound), new start positions, then the
 * modules' round start (health reset) and the `initial` items.
 */
export function setupRound(ctx: TickContext, round: number): void {
  const { state } = ctx;
  state.round = round;
  state.tick = 0;
  clearItems(state);
  const revive = revivesEachRound(state.settings);
  for (const p of state.players) {
    p.rounds.push({ score: 0, eaten: 0, cleaned: 0, out: null });
    if (!state.settings.rounds.carryScores) p.score = 0;
    if (!p.alive && revive) {
      p.alive = true;
      updateOnField(state, p);
    }
  }
  placeStarts(state);
  roundStartHooks(ctx);
  startSpawning(ctx);
  if (state.timing.countdown > 0) {
    state.phase = 'countdown';
    state.phaseEnd = state.timing.countdown;
  } else {
    beginPlay(ctx);
  }
}

/** The countdown is over. */
export function beginPlay(ctx: TickContext): void {
  const { state } = ctx;
  state.phase = 'playing';
  state.phaseEnd = state.timing.countdown + state.timing.play;
  emit(ctx, 'round_start', null, { value: state.round });
}

function checkSeats(map: MapDef, layout: Layout, world: MoveWorld, seats: readonly SeatSpec[], seed: number): void {
  const problems: string[] = [];
  if (seats.length === 0) problems.push('a game needs at least one seat');
  const numbers = seats.map((s) => s.seat);
  if (numbers.some((n) => !Number.isInteger(n) || n < 1)) problems.push('seat numbers must be whole numbers from 1');
  if (new Set(numbers).size !== numbers.length) problems.push('each seat may appear only once');
  if (map.starts.mode === 'fixed' && map.starts.points.length < seats.length) {
    problems.push(`map "${map.id}" has ${map.starts.points.length} fixed starting points but the game has ${seats.length} seats`);
  }
  if (map.starts.mode === 'random') {
    const room = packedStarts(world, startAreas(map, layout), seats.length).length;
    if (room < seats.length) problems.push(`the start regions of map "${map.id}" have room for only ${room} of the ${seats.length} players`);
  }
  for (const s of seats) {
    if (s.bot && !getBotPolicy(s.bot.policy)) {
      problems.push(`seat ${s.seat}: there is no bot policy "${s.bot.policy}"; known policies are ${listOr(listBotPolicies())}`);
    }
  }
  if (!Number.isSafeInteger(seed) || seed < 0) problems.push(`the seed must be a whole number of 0 or more, but it is ${seed}`);
  if (problems.length) throw new Error(`Cannot create the game: ${problems.join('; ')}.`);
}
