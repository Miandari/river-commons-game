// The play site's shared parts (docs/PLAY.md sections 2 to 5): the play file with its defaults,
// refusals and warnings; the browser's copy of it; codes; names; the protocol's schemas; the
// practice round; and the instruction pages for each way of playing.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalJson, sha256Hex, type SettingsInput } from '@river/engine';
import { loadCondition } from '@river/engine/node';
import { afterAll, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import {
  BUSY_WORDS,
  buildInstructions,
  checkPlay,
  CODE_ALPHABET,
  CREDIT_ALLOWS,
  EmptyRequestSchema,
  ERROR_MESSAGES,
  formatCode,
  forbiddenWords,
  goneMessage,
  inviteLink,
  JoinRequestSchema,
  leftMessage,
  LOBBY_CLIENT_MESSAGES,
  lobbyClosedMessage,
  LobbyOptionsSchema,
  NAME_PROBLEM,
  NAME_RESERVED,
  NAME_TAKEN,
  nameClash,
  normalizeCode,
  normalizeName,
  parseLobbyMessage,
  parsePlayFile,
  PLAY_CLOSED_WORDS,
  playInstructionOptions,
  playModes,
  playPages,
  playStudy,
  practiceRules,
  practiceSettings,
  publicPlayConfig,
  removedMessage,
  SoloRequestSchema,
  spellCode,
  START_REFUSED_ADDRESS,
  START_REFUSED_WORDS,
  TOO_MANY_TRIES,
  VisitRequestSchema,
  type ConditionRules,
  type PlayFile,
} from '../src/index.js';
import { loadAllStudies, loadPlay, readPlay, validateAll } from '../src/node.js';
import { condition, SHIPPED_CONDITIONS } from './helpers.js';

const REPO = join(import.meta.dirname, '..', '..', '..');
const CONFIG = join(REPO, 'config');
const shipped = loadPlay(CONFIG);
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** A copy of config/ with the play file (and play conditions) replaced. */
function configWith(play: unknown, conditions: Record<string, SettingsInput> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'river-play-config-'));
  dirs.push(dir);
  cpSync(CONFIG, dir, { recursive: true });
  writeFileSync(join(dir, 'play', 'play.yaml'), typeof play === 'string' ? play : stringify(play));
  for (const [id, c] of Object.entries(conditions)) writeFileSync(join(dir, 'play', 'conditions', `${id}.yaml`), stringify({ id, ...c }));
  return dir;
}

function problemsOf(play: unknown, conditions: Record<string, SettingsInput> = {}): string[] {
  const read = readPlay(configWith(play, conditions));
  return read.ok ? [] : read.problems;
}

function warningsOf(play: unknown, conditions: Record<string, SettingsInput> = {}): string[] {
  const read = readPlay(configWith(play, conditions));
  if (!read.ok) throw new Error(read.problems.join('\n'));
  return read.value.warnings;
}

/** The YAML block of a doc whose first line names `file`. */
function docBlock(doc: string, file: string): unknown {
  const text = readFileSync(join(REPO, 'docs', doc), 'utf8');
  const block = [...text.matchAll(/```yaml\n([\s\S]*?)```/g)].map((m) => m[1]!).find((b) => b.startsWith(`# ${file}`));
  if (!block) throw new Error(`docs/${doc} has no block for ${file}`);
  return parse(block);
}

