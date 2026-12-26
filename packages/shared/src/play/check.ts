// Checks that the play file and its rules' conditions work together (docs/PLAY.md section 3):
// the play site's rules leave no place for the research-only parts (punishment, several rounds,
// leaving when out, hidden or fixed computer players), every group fits every rule, every
// computer player works under every rule, and every page can be built for every way of playing.
// Pure: the caller loads the files.
import { checkReferences, checkSettings, getBotPolicy, listBotPolicies, listOr, type SettingsInput } from '@river/engine';
import type { ConditionRules, PageId } from '../instructions/types.js';
import { practiceProblems } from '../study/conditions.js';
import { placeholders } from '../templates.js';
import type { PlayFile } from './schema.js';
import { NOTICE_PLACEHOLDERS, playPages, type PlayPageOptions } from './study.js';
import type { PlayMode } from '../protocol/play.js';

export interface PlayReport {
  problems: string[];
  warnings: string[];
}

/** Pages the play site never shows: there is no pay and no punishment key. */
const NEVER_PAGES: readonly PageId[] = ['pay', 'punishment'];
/** A computer player that only eats needs no hungerBelow to eat. */
const ONLY_EATS = 'greedy';

/** Words that must not appear on play screens; a warning names them. */
const FORBIDDEN = [
  { id: 'em_dash', pattern: /\u2014/, what: 'an em dash' },
  // A hyphen or en dash with a space on each side is a dash between words, as the a11y check reads it.
  { id: 'dash', pattern: /\s[\u2013-]\s|--/, what: 'a dash between words' },
  { id: 'exclamation', pattern: /!/, what: 'an exclamation mark' },
  { id: 'cooperate', pattern: /\bcooperat/i, what: 'the word cooperate' },
  { id: 'fair', pattern: /\bfair/i, what: 'the word fair' },
  { id: 'punish', pattern: /\bpunish/i, what: 'the word punish' },
  { id: 'commons', pattern: /\bcommons\b/i, what: 'the word commons' },
] as const;

export type ForbiddenId = (typeof FORBIDDEN)[number]['id'];

/**
 * What the play screens must not say, in a text: an em dash or a dash between words, an
 * exclamation mark, cooperate, fair, punish, commons. `allow` lets a text use some of them (the
 * credit line may say what the original game was made to study).
 */
export function forbiddenWords(text: string, allow: readonly ForbiddenId[] = []): string[] {
  return FORBIDDEN.filter((f) => !allow.includes(f.id) && f.pattern.test(text)).map((f) => f.what);
}

/** The credit describes the research the original game was made for, so it may say cooperation; nothing else on the play site may. */
export const CREDIT_ALLOWS: readonly ForbiddenId[] = ['cooperate'];

/** Every way of playing a rule's pages are built for: solo, and each friends' size with and without fill. */
export function playModes(play: PlayFile, size: number): Array<{ mode: PlayMode; options: Omit<PlayPageOptions, 'overrides'>; label: string }> {
  const modes: Array<{ mode: PlayMode; options: Omit<PlayPageOptions, 'overrides'>; label: string }> = [{ mode: 'solo', options: { size }, label: 'solo' }];
  for (const n of play.friends.sizes) {
    if (n < 2 || n > size) continue;
    modes.push({ mode: 'friends', options: { size: n, fill: true }, label: `friends of ${n} with computer players` });
    modes.push({ mode: 'friends', options: { size: n, fill: false }, label: `friends of ${n} without computer players` });
  }
  return modes;
}

