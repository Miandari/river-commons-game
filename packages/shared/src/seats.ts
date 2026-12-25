// Which seats the people of a group take (SPEC 9 "Waiting"). A condition's own computer players
// keep their seats; the people fill the others. With punishment.who: leader the leader's seat is
// filled first, so a group smaller than the game (start_smaller, fill_bots) always has a person
// as its leader.
import type { Settings } from '@river/engine';

type SeatRules = Pick<Settings, 'group' | 'bots' | 'punishment'>;

/** The seats people play, in the order a group fills them: the leader's seat first (who: leader), then the lowest. */
export function peopleSeats(settings: SeatRules): number[] {
  const bots = new Set(settings.bots.seats.map((b) => b.seat));
  const seats = Array.from({ length: settings.group.size }, (_, i) => i + 1).filter((seat) => !bots.has(seat));
  const p = settings.punishment;
  if (!p.enabled || p.who !== 'leader' || !seats.includes(p.leaderSeat)) return seats;
  return [p.leaderSeat, ...seats.filter((seat) => seat !== p.leaderSeat)];
}

/** The fewest people start_smaller may start a game with (group.min counts the condition's computer players). */
export function fewestPeople(settings: SeatRules): number {
  const needed = peopleSeats(settings).length;
  return Math.min(needed, Math.max(1, settings.group.min - settings.bots.seats.length));
}

/** Every seat played in a game of `people` people with no seats filled by bots (start_smaller), in seat order. */
export function seatsOfSmallestGame(settings: SeatRules, people = fewestPeople(settings)): number[] {
  const seats = [...settings.bots.seats.map((b) => b.seat), ...peopleSeats(settings).slice(0, people)];
  return seats.sort((a, b) => a - b);
}