describe('the play file', () => {
  it('has a default for every field: an empty file is the shipped play site', () => {
    const empty = parsePlayFile({});
    expect(empty.ok).toBe(true);
    if (!empty.ok) return;
    expect(empty.value).toEqual(shipped.play);
  });

  it('is shown in docs/PLAY.md and docs/CONFIG.md with every field at its default', () => {
    for (const doc of ['PLAY.md', 'CONFIG.md']) {
      const written = docBlock(doc, 'config/play/play.yaml');
      const checked = parsePlayFile(written);
      expect(checked.ok).toBe(true);
      if (!checked.ok) return;
      expect(checked.value).toEqual(parsePlayFile({}).ok && (parsePlayFile({}) as { value: PlayFile }).value);
      expect(written).toEqual(parse(readFileSync(join(CONFIG, 'play', 'play.yaml'), 'utf8')));
    }
  });

  it('says what a visitor can follow: a 2023 study, and that eaters soon stop the oranges', () => {
    const play = (parsePlayFile({}) as { ok: true; value: PlayFile }).value;
    expect(play.kinds.people_like!.about).toBe('Goes to the river and leaves it at random, as often as people did in a 2023 study.');
    expect(play.solo.presets.find((p) => p.id === 'eaters')!.description).toBe('They only eat oranges. The oranges soon stop growing unless you take out trash.');
    // Every shipped kind parks when there is nothing to chase.
    for (const kind of Object.values(play.kinds)) expect(kind.bot.params).toEqual({ wait: 'edge' });
  });

  it('ships with its two rules and no warnings', () => {
    expect(shipped.warnings).toEqual([]);
    expect([...shipped.conditions.keys()]).toEqual(['play-points', 'play-health']);
    for (const doc of ['PLAY.md', 'CONFIG.md']) {
      for (const id of ['play-points', 'play-health']) {
        const written = docBlock(doc, `config/play/conditions/${id}.yaml`);
        expect(written).toEqual(parse(readFileSync(join(CONFIG, 'play', 'conditions', `${id}.yaml`), 'utf8')));
      }
    }
  });

  it('is checked by validate with both sites, and by itself with SITE=play', () => {
    const both = validateAll(CONFIG);
    expect(both.problems).toEqual([]);
    expect(both.play).toEqual({ rules: 2, groups: 6, conditions: ['play-points', 'play-health'] });
    const play = validateAll(CONFIG, 'play');
    expect(play).toMatchObject({ site: 'play', studies: [], conditions: [], problems: [], play: { rules: 2 } });
    const research = validateAll(CONFIG, 'research');
    expect(research.play).toBeNull();
    expect(research.studies.length).toBeGreaterThan(0);
  });

  it('may be missing on a research server, but not on the play site', () => {
    const dir = configWith({});
    rmSync(join(dir, 'play', 'play.yaml'));
    expect(validateAll(dir).problems).toEqual([]);
    expect(validateAll(dir).play).toBeNull();
    expect(validateAll(dir, 'play').problems).toEqual(['play/play.yaml: there is no such file']);
  });

  it('never stops research: a broken play file is not read with SITE=research', () => {
    const dir = configWith('rules: [not: valid');
    expect(validateAll(dir, 'research').problems).toEqual([]);
    expect(validateAll(dir).problems[0]).toMatch(/^play\/play\.yaml: the file is not valid YAML/);
  });

  describe('refuses, in plain words naming the field', () => {
    const cases: Array<[string, unknown, string]> = [
      ['an unknown field', { notise: {} }, 'play/play.yaml: notise: is not a known field. Did you mean "notice"?'],
      ['an id with other characters', { rules: [{ id: 'with health', condition: 'play-health', label: 'x', description: 'y' }] }, 'rules[1].id: must be letters, digits or _'],
      ['two rules with one id', { rules: [{ id: 'a', condition: 'play-points', label: 'x', description: 'y' }, { id: 'a', condition: 'play-health', label: 'x', description: 'y' }] }, '"a" is used twice'],
      ['a limit that is not a whole number', { limits: { games: 1.5 } }, 'limits.games: must be a whole number, but it is 1.5'],
      ['a limit of 0', { limits: { lobbies: 0 } }, 'limits.lobbies: must be 1 or more, but it is 0'],
      ['allGames below games', { limits: { games: 10, allGames: 5 } }, 'limits.allGames: must be at least limits.games (10)'],
      ['a rule whose condition file is missing', { rules: [{ id: 'x', condition: 'nowhere', label: 'X', description: 'Y' }] }, 'play/conditions/nowhere.yaml: there is no such file'],
      ['a preset with both seats and surprise', { solo: { presets: [{ id: 'p', label: 'P', description: 'D', seats: ['eater', 'eater', 'eater'], surprise: ['eater'] }] } }, 'needs either seats (one kind per seat) or surprise (kinds to draw from), not both'],
      ['a preset with neither', { solo: { presets: [{ id: 'p', label: 'P', description: 'D' }] }, friends: { fill: [] } }, 'not neither'],
      ['a preset naming an unknown kind', { solo: { presets: [{ id: 'p', label: 'P', description: 'D', seats: ['eater', 'robot', 'eater'] }] }, friends: { fill: [] } }, 'names the kind "robot", which kinds does not have'],
      ['a preset with too few seats', { solo: { presets: [{ id: 'p', label: 'P', description: 'D', seats: ['eater', 'eater'] }] }, friends: { fill: [] } }, 'lists 2 seats, but the rules "points" have 3 seats besides the person\'s; list exactly 3'],
      ['a fill that is not a preset', { friends: { fill: ['crowd'] } }, 'friends.fill[1]: there is no group "crowd" in solo.presets'],
      ['a friends size of 1', { friends: { sizes: [4, 1] } }, 'friends.sizes[2]: is 1; a game with friends has 2 to 4 players'],
      ['a friends size above group.size', { friends: { sizes: [5] } }, 'has group.size 4, but friends.sizes allows games of 5'],
      ['an unknown computer player', { kinds: { ...shippedKinds(), eater: { label: 'Eater', about: 'Eats.', bot: { policy: 'gobbler' } } } }, 'kinds.eater.bot.policy: there is no computer player "gobbler"'],
      ['an unknown way of waiting', { kinds: { ...shippedKinds(), eater: { label: 'Eater', about: 'Eats.', bot: { policy: 'greedy', params: { wait: 'top' } } } } }, 'kinds.eater.bot.params.wait: must be middle or edge'],
      ['a lobbies-per-hour limit of 0', { limits: { perAddress: { lobbiesPerHour: 0 } } }, 'limits.perAddress.lobbiesPerHour: must be 1 or more, but it is 0'],
      ['a hungerBelow above maxHealth', { kinds: { ...shippedKinds(), helper: { label: 'Helper', about: 'Helps.', bot: { policy: 'cleaner' }, hungerBelow: 40 } } }, 'kinds.helper.hungerBelow: is 40, above the rules "health"\'s maxHealth (30)'],
      ['the pay page', { instructions: { pages: ['field', 'pay'] } }, 'instructions.pages[2]: the play site has no "pay" page; leave it out'],
      ['the punishment page', { instructions: { pages: ['punishment'] } }, 'instructions.pages[1]: the play site has no "punishment" page'],
      ['a practice round that does not fit', { practice: { durationSeconds: 45, bots: [{ policy: 'nobody' }] } }, 'practice: the practice round does not fit the rules "points"'],
      ['an unknown placeholder in the notice', { notice: { body: ['Kept for {days} days.'] } }, 'notice.body[1]: uses {days}; the only placeholder is {keepDays}'],
      ['an empty notice', { notice: { body: [] } }, 'notice.body: must list at least 1 entry'],
      ['a notice link that is not https', { notice: { link: { text: 'About', url: 'http://example.org' } } }, 'notice.link.url: must be a full web address that starts with https://'],
      ['an empty name', { name: '' }, 'name: must not be empty'],
      ['a name on two lines', { name: 'Clean\nUp' }, 'name: must be one line'],
      ['a name too long for a tab', { name: 'x'.repeat(41) }, 'name: must be at most 40 characters'],
      ['a description on two lines', { description: 'One.\nTwo.' }, 'description: must be one line'],
      ['a credit without words', { credit: { text: '' } }, 'credit.text: must not be empty'],
      ['a credit link that is not https', { credit: { text: 'Its code is open.', link: { text: 'code', url: 'http://example.org' } } }, 'credit.link.url: must be a full web address that starts with https://'],
      ['a credit link whose words are not in the line', { credit: { text: 'Its code is open.', link: { text: 'the code', url: 'https://example.org' } } }, 'credit.link.text: "the code" must be a part of credit.text, which it turns into a link'],
      ['a credit link whose words are in the line twice', { credit: { text: 'Code and code.', link: { text: 'ode', url: 'https://example.org' } } }, 'credit.link.text: "ode" is in credit.text more than once'],
      ['an unknown field in the credit', { credit: { text: 'Open.', href: 'https://example.org' } }, 'credit.href: is not a known field'],
    ];
    for (const [what, play, line] of cases) {
      it(what, () => {
        expect(problemsOf(play).join('\n')).toContain(line);
      });
    }

    const rules = (condition: string) => ({ rules: [{ id: 'r', condition, label: 'R', description: 'D' }] });
    const conditionCases: Array<[string, SettingsInput, string]> = [
      ['punishment on', { punishment: { enabled: true } }, 'turns punishment on; the play site has no page or key for it'],
      ['two rounds', { rounds: { count: 2 } }, 'has 2 rounds; play games have one round'],
      ['leaving when out', { starvation: { whenOut: 'leave' } }, 'has starvation.whenOut: leave'],
      ['hidden computer players', { bots: { disclose: false } }, 'hides which players are computers'],
      ['computer players in the condition', { bots: { seats: [{ seat: 4, policy: 'greedy' }] } }, 'seats computer players (bots.seats); the play file decides them'],
    ];
    for (const [what, changes, line] of conditionCases) {
      it(`a rule's condition with ${what}`, () => {
        expect(problemsOf({ ...rules('odd'), friends: { fill: [] } }, { odd: { group: { size: 4, min: 2 }, ...changes } }).join('\n')).toContain(line);
      });
    }
  });

  it('refuses a study file with the id play, or the play platform', () => {
    const dir = configWith({});
    writeFileSync(join(dir, 'studies', 'play.yaml'), stringify({ id: 'play', title: 'x', platform: { kind: 'lab' }, conditions: { list: ['points-2023'] }, steps: { consent: false, pre: false, post: false } }));
    writeFileSync(join(dir, 'studies', 'mine.yaml'), stringify({ id: 'mine', title: 'x', platform: { kind: 'play' }, conditions: { list: ['points-2023'] } }));
    const report = validateAll(dir, 'research');
    expect(report.problems).toContain("studies/play.yaml: id: play is the play site's own name; give the study another id");
    expect(report.problems).toContain("studies/mine.yaml: platform.kind: play is the play site's own; a study file uses prolific, sona, generic or lab");
  });

  describe('warns', () => {
    it('about a kind without hungerBelow under health, except one that only eats', () => {
      const kinds = shippedKinds();
      const warnings = warningsOf({ kinds: { ...kinds, helper: { label: 'Helper', about: 'Helps.', bot: { policy: 'cleaner' } } } });
      expect(warnings).toEqual([
        'play/play.yaml: kinds.helper: has no hungerBelow, so under the rules "health" it may run out of health after about 30 seconds; give it one (for example 10)',
      ]);
      expect(Object.keys(kinds)).toContain('eater');
    });

    it('about words play screens do not use', () => {
      const warnings = warningsOf({ rules: [{ id: 'points', condition: 'play-points', label: 'Points!', description: 'Be fair \u2014 cooperate.' }] });
      expect(warnings).toEqual([
        'play/play.yaml: rules[1].label: has an exclamation mark; play screens use short plain sentences without it',
        'play/play.yaml: rules[1].description: has an em dash; play screens use short plain sentences without it',
        'play/play.yaml: rules[1].description: has the word cooperate; play screens use short plain sentences without it',
        'play/play.yaml: rules[1].description: has the word fair; play screens use short plain sentences without it',
      ]);
    });

    it('about words in the name, the description and the credit, which may say cooperation and nothing else of the kind', () => {
      const warnings = warningsOf({
        name: 'Fair play!',
        description: 'Share the commons.',
        credit: { text: 'First made to study cooperation \u2014 and punishment.', link: null },
      });
      expect(warnings).toEqual([
        'play/play.yaml: name: has an exclamation mark; play screens use short plain sentences without it',
        'play/play.yaml: name: has the word fair; play screens use short plain sentences without it',
        'play/play.yaml: description: has the word commons; play screens use short plain sentences without it',
        'play/play.yaml: credit.text: has an em dash; play screens use short plain sentences without it',
        'play/play.yaml: credit.text: has the word punish; play screens use short plain sentences without it',
      ]);
      expect(forbiddenWords('to study cooperation', CREDIT_ALLOWS)).toEqual([]);
      expect(forbiddenWords('to study cooperation')).toEqual(['the word cooperate']);
    });

    it('about an override that differs by way of playing, or that no page uses', () => {
      const warnings = warningsOf({ instructions: { overrides: { field: { title: 'The orchard' }, game: { title: 'Rounds' } } } });
      expect(warnings.join('\n')).toContain('instructions.overrides.field: the rules "points", solo and the rules "points", friends of 4 with computer players would show different text');
      expect(warnings.join('\n')).toContain('instructions.overrides.game: no rule shows the "game" page, so this text is never used');
    });
  });
});

