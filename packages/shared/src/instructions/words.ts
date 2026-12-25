// Phrases the pages and the quiz share, so a rule is worded the same way everywhere.
// Every number comes from the settings.
import { revivesEachRound, type MapDef, type Settings } from '@river/engine';
import { count, listAnd, num, seatLetter, secondsRange } from '../text.js';

/** "+1 point", "no points", "takes away 2 points". */
export function pointsFor(points: number, action: string): string {
  if (points === 0) return `${action} gives no points.`;
  if (points > 0) return `${action} gives you +${count(points, 'point')}.`;
  return `${action} takes away ${count(-points, 'point')}.`;
}

/** "5 pieces of trash", "1 piece of trash". */
export function trashCount(n: number): string {
  return count(n, 'piece of trash', 'pieces of trash');
}

/** "every 1 to 2 seconds". */
export function every(interval: { min: number; max: number }): string {
  return `every ${secondsRange(interval.min, interval.max)}`;
}

/** How the text names the trash an orchard counts: its one river, or several rivers together. */
export interface Rivers {
  /** "the river" or "the rivers" */
  the: string;
  /** "holds" or "hold" */
  holds: string;
  /** "it" or "them" */
  them: string;
}

export function riversCounted(map: MapDef): Rivers {
  const several = map.rivers.length > 1 && map.orchards.some((o) => (o.rivers?.length ?? map.rivers.length) > 1);
  return several ? { the: 'the rivers', holds: 'hold', them: 'them' } : { the: 'the river', holds: 'holds', them: 'it' };
}

/** The growth rule in one or two sentences. */
export function growthRule(s: Settings, r: Rivers): string[] {
  const g = s.oranges.growth;
  switch (g.mode) {
    case 'always':
      return [`Trash in ${r.the} does not change how oranges grow.`];
    case 'limit':
      if (g.maxTrash === 0) {
        return [`This happens only while ${r.the} ${r.holds} no trash at all.`, `When there is any trash in ${r.them}, no new oranges grow.`];
      }
      return [`This happens only while ${r.the} ${r.holds} ${trashCount(g.maxTrash)} or fewer.`, `When ${r.the} ${r.holds} more, no new oranges grow.`];
    case 'linear': {
      const full = g.fullAtTrash === 0 ? `With no trash in ${r.the}` : `With ${trashCount(g.fullAtTrash)} or fewer in ${r.the}`;
      return [
        `The more trash there is in ${r.the}, the less often new oranges grow.`,
        `${full} they grow at the full rate. With ${num(g.zeroAtTrash)} pieces or more, none grow.`,
      ];
    }
  }
}

/** What eating an orange does to health. */
export function orangeHealth(s: Settings): string {
  const { onOrange, maxHealth } = s.starvation;
  if (onOrange.mode === 'add') return `Eating an orange adds ${num(onOrange.amount)} health, up to ${num(maxHealth)}.`;
  if (onOrange.amount === maxHealth) return `Eating an orange sets your health back to ${num(maxHealth)}.`;
  return `Eating an orange brings your health up to ${num(onOrange.amount)} if it is lower.`;
}

/** Whether a player who is out plays again in the next round (several rounds, revived, whenOut watch). */
export function backNextRound(s: Settings): boolean {
  return s.rounds.count > 1 && revivesEachRound(s);
}

/** How long being out lasts. With whenOut: leave, leaving is for good. */
export function outFor(s: Settings): string {
  return backNextRound(s) ? 'until the next round starts' : 'for the rest of the game';
}

/** "the space bar", "the P key". */
export function keyName(key: string): string {
  if (key === 'Space') return 'the space bar';
  const letter = /^Key([A-Z])$/.exec(key) ?? /^Digit([0-9])$/.exec(key);
  return `the ${letter ? letter[1] : key} key`;
}

/** "That player cannot move for 3 seconds and loses 2 points." pieces, or [] for no effect. */
export function punishEffects(s: Settings): string[] {
  const e = s.punishment.effect;
  const effects: string[] = [];
  if (e.points > 0) effects.push(`loses ${count(e.points, 'point')}`);
  if (e.health > 0) effects.push(`loses ${num(e.health)} health`);
  if (e.freezeSeconds > 0) effects.push(`cannot move for ${count(e.freezeSeconds, 'second')}`);
  return effects;
}

/** "It costs you 1 point." / "It costs player A nothing." */
export function punishCost(s: Settings): string {
  const c = s.punishment.cost;
  const costs = [...(c.points > 0 ? [count(c.points, 'point')] : []), ...(c.health > 0 ? [`${num(c.health)} health`] : [])];
  const whom = s.punishment.who === 'leader' ? `player ${seatLetter(s.punishment.leaderSeat)}` : 'you';
  return `It costs ${whom} ${costs.length ? listAnd(costs) : 'nothing'}.`;
}

/** Who may press the punishment key: "You" or "Player A". */
export function punisher(s: Settings): string {
  return s.punishment.who === 'leader' ? `Player ${seatLetter(s.punishment.leaderSeat)}` : 'You';
}

/** What stops a moving character: "an edge", or "an edge or a wall" on maps with inner walls. */
export function stopsAt(map: MapDef): string {
  return map.walls.length ? 'an edge or a wall' : 'an edge';
}

/**
 * The punishment range (centre to centre, in world units) as a participant can judge it on the
 * field, which has no grid: in character widths, rounded to a whole or half number, at least half.
 */
export function reachWidths(s: Settings): number {
  const widths = s.punishment.range / (2 * s.sizes.playerRadius);
  return Math.max(0.5, Math.round(widths * 2) / 2);
}

/** "about two character widths", "about one and a half character widths", "about half a character width". */
export function reach(widths: number): string {
  const whole = Math.floor(widths);
  const half = widths - whole >= 0.5;
  if (whole === 0) return 'about half a character width';
  const number = `${SMALL[whole] ?? num(whole)}${half ? ' and a half' : ''}`;
  return `about ${number} character ${whole === 1 && !half ? 'width' : 'widths'}`;
}

/** Whether every orchard sits below every river, as on the 2023 field. */
export function orchardsBelowRivers(map: MapDef): boolean {
  const lowestRiver = Math.min(...map.rivers.map((r) => r.yMin));
  const highestOrchard = Math.max(...map.orchards.map((o) => o.yMax));
  return highestOrchard < lowestRiver;
}

const SMALL = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

/** "an orchard", "two orchards", "12 orchards". */
export function howMany(n: number, one: string, many: string): string {
  if (n === 1) return `${/^[aeiou]/.test(one) ? 'an' : 'a'} ${one}`;
  return `${SMALL[n] ?? n} ${many}`;
}
