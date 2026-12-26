// How the side by side (compare.spec.ts) compares the words of one screen in two engines. Kept free
// of the DOM, so the e2e workspace's unit tests can check it (test/compare-words.test.ts).

/** Counts and times differ from moment to moment (seconds left, minutes waited), so digits are left out. */
export const digits = (text: string): string => text.replace(/\d+/g, '#');

/**
 * Each row of a play lobby's list of players starts with the player's dot ("B") and a visually
 * hidden label ("B: ") before the name. WebKit's innerText drops the space at the end of that
 * label ("B B:Kim"), which nobody sees or hears differently, so it is put back here. Only that
 * pattern is changed: any other space that is missing or extra still counts.
 */
const LOBBY_LETTER_LABEL = /\b([A-Z]) \1:(?=\S)/g;

/** The words of the screen `key` as they are compared: digits left out, and on play screens the lobby's letter labels allowed for. */
export function comparableWords(key: string, text: string): string {
  const plain = digits(text);
  return key.startsWith('play-') ? plain.replace(LOBBY_LETTER_LABEL, '$1 $1: ') : plain;
}