function shippedKinds(): Record<string, unknown> {
  return structuredClone(shipped.play.kinds) as Record<string, unknown>;
}

describe('the built-in study and the browser copy', () => {
  it('playStudy is a study with every step off, no consent, no pay, the play platform', () => {
    const study = playStudy(shipped.play);
    expect(study).toMatchObject({
      id: 'play',
      title: 'Play site',
      platform: { kind: 'play' },
      conditions: { assign: 'fixed', list: ['play-points', 'play-health'] },
      consent: null,
      steps: { consent: false, pre: false, instructions: false, quiz: false, practice: false, post: false },
      pay: { base: '', bonusPerPoint: 0 },
      device: { desktopOnly: true, minWidth: 900 },
    });
  });

  it('takes a name, a description and a credit, or no credit', () => {
    const play = parsePlayFile({ name: 'Orchard', description: 'A game.', credit: { text: 'Made here. The code is open.', link: { text: 'The code is open', url: 'https://example.org/code' } } });
    expect(play.ok && [play.value.name, play.value.description, play.value.credit]).toEqual([
      'Orchard',
      'A game.',
      { text: 'Made here. The code is open.', link: { text: 'The code is open', url: 'https://example.org/code' } },
    ]);
    const plain = parsePlayFile({ credit: { text: 'Made here.' } });
    expect(plain.ok && plain.value.credit).toEqual({ text: 'Made here.', link: null });
    const none = parsePlayFile({ credit: null });
    expect(none.ok && none.value.credit).toBeNull();
    expect(problemsOf({ name: 'Orchard', credit: null })).toEqual([]);
  });

  it('ships as Clean Up, with the credit to the original and the link to the project', () => {
    expect(shipped.play.name).toBe('Clean Up');
    expect(shipped.play.description).toBe('A short game in your browser: eat oranges in an orchard, and take trash out of the river so that they keep growing.');
    expect(shipped.play.credit).toEqual({
      text: 'Clean Up was first made at DeepMind to study cooperation between AI agents. This version is for people, and its code is open.',
      link: { text: 'its code is open', url: 'https://github.com/Miandari/river-commons-game' },
    });
    expect(shipped.play.notice.link).toEqual({ text: 'About this project', url: 'https://miandari.dev/#clean-up-game' });
    // Both play conditions start with oranges on the field; the research ones do not change.
    for (const condition of shipped.conditions.values()) expect(condition.settings.oranges.initial).toBe(8);
  });

  it('publicPlayConfig sends the name and the credit, which the pages never write themselves', () => {
    const config = publicPlayConfig(shipped.play, shipped.conditions);
    expect(config.name).toBe('Clean Up');
    expect(config.credit).toEqual(shipped.play.credit);
    expect(config.notice.link).toEqual({ text: 'About this project', url: 'https://miandari.dev/#clean-up-game' });
    const other = parsePlayFile({ name: 'Orchard', credit: null });
    if (!other.ok) throw new Error(other.problems.join('\n'));
    expect(publicPlayConfig(other.value, shipped.conditions)).toMatchObject({ name: 'Orchard', credit: null });
  });

  it('publicPlayConfig holds no kinds, policies, seeds, bot seats or condition names', () => {
    const config = publicPlayConfig(shipped.play, shipped.conditions);
    const text = JSON.stringify(config);
    for (const hidden of ['human_like', 'greedy', 'cleaner', 'step_in_early', 'wait_for_failure', 'hungerBelow', 'play-points', 'play-health', 'Play site, points', 'people_like","eater']) {
      expect(text).not.toContain(hidden);
    }
    for (const rule of config.rules) {
      expect(rule.condition.settings).toMatchObject({ id: 'condition', label: '', seed: null, bots: { seats: [] } });
      expect(rule.practice.settings.bots.seats).toEqual([]);
    }
    expect(config.rules.map((r) => [r.id, r.seats, r.minutes])).toEqual([
      ['points', 4, 3],
      ['health', 4, 3],
    ]);
    expect(config.notice.body[3]).toBe('Games are kept for 30 days to check that the site works. They are not used for research.');
    expect(config.presets[0]).toEqual({ id: 'people_like', label: 'People-like', description: 'They come and go from the river as often as people did in a 2023 study.' });
    expect(config.friends).toEqual({ sizes: [4, 3, 2], fill: expect.arrayContaining([expect.objectContaining({ id: 'surprise' })]) });
    expect(config.friends.fill.map((f) => f.id)).toEqual(['people_like', 'helpers', 'eaters', 'mixed', 'surprise']);
  });
});

