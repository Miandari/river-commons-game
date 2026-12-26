// The names people may type in a friends' game. Shown only to the players of that game and never
// saved. Letters and marks of any script, digits, spaces and ' - . are allowed, so that every
// language's names work, but nothing that can hide, reorder or fake the text around it.

/** The longest name, in characters as a person counts them (grapheme clusters). */
export const NAME_MAX = 16;
/** The longest name the server reads before normalising it. */
export const NAME_INPUT_MAX = 64;
/** The most marks (accents, vowel signs) after one letter or digit. */
const MARKS_MAX = 2;

export const NAME_PROBLEM = `A name can have only letters, numbers, spaces, apostrophes, hyphens and full stops, up to ${NAME_MAX} characters.`;
/** A name another member of the game has already, or one that looks the same. */
export const NAME_TAKEN = 'Another player in this group has this name. Please choose another one.';
/** A name that looks like one of the page's own labels. */
export const NAME_RESERVED = 'A name cannot be Player and a letter, or have the word computer in it.';

/** Hangul fillers: letters to Unicode, but they show as nothing. */
const FILLERS = new Set(['\u3164', '\u115F', '\u1160', '\uFFA0']);
/** Code points that show as nothing (the joiner U+034F, variation selectors and the like), and the Arabic tatweel, which only stretches a line. */
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\u0640]/u;
const LETTER_OR_DIGIT = /^[\p{L}\p{N}]$/u;
const MARK = /^\p{M}$/u;
const SIGN = /^[ '\-.]$/u;

export type NameResult = { ok: true; name: string | null } | { ok: false; problem: string };

/**
 * A typed name made plain (Unicode NFC, trimmed, runs of spaces made one) and checked. An empty
 * name is no name (null). Two players may share a name: their letters tell them apart.
 */
export function normalizeName(input: string): NameResult {
  if (input.length > NAME_INPUT_MAX) return { ok: false, problem: NAME_PROBLEM };
  const name = input.normalize('NFC').trim().replace(/ {2,}/g, ' ');
  if (name === '') return { ok: true, name: null };
  let marks = 0;
  let base = false;
  let letters = 0;
  for (const char of name) {
    if (FILLERS.has(char) || INVISIBLE.test(char)) return { ok: false, problem: NAME_PROBLEM };
    if (LETTER_OR_DIGIT.test(char)) {
      base = true;
      marks = 0;
      letters += 1;
    } else if (MARK.test(char)) {
      marks += 1;
      if (!base || marks > MARKS_MAX) return { ok: false, problem: NAME_PROBLEM };
    } else if (SIGN.test(char)) {
      base = false;
    } else {
      return { ok: false, problem: NAME_PROBLEM };
    }
  }
  if (letters === 0 || graphemes(name) > NAME_MAX) return { ok: false, problem: NAME_PROBLEM };
  return { ok: true, name };
}

function graphemes(text: string): number {
  let n = 0;
  for (const _ of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) n += 1;
  return n;
}

/**
 * Why a normalised name cannot be shown next to the others in a game, or null when it can: it
 * looks like another member's name (case, accents and Cyrillic or Greek look-alikes of Latin
 * letters aside), or like the page's labels ("Player B", "Computer player").
 */
export function nameClash(name: string, others: readonly (string | null)[]): string | null {
  const key = nameKey(name);
  if (/^player \p{L}$/u.test(key) || key.includes('computer')) return NAME_RESERVED;
  if (others.some((other) => other !== null && nameKey(other) === key)) return NAME_TAKEN;
  return null;
}

/** Latin letters that Cyrillic and Greek letters look like, for comparing names only. */
const LOOK_ALIKES: Record<string, string> = {
  а: 'a', в: 'b', е: 'e', ё: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x', і: 'i', ј: 'j', ѕ: 's',
  α: 'a', β: 'b', ε: 'e', ζ: 'z', η: 'h', ι: 'i', κ: 'k', μ: 'm', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x',
};

/** A name as it is compared: lower case, without marks, look-alike letters made Latin. */
function nameKey(name: string): string {
  const plain = name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  return [...plain].map((char) => LOOK_ALIKES[char] ?? char).join('');
}
