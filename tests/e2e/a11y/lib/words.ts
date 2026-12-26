// The word rules every screen is read against (SPEC 11, and docs/PLAY.md section 1 for the play
// site): no em dash, no dash between words, no exclamation mark, no emoji, and none of the words
// that would tell people what is being studied. Pure, so the rules are tested on their own
// (tests/e2e/test/play-words.test.ts).

export const WORD_RULES: Array<{ rule: string; re: RegExp }> = [
  { rule: 'em dash', re: /\u2014/ },
  { rule: 'dash between words', re: /\s[\u2013-]\s|--/ },
  { rule: 'exclamation mark', re: /!/ },
  { rule: 'emoji', re: /\p{Extended_Pictographic}|\uFE0F/u },
  {
    rule: 'loaded word',
    re: /\b(co-?operat\w*|fair|fairly|fairness|unfair\w*|punish\w*|commons|sanction\w*|penal\w*|selfish\w*|greed\w*|altruis\w*|defect\w*|free[- ]?rid\w*|tragedy|moral\w*|cheat\w*|betray\w*)\b/i,
  },
];

/**
 * Words a rule lets one place say, by where the text is (the page probe's short path, such as
 * "main > div > p.quiet.play-credit"). The play site's credit line (`.play-credit`, on its first page
 * and its phone page) says what the original game was made to study ("to study cooperation between
 * AI agents"): that word is about the original research, not the visitor's game. Every other loaded
 * word stays a failure there, and the word stays a failure everywhere else.
 */
export const WORD_ALLOWED: Array<{ rule: string; where: RegExp; word: RegExp }> = [
  { rule: 'loaded word', where: /(^|[\s.>])p\.(?:[\w-]+\.)*play-credit(?![\w-])/, word: /^cooperation$/i },
];

/** The rules a text breaks, each with its first match that the place may not say. */
export function wordProblems(text: string, where: string): Array<{ rule: string; match: string }> {
  const problems: Array<{ rule: string; match: string }> = [];
  for (const { rule, re } of WORD_RULES) {
    const allowed = WORD_ALLOWED.filter((a) => a.rule === rule && a.where.test(where));
    const all = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
    const match = [...text.matchAll(all)].find((m) => !allowed.some((a) => a.word.test(m[0])));
    if (match) problems.push({ rule, match: match[0] });
  }
  return problems;
}
