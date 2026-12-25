// Who plays which seat in a new game. The queue makes a plan when a group is ready; the game room
// turns it into the game row, the engine's seats and the seated sessions.
import { randomInt } from 'node:crypto';
import type { BotConfig, SeatSpec, Settings } from '@river/engine';
import { peopleSeats } from '@river/shared';

export interface PlannedPerson {
  sessionId: string;
  seat: number;
}

export interface PlannedBot {
  seat: number;
  bot: BotConfig;
}

export interface GamePlan {
  studyId: string;
  conditionId: string;
  people: PlannedPerson[];
  bots: PlannedBot[];
}

/** The condition's computer players (bots.seats), which keep their seats in every game. */
export function conditionBots(settings: Settings): PlannedBot[] {
  return settings.bots.seats.map(({ seat, ...config }) => ({ seat, bot: structuredClone(config) as BotConfig }));
}

export interface PlanOptions {
  /** Fills every seat left empty with this computer player (fill_bots). */
  fill: BotConfig | null;
  /** A whole number from 0 to below `max`; crypto's randomInt by default. */
  pick?: (max: number) => number;
}

/**
 * The plan for a group. The condition's bots keep their seats; the people take the seats left in
 * the order `peopleSeats` gives (a punishment leader's seat first, then the lowest), so that a
 * group smaller than the game always has a person as its leader. Who gets which of those seats
 * is random, so that a seat (and a leader seat) says nothing about who waited longest; with
 * `fill`, the other empty seats get computer players.
 */
export function planGroup(studyId: string, conditionId: string, settings: Settings, sessionIds: readonly string[], options: PlanOptions): GamePlan {
  const seats = peopleSeats(settings);
  if (sessionIds.length > seats.length) throw new Error(`A game of ${conditionId} has ${seats.length} seats for people, not ${sessionIds.length}.`);
  const pick = options.pick ?? ((max: number) => randomInt(max));
  const order = shuffled(sessionIds, pick);
  const people = order.map((sessionId, i) => ({ sessionId, seat: seats[i]! }));
  const bots = conditionBots(settings);
  if (options.fill) {
    for (const seat of seats.slice(order.length)) bots.push({ seat, bot: structuredClone(options.fill) });
  }
  return { studyId, conditionId, people, bots };
}

/** The engine's seats for a plan, in seat order. People start not connected. */
export function seatSpecs(plan: GamePlan): SeatSpec[] {
  const specs: SeatSpec[] = [...plan.people.map((p) => ({ seat: p.seat })), ...plan.bots.map((b) => ({ seat: b.seat, bot: structuredClone(b.bot) }))];
  return specs.sort((a, b) => a.seat - b.seat);
}

/** The letter of each seat: A, B, C... in seat order, as the engine gives them. */
export function lettersBySeat(specs: readonly SeatSpec[]): Map<number, string> {
  return new Map([...specs].sort((a, b) => a.seat - b.seat).map((s, i) => [s.seat, String.fromCharCode(65 + i)]));
}

function shuffled<T>(items: readonly T[], pick: (max: number) => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = pick(i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}
