// Turns bot decisions into inputs. Bots decide 5 times a second, each with its own random
// stream, and act only through the same Input objects a person sends.
import { regionAt, type ItemKind } from '../map/index.js';
import { isHeld } from '../modules/index.js';
import { isFree, movePlayer, type Body } from '../movement.js';
import { random, rngHandle, STREAMS } from '../rng.js';
import type { Direction, GameState, Input, MoveWorld, PlayerState } from '../types.js';
import { observe, publicView, type PublicItem, type PublicView } from '../views.js';
import { chase, countItems, type Point } from './helpers.js';
import { getBotPolicy } from './index.js';
import { ARRIVE, navigate, REVERSE } from './navigate.js';
import type { BotDecision } from './types.js';

export { steer } from './navigate.js';

interface Turn {
  player: PlayerState;
  decision: BotDecision;
  target: Point | null;
  /** The target is the seek's `otherwise` point: there was nothing to chase. */
  waiting: boolean;
}

/**
 * The bot seats' inputs for the coming tick: call before each step() and pass them in with the
 * people's inputs. Bots decide on every timing.decide-th tick and stay quiet in between.
 */
export function botInputs(state: GameState): Input[] {
  if (state.phase !== 'countdown' && state.phase !== 'playing') return [];
  if (state.tick % state.timing.decide !== 0) return [];
  const seats = state.players.filter((p) => state.bots[p.seat] && p.onField);
  if (seats.length === 0) return [];

  const view = publicView(state);
  const turns: Turn[] = seats.map((player) => ({ player, decision: decide(state, player, view), target: null, waiting: false }));
  resolveSeeking(state, turns, view.items);

  const inputs: Input[] = [];
  for (const { player, decision, target, waiting } of turns) {
    const bot = state.bots[player.seat]!;
    const free = state.phase === 'playing' && !isHeld(state, player);
    const seen = bot.lastSeen;
    const moved = seen ? Math.abs(player.x - seen.x) + Math.abs(player.y - seen.y) : Infinity;
    const stuck = free && (player.dir ?? player.queued) !== null && moved < state.world.step / 2;
    bot.lastSeen = { x: player.x, y: player.y };
    const parked = waiting && target && bot.config.params?.wait === 'edge' ? parkDirection(state, player, target) : null;
    let dir = decision.kind === 'press' ? decision.dir : parked ?? (target ? navigate(state.world, state.layout, player, target) : null);
    // Players block without pushing. A bot that has not moved since its last decision and would go
    // on pushing, wait for a queued turn (it never comes while standing still), or press nothing
    // because it has arrived, steps aside: otherwise two bots can block each other for good. A
    // parked bot stands still on purpose.
    const pushing = dir === null || dir === player.dir || dir === player.queued;
    if (target && stuck && pushing && !parked) dir = sidestep(state, view, player, target, dir === null) ?? dir;
    if (dir && dir !== (player.queued ?? player.dir)) inputs.push({ seat: player.seat, kind: 'dir', dir, seq: ++bot.seq });
    if (decision.punish && state.settings.punishment.enabled) inputs.push({ seat: player.seat, kind: 'punish', seq: ++bot.seq });
  }
  return inputs;
}

function decide(state: GameState, player: PlayerState, view: PublicView): BotDecision {
  const bot = state.bots[player.seat]!;
  const policy = getBotPolicy(bot.policy)!;
  const obs = observe(state, player.seat, view);
  const decision = policy.decide({
    obs,
    memory: bot.memory,
    rng: rngHandle(state.rng[STREAMS.bot(player.seat)]!),
    config: bot.config,
  });
  // Hunger wins while there is an orange to eat. With none, the policy goes on: a cleaner that
  // stood waiting in the orchard would starve while the river stays too dirty to grow any.
  const hungerBelow = bot.config.hungerBelow;
  const hungry = hungerBelow !== undefined && obs.own.health !== undefined && obs.own.health < hungerBelow;
  if (hungry && countItems(obs, 'orange') > 0) return { ...chase(obs, false), punish: decision.punish };
  return decision;
}

/**
 * Gives each seeking bot an item to head for. With bots.coordinate the nearest bot-item pair is
 * matched first and no two bots share an item (as in river_sim.c); otherwise each takes its nearest.
 */