describe('codes', () => {
  it('use 8 of the 15 symbols that are hard to mistake', () => {
    expect(CODE_ALPHABET).toBe('23456789FKMRTWY');
    expect(normalizeCode('K7RW3F9M')).toBe('K7RW3F9M');
  });

  it('are read without case, spaces or dashes', () => {
    for (const typed of ['k7rw3f9m', 'K7RW 3F9M', ' k7rw-3f9m ', 'K7-RW 3F-9M']) expect(normalizeCode(typed)).toBe('K7RW3F9M');
  });

  it('come out of a whole invite link', () => {
    expect(normalizeCode('https://play.example.org/j/K7RW3F9M')).toBe('K7RW3F9M');
    expect(normalizeCode('play.example.org/j/k7rw3f9m?x=1#y')).toBe('K7RW3F9M');
    expect(normalizeCode(inviteLink('https://play.example.org/', 'K7RW3F9M'))).toBe('K7RW3F9M');
  });

  it('refuse look-alikes, other letters and other lengths', () => {
    for (const typed of ['K7RW3F9O', 'K7RW3F90', 'K7RW3F91', 'K7RWIF9M', 'K7RW3S9M', 'K7RW3F9', 'K7RW3F9MM', '', 'https://x/j/']) expect(normalizeCode(typed)).toBeNull();
  });

  it('are shown in two groups and spelled out for a screen reader', () => {
    expect(formatCode('K7RW3F9M')).toBe('K7RW 3F9M');
    expect(spellCode('K7RW3F9M')).toBe('K 7 R W 3 F 9 M');
  });
});

