// The short codes of friends' games: 8 characters from 15 that are hard to mistake for others
// (no 0 or O, no 1 or I, no S or 5), read without case, spaces or dashes. An invite link is
// <origin>/j/<code>; the code field also takes a whole link.

/** The symbols of a code: the numbers 2 to 9 and the letters F, K, M, R, T, W and Y. */
export const CODE_ALPHABET = '23456789FKMRTWY';
export const CODE_LENGTH = 8;

/** The path of an invite link: /j/<code>. */
export const INVITE_PATH = '/j/';

/** A code as the server keeps it (8 capitals and digits), or null when `input` is not one. Takes a whole invite link too. */
export function normalizeCode(input: string): string | null {
  let text = input.trim();
  const at = text.indexOf(INVITE_PATH);
  if (at >= 0) text = text.slice(at + INVITE_PATH.length).split(/[/?#]/)[0] ?? '';
  const code = text.replace(/[\s-]+/g, '').toUpperCase();
  if (code.length !== CODE_LENGTH) return null;
  for (const symbol of code) if (!CODE_ALPHABET.includes(symbol)) return null;
  return code;
}

/** "K7RW 3F9M": a code in two groups of four, for the eye. */
export function formatCode(code: string): string {
  return `${code.slice(0, 4)} ${code.slice(4)}`;
}

/** "K 7 R W 3 F 9 M": a code spelled out, for a screen reader. */
export function spellCode(code: string): string {
  return [...code].join(' ');
}

/** The invite link for a code on a site (the browser passes location.origin). */
export function inviteLink(origin: string, code: string): string {
  return `${origin.replace(/\/+$/, '')}${INVITE_PATH}${code}`;
}
