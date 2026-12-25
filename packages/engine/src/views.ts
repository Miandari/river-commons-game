// What each browser and each bot may see (SPEC 10). Hidden information never enters a view
// for a seat that may not see it.
import type { ItemKind, Layout } from './map/index.js';
import { isHeld, privateModuleFields, publicModuleFields } from './modules/index.js';
import { isAway, timeOf } from './rules.js';
import type { Settings } from './settings/index.js';
import type { Direction, GameEvent, GameState, MoveWorld, Phase, PlayerState } from './types.js';

export interface PublicItem {
  id: number;
  kind: ItemKind;
  x: number;
  y: number;
}

export interface PublicPlayer {
  seat: number;
  letter: string;
  x: number;
  y: number;
  dir: Direction | null;
  alive: boolean;
  /** False while out, or hidden while away (avatarWhileAway: hide). */
  onField: boolean;
  /** Away (connection closed). Always false unless disconnect.showToOthers. */
  away: boolean;
  /** A computer player. Always false unless bots.disclose. */
  isBot: boolean;
  /** Kept from moving by a module (a punishment freeze). */
  frozen: boolean;
  /** Fields added by modules. */
  [field: string]: unknown;
}

export interface PublicView {
  phase: Phase;
  round: number;
  rounds: number;
  tick: number;
  t: number;
  tickRate: number;
  /** Ticks left in this phase; null during play when hud.timer is off. */
  ticksLeft: number | null;
  players: PublicPlayer[];
  items: PublicItem[];
}

/** Another seat's numbers, each present only when the hud lets this seat see it. */
export interface SeatNumbers {
  seat: number;
  letter: string;
  score?: number;
  health?: number;
  cleaned?: number;
}

/** The own player's movement as of a tick: where the browser restarts its prediction from. */
export interface OwnMover {
  tick: number;
  x: number;
  y: number;
  dir: Direction | null;
  /** A turn still waiting for the way to clear (only this seat may know it). */
  queued: Direction | null;
}

export interface PrivateView {
  seat: number;
  letter: string;
  /** The highest input seq the engine has applied for this seat. */
  lastSeq: number;
  me: OwnMover;
  alive: boolean;
  score?: number;
  /** Own score in each round so far (with score). */
  roundScores?: number[];
  health?: number;
  maxHealth?: number;
  cleaned?: number;
  others: SeatNumbers[];
  /** Fields added by modules, e.g. punish and frozenTicks (see PunishmentPrivateFields). */
  [field: string]: unknown;
}

/** Everything a bot policy may look at: the public view, its own private view and the rules. */
export interface Observation {
  seat: number;
  self: PublicPlayer;
  view: PublicView;
  own: PrivateView;
  settings: Settings;
  layout: Layout;
  world: MoveWorld;
}

export function publicView(state: GameState): PublicView {
  const { settings, timing } = state;
  const showTimer = state.phase !== 'playing' || settings.hud.timer;
  return {
    phase: state.phase,
    round: state.round,
    rounds: settings.rounds.count,
    tick: state.tick,
    t: timeOf(state),
    tickRate: timing.second,
    ticksLeft: showTimer ? Math.max(0, state.phaseEnd - state.tick) : null,
    players: state.players.map((p) => publicPlayer(state, p)),
    items: state.items.map(({ id, kind, x, y }) => ({ id, kind, x, y })),
  };
}

function publicPlayer(state: GameState, p: PlayerState): PublicPlayer {
  const { settings } = state;
  return {
    ...publicModuleFields(state, p),
    seat: p.seat,
    letter: p.letter,
    x: p.x,
    y: p.y,
    dir: p.dir,
    alive: p.alive,
    onField: p.onField,
    away: settings.disconnect.showToOthers && isAway(p),
    isBot: settings.bots.disclose && p.isBot,
    frozen: isHeld(state, p),
  };
}

