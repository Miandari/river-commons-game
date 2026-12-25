// Small helpers for writing plain sentences: numbers, plurals, lists and durations.

/** A number as a person writes it: up to two decimals, no trailing zeros. */
export function num(value: number): string {
  return String(Math.round(value * 100) / 100);
}

/** "1 point", "2 points", "1.5 seconds". */
export function count(value: number, one: string, many = `${one}s`): string {
  return `${num(value)} ${Math.abs(value) === 1 ? one : many}`;
}

/** "a", "a and b", "a, b and c" */
export function listAnd(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** "1 to 2 seconds", or "2 seconds" when both ends are the same. */
export function secondsRange(min: number, max: number): string {
  return min === max ? count(min, 'second') : `${num(min)} to ${count(max, 'second')}`;
}

/** "5 minutes", "2.5 minutes", "90 seconds". */
export function duration(seconds: number): string {
  if (seconds >= 60 && seconds % 60 === 0) return count(seconds / 60, 'minute');
  if (seconds > 60 && seconds % 30 === 0) return count(seconds / 60, 'minute');
  return count(seconds, 'second');
}

/** "a 5-second countdown" style adjective: "5-second". */
export function secondsAdjective(seconds: number): string {
  return `${num(seconds)}-second`;
}

/** The capital letter shown for a seat (A for seat 1), as the engine assigns them. */
export function seatLetter(seat: number): string {
  return String.fromCharCode(64 + seat);
}
