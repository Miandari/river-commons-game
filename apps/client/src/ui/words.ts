// Numbers in plain words for the screens. A number and its word are joined by a no-break space, so
// a line never ends between "8" and "minutes".

const NBSP = '\u00a0';

/** 75 -> "1 minute 15 seconds", 480 -> "8 minutes", 1 -> "1 second". */
export function duration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  const parts = [minutes > 0 ? plural(minutes, 'minute') : null, rest > 0 || minutes === 0 ? plural(rest, 'second') : null];
  return parts.filter(Boolean).join(' ');
}

/** 40 -> "less than a minute", 75 -> "1 minute", 480 -> "8 minutes": a time that needs no ticking clock. */
export function wholeMinutes(totalSeconds: number): string {
  const minutes = Math.floor(Math.max(0, totalSeconds) / 60);
  return minutes === 0 ? 'less than a minute' : plural(minutes, 'minute');
}

export function plural(n: number, word: string, many = `${word}s`): string {
  return `${n}${NBSP}${n === 1 ? word : many}`;
}