export function privateView(state: GameState, seat: number): PrivateView {
  const viewer = playerAt(state, seat);
  const hud = state.settings.hud;
  const view: PrivateView = {
    ...privateModuleFields(state, viewer),
    seat,
    letter: viewer.letter,
    lastSeq: viewer.lastSeq,
    me: { tick: state.tick, x: viewer.x, y: viewer.y, dir: viewer.dir, queued: viewer.queued },
    alive: viewer.alive,
    others: [],
  };
  if (hud.scores !== 'none') {
    view.score = viewer.score;
    view.roundScores = viewer.rounds.map((r) => r.score);
  }
  if (hud.ownHealth && viewer.health !== null) {
    view.health = viewer.health;
    view.maxHealth = state.settings.starvation.maxHealth;
  }
  if (hud.cleaned !== 'none') view.cleaned = cleanedShown(state, viewer);
  for (const other of state.players) {
    if (other === viewer) continue;
    const numbers: SeatNumbers = { seat: other.seat, letter: other.letter };
    if (hud.scores === 'all') numbers.score = other.score;
    if (hud.othersHealth && other.health !== null) numbers.health = other.health;
    if (hud.cleaned === 'all') numbers.cleaned = cleanedShown(state, other);
    view.others.push(numbers);
  }
  return view;
}

/** Trash cleaned, counted like the score: this round, or all rounds when scores carry over. */
function cleanedShown(state: GameState, p: PlayerState): number {
  if (!state.settings.rounds.carryScores) return p.rounds[p.rounds.length - 1]?.cleaned ?? 0;
  return p.rounds.reduce((sum, r) => sum + r.cleaned, 0);
}

export function observe(state: GameState, seat: number, view: PublicView = publicView(state)): Observation {
  return {
    seat,
    self: view.players.find((p) => p.seat === seat)!,
    view,
    own: privateView(state, seat),
    settings: state.settings,
    layout: state.layout,
    world: state.world,
  };
}

/**
 * The events one seat may be told about, for effects and messages (null seat = a researcher, who
 * sees everything). An event whose player this seat may not know about (another's eat when only
 * own scores show, another's clean unless hud.cleaned is all, a punisher hidden by
 * punishment.reveal) comes without the player, so the effect can still be drawn where it happened.
 */
export function eventsVisibleTo(state: GameState, events: readonly GameEvent[], seat: number | null): GameEvent[] {
  const out: GameEvent[] = [];
  for (const e of events) {
    const shown = seat === null ? e : visibleEvent(state.settings, e, seat);
    if (shown) out.push(shown);
  }
  return out;
}

function visibleEvent(settings: Settings, e: GameEvent, seat: number): GameEvent | null {
  const own = e.seat === seat;
  switch (e.event) {
    case 'move':
    case 'punish_miss':
    case 'tab_hidden':
    case 'tab_visible':
      return own ? e : null;
    case 'spawn_skipped':
      return null;
    case 'game_start':
      // The seed would let a browser work out every spawn, and the bot count is hidden without bots.disclose.
      return { ...e, extra: { seats: e.extra?.seats } };
    case 'eat':
      return own || settings.hud.scores === 'all' ? e : anonymous(e);
    case 'clean':
      return own || settings.hud.cleaned === 'all' ? e : anonymous(e);
    case 'health':
      return (own ? settings.hud.ownHealth : settings.hud.othersHealth) ? e : null;
    case 'join':
    case 'leave':
    case 'disconnect':
    case 'reconnect':
      return own || settings.disconnect.showToOthers ? e : null;
    case 'punish': {
      const reveal = settings.punishment.reveal;
      if (own || reveal === 'everyone') return e;
      if (e.extra?.target !== seat) return null;
      if (reveal === 'target') return e;
      return { ...anonymous(e), extra: { target: seat, effect: e.extra?.effect } };
    }
    default:
      return e;
  }
}

/** The event without who did it. `extra` keeps the item and where it was. */
function anonymous(e: GameEvent): GameEvent {
  return { ...e, player_id: '', seat: null, x: null, y: null };
}

export function playerAt(state: GameState, seat: number): PlayerState {
  const player = state.players.find((p) => p.seat === seat);
  if (!player) throw new Error(`There is no seat ${seat} in game ${state.gameId}.`);
  return player;
}