describe('names', () => {
  const ok = (input: string) => normalizeName(input);
  it('take letters and marks of any script, digits, spaces and the signs', () => {
    for (const name of ['Kim', 'Ana María', "O'Neil", 'Jean-Luc', 'J. R.', 'Zoë', 'Søren', 'Αλέξης', 'Иван', 'محمد', 'שרה', '김민준', '山田', 'राम', 'தமிழ்', 'Player 2']) {
      expect(ok(name)).toEqual({ ok: true, name });
    }
  });

  it('are made plain: NFC, trimmed, runs of spaces made one; empty is no name', () => {
    expect(ok('  Zoe\u0308   Smith ')).toEqual({ ok: true, name: 'Zoë Smith' });
    expect(ok('   ')).toEqual({ ok: true, name: null });
  });

  it('count characters as people do: 16 at most', () => {
    expect(ok('A'.repeat(16))).toEqual({ ok: true, name: 'A'.repeat(16) });
    expect(ok('A'.repeat(17))).toEqual({ ok: false, problem: NAME_PROBLEM });
    // 16 letters, each with a combining accent: 32 code points, 16 characters.
    expect(ok('e\u0301'.repeat(16)).ok).toBe(true);
    expect(ok('x'.repeat(65))).toEqual({ ok: false, problem: NAME_PROBLEM });
  });

  it('refuse more than 2 marks on a letter (after NFC), marks alone, and the Hangul fillers', () => {
    expect(ok('x\u0301\u0302').ok).toBe(true);
    expect(ok('x\u0301\u0302\u0303').ok).toBe(false);
    // NFC makes a and the first accent one letter, so two marks follow it.
    expect(ok('a\u0301\u0302\u0303').ok).toBe(true);
    expect(ok('\u0301\u0302').ok).toBe(false);
    expect(ok('a \u0301').ok).toBe(false);
    for (const filler of ['\u3164', '\u115F', '\u1160', '\uFFA0']) expect(ok(`Kim${filler}`).ok).toBe(false);
    expect(ok('\u3164').ok).toBe(false);
  });

  it('refuse emoji, control and direction characters, and other signs', () => {
    for (const name of ['Kim 😀', 'Ki\u0000m', 'Ki\tm', 'Kim\u202E', '\u200FKim', 'Ki\u200Dm', '<b>', 'Kim!', 'a@b', '...', "'-"]) {
      expect(ok(name)).toEqual({ ok: false, problem: NAME_PROBLEM });
    }
    expect(NAME_PROBLEM).toBe('A name can have only letters, numbers, spaces, apostrophes, hyphens and full stops, up to 16 characters.');
  });

  it('refuse marks that show as nothing, variation selectors and the tatweel', () => {
    for (const name of ['K\u034Fim', 'Kim\uFE0F', 'Kim\uFE00', 'Kim\u{E0100}', 'Ki\u180Bm', `\u0643${'\u0640'.repeat(15)}`, '\u0645\u0640\u062D\u0645\u062F']) {
      expect(ok(name), JSON.stringify(name)).toEqual({ ok: false, problem: NAME_PROBLEM });
    }
    expect(ok('\u0645\u062D\u0645\u062F').ok).toBe(true);
  });
});