/** Checks the play file against its rules' loaded conditions (by condition id). */
export function checkPlay(play: PlayFile, conditions: ReadonlyMap<string, ConditionRules>): PlayReport {
  const problems: string[] = [];
  const warnings: string[] = [];
  const rules = play.rules.flatMap((rule, i) => {
    const condition = conditions.get(rule.condition);
    return condition ? [{ rule, i, condition }] : [];
  });
  const largestFriends = Math.max(...play.friends.sizes);

  for (const { rule, i, condition } of rules) {
    const s = condition.settings;
    const where = `rules[${i + 1}].condition: the condition "${rule.condition}"`;
    if (s.punishment.enabled) problems.push(`${where} turns punishment on; the play site has no page or key for it, so set punishment.enabled to false`);
    if (s.rounds.count !== 1) problems.push(`${where} has ${s.rounds.count} rounds; play games have one round, so set rounds.count to 1`);
    if (s.starvation.enabled && s.starvation.whenOut !== 'watch') {
      problems.push(`${where} has starvation.whenOut: ${s.starvation.whenOut}, whose words speak of the next part of a study; use watch`);
    }
    if (!s.bots.disclose) problems.push(`${where} hides which players are computers; computer players are always labelled on the play site, so set bots.disclose to true`);
    if (s.bots.seats.length) problems.push(`${where} seats computer players (bots.seats); the play file decides them, so leave bots.seats empty`);
    if (s.group.size < largestFriends) problems.push(`${where} has group.size ${s.group.size}, but friends.sizes allows games of ${largestFriends}; raise group.size or lower friends.sizes`);
  }

  // Groups: one kind per seat after the person's, under every rule.
  const kinds = new Set(Object.keys(play.kinds));
  play.solo.presets.forEach((preset, i) => {
    const where = `solo.presets[${i + 1}] ("${preset.id}")`;
    const hasSeats = preset.seats !== undefined;
    const hasSurprise = preset.surprise !== undefined;
    if (hasSeats === hasSurprise) {
      problems.push(`${where}: needs either seats (one kind per seat) or surprise (kinds to draw from), not ${hasSeats ? 'both' : 'neither'}`);
      return;
    }
    for (const kind of [...(preset.seats ?? []), ...(preset.surprise ?? [])]) {
      if (!kinds.has(kind)) problems.push(`${where}: names the kind "${kind}", which kinds does not have; known kinds are ${listOr([...kinds])}`);
    }
    if (preset.seats) {
      for (const { rule, condition } of rules) {
        const others = condition.settings.group.size - 1;
        if (preset.seats.length !== others) {
          problems.push(`${where}: lists ${preset.seats.length} seats, but the rules "${rule.id}" have ${others} seats besides the person's; list exactly ${others}`);
        }
      }
    }
  });
  const presetIds = new Set(play.solo.presets.map((p) => p.id));
  play.friends.fill.forEach((id, i) => {
    if (!presetIds.has(id)) problems.push(`friends.fill[${i + 1}]: there is no group "${id}" in solo.presets`);
  });
  const smallest = Math.min(...rules.map((r) => r.condition.settings.group.size));
  play.friends.sizes.forEach((n, i) => {
    if (n < 2 || (rules.length && n > smallest)) problems.push(`friends.sizes[${i + 1}]: is ${n}; a game with friends has 2 to ${rules.length ? smallest : 'group.size'} players`);
  });

  // Computer players: each works under every rule; hungerBelow only means something with health.
  for (const [id, kind] of Object.entries(play.kinds)) {
    const where = `kinds.${id}`;
    if (!getBotPolicy(kind.bot.policy)) {
      problems.push(`${where}.bot.policy: there is no computer player "${kind.bot.policy}"; known ones are ${listOr(listBotPolicies())}`);
      continue;
    }
    for (const { rule, condition } of rules) {
      const s = condition.settings;
      const health = s.starvation.enabled;
      if (health && kind.hungerBelow !== undefined && kind.hungerBelow > s.starvation.maxHealth) {
        problems.push(`${where}.hungerBelow: is ${kind.hungerBelow}, above the rules "${rule.id}"'s maxHealth (${s.starvation.maxHealth}), so it would eat all the time`);
      }
      const seat = { seat: 2, ...kind.bot, ...(health && kind.hungerBelow !== undefined ? { hungerBelow: kind.hungerBelow } : {}) };
      const checked = checkSettings({ ...(structuredClone(s) as SettingsInput), bots: { ...s.bots, seats: [seat] } });
      const found = checked.ok ? checkReferences(checked.value, condition.map) : checked.problems;
      for (const p of found) problems.push(`${where}: does not work under the rules "${rule.id}": ${p}`);
      if (health && kind.hungerBelow === undefined && kind.bot.policy !== ONLY_EATS && s.starvation.lossPerSecond > 0) {
        const seconds = Math.round(s.starvation.startHealth / s.starvation.lossPerSecond);
        warnings.push(`${where}: has no hungerBelow, so under the rules "${rule.id}" it may run out of health after about ${seconds} seconds; give it one (for example 10)`);
      }
    }
  }

  // Pages: never pay or punishment; every page built for every way of playing.
  play.instructions.pages.forEach((page, i) => {
    if (NEVER_PAGES.includes(page)) problems.push(`instructions.pages[${i + 1}]: the play site has no "${page}" page; leave it out`);
  });
  const shown = new Map<PageId, Map<string, string>>();
  for (const { rule, condition } of rules) {
    // The demo scenes depend on the rules only, so they are made (and checked) once per rule.
    playModes(play, condition.settings.group.size).forEach((way, n) => {
      let built;
      try {
        built = playPages(condition, play.instructions, way.mode, way.options, n === 0);
      } catch (error) {
        problems.push(`instructions: the pages for the rules "${rule.id}", ${way.label}, could not be made: ${error instanceof Error ? error.message : String(error)}`);
        return;
      }
      for (const warning of built.warnings) warnings.push(`instructions for the rules "${rule.id}", ${way.label}: ${warning}`);
      const plain = playPages(condition, { pages: play.instructions.pages, overrides: {} }, way.mode, way.options, false);
      for (const page of built.pages) {
        for (const what of forbiddenWords([page.title, ...page.body].join(' '))) warnings.push(`instructions: the "${page.id}" page for the rules "${rule.id}", ${way.label}, has ${what}`);
      }
      for (const page of plain.pages) {
        let texts = shown.get(page.id);
        if (!texts) shown.set(page.id, (texts = new Map()));
        texts.set(`the rules "${rule.id}", ${way.label}`, JSON.stringify([page.title, page.body]));
      }
    });
  }
  for (const page of Object.keys(play.instructions.overrides) as PageId[]) {
    const texts = shown.get(page);
    if (!texts || !play.instructions.pages.includes(page)) {
      warnings.push(`instructions.overrides.${page}: no rule shows the "${page}" page, so this text is never used`);
      continue;
    }
    const entries = [...texts];
    const other = entries.find(([, text]) => text !== entries[0]![1]);
    if (other) warnings.push(`instructions.overrides.${page}: ${entries[0]![0]} and ${other[0]} would show different text on this page, but your text is shown to both`);
  }

  for (const { rule, condition } of rules) {
    for (const p of practiceProblems(play.practice, condition)) problems.push(`practice: the practice round does not fit the rules "${rule.id}": ${p}`);
  }

  // The notice.
  play.notice.body.forEach((line, i) => {
    const unknown = placeholders(line).filter((name) => !(NOTICE_PLACEHOLDERS as readonly string[]).includes(name));
    if (unknown.length) problems.push(`notice.body[${i + 1}]: uses ${unknown.map((n) => `{${n}}`).join(', ')}; the only placeholder is {keepDays}`);
  });
  if (play.notice.link && !isHttps(play.notice.link.url)) problems.push('notice.link.url: must be a full web address that starts with https://');

  // The credit: its link is a part of its own words.
  const credit = play.credit;
  if (credit?.link) {
    if (!isHttps(credit.link.url)) problems.push('credit.link.url: must be a full web address that starts with https://');
    const at = credit.text.indexOf(credit.link.text);
    if (at < 0) problems.push(`credit.link.text: "${credit.link.text}" must be a part of credit.text, which it turns into a link`);
    else if (credit.text.indexOf(credit.link.text, at + 1) >= 0) problems.push(`credit.link.text: "${credit.link.text}" is in credit.text more than once; make it a part that is there once`);
  }

  // Words people read.
  const texts: Array<[string, string]> = [
    ['name', play.name],
    ['description', play.description],
    ['notice.title', play.notice.title],
    ...play.notice.body.map((line, i): [string, string] => [`notice.body[${i + 1}]`, line]),
    ...(play.notice.link ? [['notice.link.text', play.notice.link.text] as [string, string]] : []),
    ...play.rules.flatMap((r, i): Array<[string, string]> => [[`rules[${i + 1}].label`, r.label], [`rules[${i + 1}].description`, r.description]]),
    ...Object.entries(play.kinds).flatMap(([id, k]): Array<[string, string]> => [[`kinds.${id}.label`, k.label], [`kinds.${id}.about`, k.about]]),
    ...play.solo.presets.flatMap((p, i): Array<[string, string]> => [[`solo.presets[${i + 1}].label`, p.label], [`solo.presets[${i + 1}].description`, p.description]]),
  ];
  for (const [field, text] of texts) for (const what of forbiddenWords(text)) warnings.push(`${field}: has ${what}; play screens use short plain sentences without it`);
  if (credit) {
    for (const what of forbiddenWords(credit.text, CREDIT_ALLOWS)) warnings.push(`credit.text: has ${what}; play screens use short plain sentences without it`);
  }

  return { problems, warnings };
}

function isHttps(text: string): boolean {
  try {
    const url = new URL(text);
    return url.protocol === 'https:' && url.hostname.length > 0;
  } catch {
    return false;
  }
}