function resolveSeeking(state: GameState, turns: Turn[], items: readonly PublicItem[]): void {
  const claimed = new Set<number>();
  const distance = (p: PlayerState, item: PublicItem) => Math.abs(item.x - p.x) + Math.abs(item.y - p.y);
  const wants = (turn: Turn): ItemKind | null => (turn.decision.kind === 'seek' ? turn.decision.item : null);

  if (state.settings.bots.coordinate) {
    const open = new Set(turns.filter((t) => wants(t)));
    while (open.size > 0) {
      let best: { turn: Turn; item: PublicItem; d: number } | null = null;
      for (const turn of open) {
        for (const item of items) {
          if (item.kind !== wants(turn) || claimed.has(item.id)) continue;
          const d = distance(turn.player, item);
          if (!best || d < best.d) best = { turn, item, d };
        }
      }
      if (!best) break;
      best.turn.target = best.item;
      claimed.add(best.item.id);
      open.delete(best.turn);
    }
  } else {
    for (const turn of turns) {
      let best: { item: PublicItem; d: number } | null = null;
      for (const item of items) {
        if (item.kind !== wants(turn)) continue;
        const d = distance(turn.player, item);
        if (!best || d < best.d) best = { item, d };
      }
      if (best) turn.target = best.item;
    }
  }

  for (const turn of turns) {
    const d = turn.decision;
    if (d.kind === 'goto') turn.target = { x: d.x, y: d.y };
    else if (d.kind === 'seek' && !turn.target && d.otherwise) {
      turn.target = { x: d.otherwise.x ?? turn.player.x, y: d.otherwise.y ?? turn.player.y };
      turn.waiting = true;
    }
  }
}

/**
 * The press of a bot with `params.wait: edge` that waits in a region with nothing to chase: once
 * inside the orchard or river its wait point is in, toward the field's bound across the region
 * (the nearer one), so it parks against the bound and stands still. Players never stop by
 * themselves, so a bot sent to the middle line overshoots it between decisions and turns back
 * and forth for as long as it waits. Null while the bot is still on its way there.
 */
function parkDirection(state: GameState, player: PlayerState, target: Point): Direction | null {
  const region = regionAt(state.layout, target.x, target.y);
  if (!region || regionAt(state.layout, player.x, player.y) !== region) return null;
  const r = region.rect;
  const b = state.world.bounds;
  if (r.xMax - r.xMin >= r.yMax - r.yMin) {
    const middle = (r.yMin + r.yMax) / 2;
    return middle - b.yMin <= b.yMax - middle ? 'down' : 'up';
  }
  const middle = (r.xMin + r.xMax) / 2;
  return middle - b.xMin <= b.xMax - middle ? 'left' : 'right';
}

/**
 * A direction in which the player can really move now (walls and the other players as everyone
 * sees them): across the blocked one (its direction, or the queued turn when it has none), toward
 * the target's side first, else back. A bot that has arrived tries going back first, so it hovers
 * where it was instead of wandering off sideways.
 */
function sidestep(state: GameState, view: PublicView, player: PlayerState, target: Point, arrived: boolean): Direction | null {
  const dir = (player.dir ?? player.queued)!;
  const vertical = dir === 'up' || dir === 'down';
  const [low, high]: [Direction, Direction] = vertical ? ['left', 'right'] : ['down', 'up'];
  const across = vertical ? target.x - player.x : target.y - player.y;
  const towardHigh = Math.abs(across) >= ARRIVE ? across > 0 : random(state.rng[STREAMS.bot(player.seat)]!) < 0.5;
  const sideways: Direction[] = towardHigh ? [high, low] : [low, high];
  const order = arrived ? [REVERSE[dir], ...sideways] : [...sideways, REVERSE[dir]];
  return order.find((d) => canMove(state.world, player, d, view.players)) ?? null;
}

/** Whether a press of `dir` would turn at once and then move a full step, with everyone else still. */
function canMove(world: MoveWorld, from: PlayerState, dir: Direction, bodies: readonly Body[]): boolean {
  if (!isFree(world, from.x, from.y, dir)) return false;
  const trial = { x: from.x, y: from.y, dir, queued: null };
  movePlayer(world, trial, bodies, false);
  return Math.abs(trial.x - from.x) + Math.abs(trial.y - from.y) >= world.step * (1 - 1e-9);
}