describe('names next to the others in a game', () => {
  it('may not copy another member\'s, whatever the case, accents or look-alike letters', () => {
    for (const copy of ['Kim', 'KIM', 'kím', '\u041Aim', 'K\u0456m']) expect(nameClash(copy, ['Sam', 'Kim', null]), copy).toBe(NAME_TAKEN);
    expect(nameClash('Kimberly', ['Kim'])).toBeNull();
    expect(nameClash('Sam', [null, 'Ana'])).toBeNull();
    expect(NAME_TAKEN).toBe('Another player in this group has this name. Please choose another one.');
  });

  it('may not look like the page\'s labels', () => {
    for (const label of ['Player A', 'player d', 'Player \u0410', 'PLAYER \u0392', 'Computer player', 'computer', 'My computer', 'C\u043Emputer']) {
      expect(nameClash(label, []), label).toBe(NAME_RESERVED);
    }
    for (const fine of ['Player 2', 'Players', 'Player AB', 'Playa']) expect(nameClash(fine, []), fine).toBeNull();
    expect(NAME_RESERVED).toBe('A name cannot be Player and a letter, or have the word computer in it.');
  });
});

describe("the play site's own words", () => {
  it('have nothing play screens do not use, a dash between words included', () => {
    const code = 'K7RW3F9M';
    const limits = { lobbyIdleMinutes: 30, lobbyHours: 3 };
    const texts = [
      NAME_PROBLEM,
      NAME_TAKEN,
      NAME_RESERVED,
      TOO_MANY_TRIES,
      START_REFUSED_ADDRESS,
      ...Object.values(START_REFUSED_WORDS),
      ...Object.values(BUSY_WORDS).flatMap((w) => [w.title, w.below, w.message]),
      ...Object.values(PLAY_CLOSED_WORDS).flatMap((w) => [w.title, w.message]),
      ...(['idle', 'expired', 'empty', 'restarting'] as const).map((why) => lobbyClosedMessage(why, code, limits)),
      ...(['away', 'by_creator'] as const).map((why) => removedMessage(why, code)),
      leftMessage(code),
      goneMessage(code),
      ...Object.values(ERROR_MESSAGES),
    ];
    for (const text of texts) expect(forbiddenWords(text), text).toEqual([]);
    // A friends' lobby is a group; a game is only the match.
    expect(leftMessage(code)).toBe('You left the group K7RW 3F9M.');
    expect(goneMessage(code)).toBe('The group K7RW 3F9M is no longer open. The site may have been updated.');
    expect(removedMessage('away', code)).toBe('You were away for more than 2 minutes, so you left the group K7RW 3F9M.');
    expect(removedMessage('by_creator', code)).toBe('The person who made the group K7RW 3F9M took you out of it.');
    expect(lobbyClosedMessage('idle', code, limits)).toBe('The group K7RW 3F9M closed because nobody started a game for 30 minutes.');
    expect(lobbyClosedMessage('expired', code, limits)).toBe('The group K7RW 3F9M closed after 3 hours.');
    expect(lobbyClosedMessage('empty', code, limits)).toBe('The group K7RW 3F9M closed because everyone left.');
    expect(lobbyClosedMessage('restarting', code, limits)).toBe('The group closed because the site was updated. You can make a new one.');
    expect([ERROR_MESSAGES.no_lobby, ERROR_MESSAGES.lobby_full, ERROR_MESSAGES.in_game, ERROR_MESSAGES.removed]).toEqual([
      'There is no open group with this code. Check the code, or ask for a new one.',
      'This group is full. Ask the person who made it to make a new one, or make your own.',
      'You are still in a game. You can join this group when it ends.',
      'The person who made this group took you out of it.',
    ]);
    // The phone's refusal names no site: the name is the play file's.
    expect(ERROR_MESSAGES.play_device).toBe('This game needs a keyboard. Please open this page on a computer. You move with the arrow keys.');
    // The words the name rule had, which the a11y check refused.
    expect(forbiddenWords("spaces and the signs ' - . only")).toEqual(['a dash between words']);
    expect(forbiddenWords('Eat oranges \u2013 or not')).toEqual(['a dash between words']);
    expect(forbiddenWords('Last-minute fixers, People-like')).toEqual([]);
  });
});

