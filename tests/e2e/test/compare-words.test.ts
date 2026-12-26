// The side by side of the browsers suite compares the words of each screen between engines
// (browsers/support/words.ts). Only the lobby's hidden letter labels on play screens may lose
// their space in WebKit; every other space counts, and research screens are compared as they are.
import { describe, expect, it } from 'vitest';
import { comparableWords } from '../browsers/support/words.js';

const same = (key: string, a: string, b: string) => comparableWords(key, a) === comparableWords(key, b);

describe('the words compared between engines', () => {
  it('leaves digits out on every screen', () => {
    expect(same('09-waiting', 'You have waited 2 minutes.', 'You have waited 13 minutes.')).toBe(true);
    expect(same('play-09-lobby-creator', 'Players, 1 of 4', 'Players, 2 of 4')).toBe(true);
  });

  it('counts a missing or extra space on a research screen', () => {
    expect(same('01-consent', 'I agree to take part', 'I agreeto take part')).toBe(false);
    expect(same('15-after-the-game', 'Next', 'Next ')).toBe(false);
    // The lobby's pattern is allowed for on play screens only.
    expect(same('10-group-ready', 'B B: Kim', 'B B:Kim')).toBe(false);
  });

  it("allows for WebKit's dropped space after the lobby's hidden letter label on play screens", () => {
    const chromium = 'Players, 2 of 4 A A: Player A, starts the games B B: Samira (you), ready C C: Computer player: People-like';
    const webkit = 'Players, 2 of 4 A A:Player A, starts the games B B:Samira (you), ready C C:Computer player: People-like';
    expect(same('play-11-lobby-member', chromium, webkit)).toBe(true);
  });

  it('counts every other missing or extra space on a play screen', () => {
    expect(same('play-08-create', 'Copy the link', 'Copy thelink')).toBe(false);
    expect(same('play-09-lobby-creator', 'Computer player: People-like', 'Computer player:People-like')).toBe(false);
    expect(same('play-11-lobby-member', 'Kim starts the next game', 'Kimstarts the next game')).toBe(false);
  });
});
