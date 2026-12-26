// What the HUD shows, worked out from the settings, the public view and this seat's private view.
// The engine already leaves out what a seat may not see; this also checks the hud settings, so
// nothing shows that the settings do not allow even if a view carried it. Pure: unit-tested.
import { cellIndex, growthLimit, type Layout, type PrivateView, type PublicItem, type PublicView, type Settings } from '@river/engine';
import { keyLabel } from '../input.js';

/** Health under this shows as low (quietly). */
export const LOW_HEALTH = 10;

export interface HealthShown {
  value: number;
  max: number;
  low: boolean;
}

export interface OtherShown {
  seat: number;
  letter: string;
  /** A computer player, said only when bots.disclose lets this seat know. */
  computer: boolean;
  score?: number;
  health?: HealthShown;
  cleaned?: number;
}

export interface HudModel {
  phase: PublicView['phase'];
  /** "Round 2 of 3", only when there is more than one round. */
  round: { number: number; of: number } | null;
  /** Whole seconds left in the phase: the countdown, the play time (when hud.timer) or the break. */
  secondsLeft: number | null;
  /** Players in the game, people and computer players (1 in a practice round alone). */
  players: number;
  you: {
    letter: string;
    score?: number;
    /** The own score in each round so far (with the score), for a total when scores do not carry over. */
    roundScores?: number[];
    health?: HealthShown;
    cleaned?: number;
    out: boolean;
  } | null;
  others: OtherShown[];
  /** The punish key's state, when this seat may use it in this game. */
  punish: { key: string; readyInSeconds: number } | null;
  /** Seconds left that the own player cannot move, or 0. */
  frozenSeconds: number;
  /** No orange can grow now: too much trash in the river (only when the game asks for the growth note). */
  growthStopped?: boolean;
}

export interface HudOptions {
  /** Work out `growthStopped` with this map's regions (the play site's growth note). */
  growth?: Layout;
}

export function hudModel(settings: Settings, view: PublicView, own: PrivateView | null, options: HudOptions = {}): HudModel {
  const hud = settings.hud;
  const second = view.tickRate;
  const timerAllowed = view.phase !== 'playing' || hud.timer;
  const model: HudModel = {
    phase: view.phase,
    round: view.rounds > 1 ? { number: view.round, of: view.rounds } : null,
    secondsLeft: timerAllowed && view.ticksLeft !== null ? Math.ceil(view.ticksLeft / second) : null,
    players: view.players.length,
    you: null,
    others: [],
    punish: null,
    frozenSeconds: 0,
  };
  if (options.growth) model.growthStopped = view.phase === 'playing' && growthStopped(settings, options.growth, view.items);
  if (!own) return model;

  const maxHealth = own.maxHealth ?? settings.starvation.maxHealth;
  const health = (value: number | undefined): HealthShown | undefined =>
    value === undefined ? undefined : { value, max: maxHealth, low: value < LOW_HEALTH };

  const you: NonNullable<HudModel['you']> = { letter: own.letter, out: !own.alive };
  if (hud.scores !== 'none' && own.score !== undefined) {
    you.score = own.score;
    if (own.roundScores) you.roundScores = [...own.roundScores];
  }
  const ownHealth = settings.starvation.enabled && hud.ownHealth ? health(own.health) : undefined;
  if (ownHealth) you.health = ownHealth;
  if (hud.cleaned !== 'none' && own.cleaned !== undefined) you.cleaned = own.cleaned;
  model.you = you;

  for (const other of own.others) {
    // isBot is true in the public view only when bots.disclose says computer players are named.
    const computer = view.players.some((p) => p.seat === other.seat && p.isBot);
    const shown: OtherShown = { seat: other.seat, letter: other.letter, computer };
    if (hud.scores === 'all' && other.score !== undefined) shown.score = other.score;
    const otherHealth = settings.starvation.enabled && hud.othersHealth ? health(other.health) : undefined;
    if (otherHealth) shown.health = otherHealth;
    if (hud.cleaned === 'all' && other.cleaned !== undefined) shown.cleaned = other.cleaned;
    if (shown.score !== undefined || shown.health || shown.cleaned !== undefined) model.others.push(shown);
  }

  // `allowed` is the engine's word on the seat's role; a player who is out cannot press it either.
  const punish = own['punish'] as { allowed?: boolean; readyInTicks?: number } | undefined;
  if (settings.punishment.enabled && punish?.allowed && own.alive) {
    model.punish = { key: keyLabel(settings.punishment.key), readyInSeconds: Math.ceil((punish.readyInTicks ?? 0) / second) };
  }
  const frozen = own['frozenTicks'];
  if (typeof frozen === 'number' && frozen > 0) model.frozenSeconds = Math.ceil(frozen / second);
  return model;
}

/**
 * True when no orchard can grow an orange now: the trash in the rivers that feed each one is over
 * the growth rule's limit (the engine's own rule, growthAllows, counts the same trash).
 */
export function growthStopped(settings: Settings, layout: Layout, items: readonly PublicItem[]): boolean {
  const limit = growthLimit(settings);
  if (!Number.isFinite(limit) || layout.orchards.length === 0) return false;
  const held = new Map<number, number>();
  for (const item of items) {
    if (item.kind !== 'trash') continue;
    const region = layout.regionOfCell[cellIndex(layout, Math.round(item.x), Math.round(item.y))] ?? -1;
    if (region >= 0) held.set(region, (held.get(region) ?? 0) + 1);
  }
  return layout.orchards.every((orchard) => layout.regions[orchard]!.feeds.reduce((sum, river) => sum + (held.get(river) ?? 0), 0) > limit);
}

/** The growth note's words: the oranges have stopped, and why (with the number when the rule has one). */
export function growthNoteWords(settings: Settings): string {
  const growth = settings.oranges.growth;
  const why = growth.mode === 'limit' ? `The river holds more than ${growth.maxTrash} ${growth.maxTrash === 1 ? 'piece' : 'pieces'} of trash.` : 'The river holds too much trash.';
  return `The oranges have stopped growing. ${why}`;
}

/** "1 point", "12 points". */
export function points(n: number): string {
  return `${n} ${n === 1 || n === -1 ? 'point' : 'points'}`;
}

/** "4:05", "0:09". */
export function clockText(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** A short key that changes whenever anything the HUD shows changes, so it can skip other updates. */
export function hudKey(model: HudModel): string {
  return JSON.stringify(model);
}