describe('the protocol schemas', () => {
  const device = { width: 1200, height: 800, mobile: false, pointer: 'fine' };
  it('refuse extra fields and wrong types', () => {
    expect(VisitRequestSchema.safeParse({ tab: 't', device }).success).toBe(true);
    expect(VisitRequestSchema.safeParse({ tab: 't', device, takeOver: true }).success).toBe(true);
    expect(VisitRequestSchema.safeParse({ tab: 't', device, extra: 1 }).success).toBe(false);
    expect(VisitRequestSchema.safeParse({ tab: '', device }).success).toBe(false);
    expect(SoloRequestSchema.safeParse({ preset: 'mixed', rules: 'points' }).success).toBe(true);
    expect(SoloRequestSchema.safeParse({ preset: 'mixed', rules: 'points', seats: [] }).success).toBe(false);
    expect(SoloRequestSchema.safeParse({ preset: 3, rules: 'points' }).success).toBe(false);
    expect(LobbyOptionsSchema.safeParse({ size: 4, rules: 'points', fill: null }).success).toBe(true);
    expect(LobbyOptionsSchema.safeParse({ size: 1, rules: 'points', fill: null }).success).toBe(false);
    expect(LobbyOptionsSchema.safeParse({ size: 4.5, rules: 'points', fill: null }).success).toBe(false);
    expect(LobbyOptionsSchema.safeParse({ size: 4, rules: 'points' }).success).toBe(false);
    expect(JoinRequestSchema.safeParse({ code: 'K7RW3F9M', name: 'Kim' }).success).toBe(true);
    expect(JoinRequestSchema.safeParse({ code: 'K7RW3F9M', name: 'x'.repeat(65) }).success).toBe(false);
    expect(JoinRequestSchema.safeParse({ code: 'K7RW3F9M', host: true }).success).toBe(false);
    expect(EmptyRequestSchema.safeParse({}).success).toBe(true);
    expect(EmptyRequestSchema.safeParse({ a: 1 }).success).toBe(false);
  });

  it('check every lobby message', () => {
    expect(LOBBY_CLIENT_MESSAGES).toEqual(['name', 'ready', 'options', 'start', 'remove', 'allow']);
    const good = { name: { name: 'Kim' }, ready: { ready: true }, options: { size: 3, rules: 'points', fill: 'helpers' }, start: {}, remove: { seat: 2 }, allow: { id: 'r-1a2b' } };
    const bad = { name: { name: 3 }, ready: { ready: 'yes' }, options: { size: 3, rules: 'points' }, start: { now: true }, remove: { seat: 0 }, allow: { id: '' } };
    for (const type of LOBBY_CLIENT_MESSAGES) {
      expect(parseLobbyMessage(type, good[type])).toEqual(good[type]);
      expect(parseLobbyMessage(type, bad[type])).toBeNull();
      expect(parseLobbyMessage(type, { ...good[type], extra: 1 })).toBeNull();
    }
    expect(parseLobbyMessage('name', { name: 'x'.repeat(65) })).toBeNull();
    expect(parseLobbyMessage('nope' as 'name', {})).toBeNull();
  });
});

describe('the practice round', () => {
  it('practiceRules gives every shipped study its practice settings, as before', () => {
    for (const loaded of loadAllStudies(CONFIG).values()) {
      for (const c of loaded.conditions.values()) expect(practiceRules(loaded.study.practice, c.settings)).toEqual(practiceSettings(loaded.study, c.settings));
    }
  });

  it('fits both play rules', () => {
    for (const c of shipped.conditions.values()) {
      const settings = practiceRules(shipped.play.practice, c.settings);
      expect(settings).toMatchObject({ group: { size: 1 }, rounds: { count: 1, durationSeconds: 45 } });
    }
  });
});

describe('the instruction pages for each way of playing', () => {
  const field = (c: ConditionRules, mode: 'solo' | 'friends', size: number, fill?: boolean) =>
    playPages(c, shipped.play.instructions, mode, { size, ...(fill === undefined ? {} : { fill }) }, false).pages.find((p) => p.id === 'field')!.body.slice(2).join(' ');
  const points = shipped.conditions.get('play-points')!;
  const health = shipped.conditions.get('play-health')!;

  it('says who the others are, as in docs/PLAY.md section 2', () => {
    expect(field(points, 'solo', 4)).toBe('Each game has 4 players: you and 3 others. The others are computer players. Their labels say (computer).');
    expect(field(points, 'friends', 4, true)).toBe('Each game has 4 players: you and 3 others. If not enough people join, computer players take the empty places. Their labels say (computer).');
    expect(field(points, 'friends', 4, false)).toBe('Each game has 2 to 4 players, including you.');
    expect(field(points, 'friends', 2, false)).toBe('Each game has 2 players: you and 1 other player.');
  });

  it('says how many others are computer players when only some are', () => {
    const c = condition({ bots: { disclose: true } });
    const page = (computers: number, size = 4) => buildInstructions(c, { players: { min: size, max: size }, computers, demos: false }).pages[0]!.body.slice(3).join(' ');
    expect(page(2)).toBe('2 of the others are computer players. Their labels say (computer).');
    expect(page(1)).toBe('1 of the others is a computer player. Its label says (computer).');
    expect(page(1, 2)).toBe('The other player is a computer player. Its label says (computer).');
  });

  it('shows only the pages the play file lists, health and out only with health', () => {
    const ids = (c: ConditionRules) => playPages(c, shipped.play.instructions, 'solo', { size: 4 }, false).pages.map((p) => p.id);
    expect(ids(points)).toEqual(['field', 'moving', 'oranges', 'trash', 'growth', 'others', 'screen']);
    expect(ids(health)).toEqual(['field', 'moving', 'oranges', 'trash', 'growth', 'others', 'health', 'out', 'screen']);
  });

  it('never says join or 2 to 4 in solo, and has no word play screens do not use', () => {
    for (const c of shipped.conditions.values()) {
      for (const way of playModes(shipped.play, c.settings.group.size)) {
        const built = playPages(c, shipped.play.instructions, way.mode, way.options);
        expect(built.warnings).toEqual([]);
        const text = built.pages.flatMap((p) => [p.title, ...p.body]).join(' ');
        expect(forbiddenWords(text)).toEqual([]);
        if (way.mode === 'solo') {
          expect(text).not.toMatch(/\bjoin/i);
          expect(text).not.toContain('2 to 4');
        }
      }
    }
  });

  it('playInstructionOptions gives the options of each way', () => {
    expect(playInstructionOptions('solo', { size: 4 })).toEqual({ players: { min: 4, max: 4 }, computers: 3 });
    expect(playInstructionOptions('friends', { size: 3, fill: true })).toEqual({ players: { min: 3, max: 3 }, botsMayFill: true });
    expect(playInstructionOptions('friends', { size: 3, fill: false })).toEqual({ players: { min: 2, max: 3 } });
  });

  it('leaves every research page as it was before computers was added', () => {
    // Measured with the code before `computers` (git: the first commit's pages.ts), on the shipped conditions.
    const options = [{}, { players: { min: 2, max: 4 } }, { players: { min: 4, max: 4 }, botsMayFill: true }, { players: { min: 3, max: 4 }, pay: { base: '£3.00', bonusPerPoint: 0.02, currency: 'GBP' } }];
    const pages = SHIPPED_CONDITIONS.map((id) => {
      const { settings, map } = loadCondition(id, CONFIG);
      return options.map((o) => buildInstructions({ settings, map }, o).pages);
    });
    expect(sha256Hex(canonicalJson(pages))).toBe('e58fc11d369d7320b7b806b0bd870e1aefaea556865723f533c165fa845926e5');
  });

  it('checkPlay is pure: the same file and conditions give the same report', () => {
    expect(checkPlay(shipped.play, shipped.conditions)).toEqual(checkPlay(shipped.play, shipped.conditions));
  });
});
