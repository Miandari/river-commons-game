import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { SettingsInput } from '@river/engine';
import { checkStudy, checkStudyConditions, exampleValueWarnings, fewestPeople, isExampleHost, parseStudy, peopleSeats, seatsOfSmallestGame } from '../src/index.js';
import { ConfigError, defaultConfigDir, listStudies, loadAllStudies, loadStudy, validateAll } from '../src/node.js';
import { condition, shipped, study } from './helpers.js';

const base = {
  id: 's',
  title: 'T',
  platform: { kind: 'lab' },
  conditions: { list: ['starvation-2024'] },
  consent: 'content/consent-example.md',
  questions: { pre: [{ id: 'age', type: 'number', text: 'Age?' }], post: [{ id: 'notes', type: 'text', text: 'Notes?' }] },
};
const problems = (changes: Record<string, unknown>) => {
  const checked = checkStudy({ ...base, ...changes });
  return checked.ok ? [] : checked.problems;
};

describe('a study file', () => {
  it('fills in the defaults of SPEC 8', () => {
    const s = parseStudy(base);
    expect(s).toMatchObject({
      conditions: { assign: 'balanced', list: ['starvation-2024'] },
      device: { desktopOnly: true, minWidth: 900 },
      pay: { base: '', bonusPerPoint: 0, currency: null, waitingNote: '' },
      steps: { consent: true, pre: true, instructions: true, quiz: true, practice: true, post: true },
      quiz: { auto: true, attempts: 2, extra: [] },
      practice: { durationSeconds: 60, bots: [] },
      waiting: { maxWaitSeconds: 480, readySeconds: 15, onShortfall: 'start_smaller', fillBot: { policy: 'human_like' } },
      after: { redirect: null },
      audio: { enabled: true },
      onInterrupted: 'completed',
      onDevice: 'declined',
      instructions: { overrides: {} },
    });
    expect(Object.isFrozen(s.questions.pre[0])).toBe(true);
  });

  it('names the field and says what is allowed', () => {
    expect(problems({ title: '' })).toEqual(['title: must not be empty, but it is ""']);
    expect(problems({ conditions: { list: [] } })).toEqual(['conditions.list: must list at least 1 entry']);
    expect(problems({ conditions: { assign: 'round_robin', list: ['a'] } })).toEqual([
      'conditions.assign: must be one of balanced, random or fixed, but it is "round_robin"',
    ]);
    expect(problems({ waitng: {} })).toEqual(['waitng: is not a known field. Did you mean "waiting"?']);
    expect(problems({ waiting: { onShortfall: 'wait' } })).toEqual([
      'waiting.onShortfall: must be one of start_smaller, fill_bots or release, but it is "wait"',
    ]);
    expect(problems({ consent: '../secrets.md' })).toEqual([
      'consent: must be a Markdown file in content/, such as content/consent.md, but it is "../secrets.md"',
    ]);
    expect(problems({ quiz: { attempts: 0 } })).toEqual(['quiz.attempts: must be 1 or more, but it is 0']);
    expect(problems({ onInterrupted: 'interrupted' })).toEqual([
      'onInterrupted: must be one of completed, no_group, dropped, failed_quiz or declined, but it is "interrupted"',
    ]);
  });

  it('points into the right question, counting from 1', () => {
    const pre = [{ id: 'age', type: 'number', text: 'Age?' }, { id: 'mood', type: 'likert', text: 'Mood?', labels: ['Low'] }];
    expect(problems({ questions: { ...base.questions, pre } })).toEqual(['questions.pre[2].labels: must list at least 2 entries']);
  });

  it('catches settings that do not work together', () => {
    expect(problems({ questions: { pre: [{ id: 'age', type: 'number', text: 'Age?' }], post: [{ id: 'age', type: 'number', text: 'Again?' }] } })).toEqual([
      'questions.post[1].id: "age" is already the id of questions.pre[1]; every question needs its own id',
    ]);
    expect(problems({ questions: { pre: [], post: base.questions.post } })).toEqual([
      'steps.pre: is on, but questions.pre lists no questions; add some or set steps.pre to false',
    ]);
    expect(problems({ questions: { pre: [], post: base.questions.post }, steps: { pre: false } })).toEqual([]);
    expect(problems({ consent: null })).toEqual(['consent: is missing; steps.consent is on, so name the consent text, for example content/consent.md']);
    expect(problems({ quiz: { auto: false } })).toEqual([
      'quiz: has no questions: quiz.auto is false and quiz.extra is empty; add questions or set steps.quiz to false',
    ]);
    expect(problems({ pay: { bonusPerPoint: 0.05 } })).toEqual(['pay.currency: is missing; it is needed because pay.bonusPerPoint is more than 0']);
    expect(problems({ conditions: { list: ['a', 'b', 'a'] } })).toEqual(['conditions.list[3]: "a" is listed twice']);
  });

  it('checks the after link and its placeholders', () => {
    expect(problems({ after: { redirect: 'https://survey.example.org/s?pid={participant_id}&g={game_id}&c={code}' } })).toEqual([]);
    expect(problems({ after: { redirect: 'https://survey.example.org/s?who={name}' } })).toEqual([
      'after.redirect: uses {name}, which is not known here; it may use {participant_id}, {player_id}, {game_id}, {condition}, {session_id} and {code}',
    ]);
  });

  it('takes extra quiz questions, with the answer as a label or a value', () => {
    const extra = [{ id: 'sky', text: 'The sky is?', choices: ['Blue', 'Green'], answer: 'Blue', explanation: 'It is blue.' }];
    const s = parseStudy({ ...base, quiz: { extra } });
    expect(s.quiz.extra[0]!.answer).toBe('blue');
    expect(problems({ quiz: { extra: [{ ...extra[0], answer: 'Red' }] } })).toEqual(['quiz.extra[1].answer: must be one of the choices (Blue, Green)']);
    expect(problems({ quiz: { extra: [{ ...extra[0], id: 'rule_moving' }] } })).toEqual(['quiz.extra[1].id: "rule_moving" is already used by another quiz question']);
  });

  it('takes page overrides by page id only', () => {
    const s = parseStudy({ ...base, instructions: { overrides: { trash: { body: ['Trash appears.'] } } } });
    expect(s.instructions.overrides.trash).toEqual({ body: ['Trash appears.'] });
    expect(problems({ instructions: { overrides: { rubbish: { title: 'x' } } } })[0]).toMatch(/^instructions\.overrides/);
  });

  it('throws a readable error from parseStudy', () => {
    expect(() => parseStudy({ ...base, title: 3 })).toThrow('Study "s" is not valid:\n  - title: must be text, but it is 3');
  });
});

describe('a study with its conditions', () => {
  const conditions = new Map([['starvation-2024', shipped('starvation-2024')]]);

  it('reports practice bots that do not exist', () => {
    const s = study({ practice: { bots: [{ policy: 'robot' }] } });
    expect(checkStudyConditions(s, conditions).problems).toEqual([
      expect.stringMatching(/^practice with condition "starvation-2024": the practice round does not fit: bots\.seats\[1\]\.policy: there is no bot policy "robot"/),
    ]);
  });

  it('warns about overrides for pages no condition shows', () => {
    const s = study({ instructions: { overrides: { punishment: { title: 'The key' } } } });
    expect(checkStudyConditions(s, conditions).warnings).toEqual([
      'instructions.overrides.punishment: no condition in this study shows the "punishment" page, so this text is never used',
    ]);
  });

  it('needs a known computer player for fill_bots, and names the ones there are', () => {
    const s = study({ waiting: { onShortfall: 'fill_bots', fillBot: { policy: 'nobody' } } });
    expect(checkStudyConditions(s, conditions).problems).toEqual([
      'waiting.fillBot.policy: there is no bot policy "nobody"; known policies are greedy, cleaner, wait_for_failure, step_in_early, human_like, idle or random',
    ]);
  });

  it('checks the fill_bots computer player against each condition as the engine checks bots.seats', () => {
    const fill = (fillBot: { policy: string; hungerBelow?: number }) => study({ conditions: { list: ['starvation-2024', 'points', 'blind'] }, waiting: { onShortfall: 'fill_bots', fillBot } });
    const three = new Map([
      ['starvation-2024', shipped('starvation-2024')],
      ['points', condition({ id: 'points', starvation: { enabled: false } })],
      ['blind', condition({ id: 'blind', hud: { ownHealth: false } })],
    ]);
    expect(checkStudyConditions(fill({ policy: 'greedy', hungerBelow: 10 }), three).problems).toEqual([
      'waiting.fillBot.hungerBelow with condition "points": needs starvation.enabled, because health only exists with starvation',
      'waiting.fillBot.hungerBelow with condition "blind": needs hud.ownHealth, because a computer player sees only what a person in its seat would see',
    ]);
    // Without hungerBelow it may starve: a warning for each condition with starvation, none without.
    const hungry = checkStudyConditions(fill({ policy: 'cleaner' }), three);
    expect(hungry.problems).toEqual([]);
    expect(hungry.warnings.filter((w) => w.startsWith('waiting.fillBot'))).toEqual([
      'waiting.fillBot with condition "starvation-2024": has no hungerBelow, so a computer player that does not eat when hungry runs out of health after about 30 seconds. Give waiting.fillBot a hungerBelow (for example 10) to have it eat when its health is low',
      'waiting.fillBot with condition "blind": has no hungerBelow, so a computer player that does not eat when hungry runs out of health after about 30 seconds. Give waiting.fillBot a hungerBelow (for example 10) to have it eat when its health is low',
    ]);
    // Other ways of handling a shortfall have no fill bot to check.
    expect(checkStudyConditions(study({ waiting: { onShortfall: 'release', fillBot: { policy: 'greedy', hungerBelow: 10 } } }), new Map([['starvation-2024', three.get('points')!]])).problems).toEqual([]);
  });

  it('refuses a condition in which every seat is a computer player', () => {
    const bots = condition({ id: 'bots', group: { size: 2, min: 2 }, bots: { seats: [{ seat: 1, policy: 'greedy' }, { seat: 2, policy: 'cleaner' }] } });
    const s = study({ conditions: { list: ['starvation-2024', 'bots'] } });
    expect(checkStudyConditions(s, new Map([...conditions, ['bots', bots]])).problems).toEqual([
      'group with condition "bots": every seat is a computer player, so nobody could join this condition',
    ]);
  });

  describe('instruction overrides', () => {
    // Two conditions that differ only in whose scores the screen shows.
    const two = new Map([
      ['all', condition({ id: 'all', hud: { scores: 'all' } })],
      ['own', condition({ id: 'own', hud: { scores: 'own' } })],
    ]);
    const overriding = (overrides: Record<string, unknown>, list = ['all', 'own'], quiz = {}) => study({ conditions: { list }, instructions: { overrides }, quiz });
    const ownQuiz = { auto: false, extra: [{ id: 'sky', text: 'The sky is?', choices: ['Blue', 'Green'], answer: 'Blue', explanation: 'It is blue.' }] };

    it('warn when the conditions would show different text on the page, since the override is shown to all of them', () => {
      const s = overriding({ screen: { body: ["Every player's score is shown next to their letter."] } });
      expect(checkStudyConditions(s, two).warnings).toEqual([
        'instructions.overrides.screen: conditions "all" and "own" would show different text on this page, but your text is shown to both',
      ]);
      // A title only replaces the title, which is the same for both.
      expect(checkStudyConditions(overriding({ screen: { title: 'What you see' } }), two).warnings).toEqual([]);
      expect(checkStudyConditions(overriding({ screen: { body: ['x'] } }, ['all']), two).warnings).toEqual([]);
    });

    it('warn when the quiz still asks about what the page said', () => {
      const s = overriding({ trash: { body: ['Trash appears in the river.'] } });
      expect(checkStudyConditions(s, two).warnings).toEqual([
        'instructions.overrides.trash: the quiz still asks: How many points does removing a piece of trash give you? Check that your text still says it.',
      ]);
      expect(checkStudyConditions(overriding({ trash: { body: ['x'] } }, ['all', 'own'], ownQuiz), two).warnings).toEqual([]);
    });

    it('say nothing for a page that is the same everywhere and has no quiz question', () => {
      expect(checkStudyConditions(overriding({ field: { body: ['The field.'] } }), two).warnings).toEqual([]);
    });
  });

  it('reports a condition that was not loaded', () => {
    expect(checkStudyConditions(study(), new Map()).problems).toEqual(['conditions.list: there is no loaded condition "starvation-2024"']);
  });

  it('refuses start_smaller where a smaller game would give the punishment leader another letter than the instructions name', () => {
    // Size 4, min 3, a computer player on seat 4: a smaller game has 2 people.
    const leaderOn = (leaderSeat: number, botSeat: number) =>
      new Map([
        ['led', condition({ id: 'led', group: { size: 4, min: 3 }, punishment: { enabled: true, who: 'leader', leaderSeat }, bots: { seats: [{ seat: botSeat, policy: 'cleaner' }] } })],
      ]);
    const smaller = study({ conditions: { list: ['led'] }, waiting: { onShortfall: 'start_smaller' } });
    expect(checkStudyConditions(smaller, leaderOn(3, 4)).problems).toEqual([
      'punishment.leaderSeat with condition "led": a smaller game (start_smaller) has seats 1, 3 and 4, so the leader on seat 3 would be player B while the instructions name player C. Choose a lower leaderSeat, move the computer players to lower seats, or use another waiting.onShortfall',
    ]);
    // The leader's letter holds: a lower leader seat, the computer player below the leader, or only full games.
    expect(checkStudyConditions(smaller, leaderOn(2, 4)).problems).toEqual([]);
    expect(checkStudyConditions(smaller, leaderOn(3, 1)).problems).toEqual([]);
    expect(checkStudyConditions(study({ conditions: { list: ['led'] }, waiting: { onShortfall: 'fill_bots' } }), leaderOn(3, 4)).problems).toEqual([]);
    expect(checkStudyConditions(study({ conditions: { list: ['led'] }, waiting: { onShortfall: 'release' } }), leaderOn(3, 4)).problems).toEqual([]);
  });
});

describe('the seats of a group', () => {
  const rules = (changes: SettingsInput) => condition(changes).settings;

  it('are the seats the condition does not give to computer players, the lowest first', () => {
    expect(peopleSeats(rules({ group: { size: 4, min: 3 }, bots: { seats: [{ seat: 2, policy: 'cleaner' }] } }))).toEqual([1, 3, 4]);
    expect(fewestPeople(rules({ group: { size: 4, min: 3 }, bots: { seats: [{ seat: 2, policy: 'cleaner' }] } }))).toBe(2);
    expect(fewestPeople(rules({ group: { size: 3, min: 1 } }))).toBe(1);
  });

  it('put the punishment leader first, so a smaller group always has its leader', () => {
    const led = rules({ group: { size: 4, min: 3 }, punishment: { enabled: true, who: 'leader', leaderSeat: 3 }, bots: { seats: [{ seat: 4, policy: 'cleaner' }] } });
    expect(peopleSeats(led)).toEqual([3, 1, 2]);
    expect(seatsOfSmallestGame(led)).toEqual([1, 3, 4]);
    expect(seatsOfSmallestGame(led, 1)).toEqual([3, 4]);
    // Everyone may punish: no seat comes first.
    expect(peopleSeats(rules({ group: { size: 4, min: 3 }, punishment: { enabled: true, who: 'everyone', leaderSeat: 3 } }))).toEqual([1, 2, 3, 4]);
  });
});

describe('the study files in config/studies', () => {
  it('are the four the build asks for', () => {
    expect(listStudies()).toEqual(['lab', 'local-test', 'pilot-prolific', 'pilot-sona']);
  });

  it('validate, with only the example values to warn about: the consent text, the codes and the credit link', () => {
    const report = validateAll();
    expect(report.problems).toEqual([]);
    expect(report.warnings.filter((w) => w.includes('consent:'))).toEqual(
      listStudies().map((id) => `studies/${id}.yaml: consent: content/consent-example.md is a placeholder; replace it with the ethics-approved text before the study runs`),
    );
    expect(report.warnings.filter((w) => !w.includes('consent:'))).toEqual([
      'studies/pilot-prolific.yaml: platform.completion: C1RIVER, C2NOGRP, C3DROP, C4QUIZ, C5DECL are codes from the example study files. If this is a real study, use the codes from its Prolific study page',
      'studies/pilot-sona.yaml: platform.creditUrl: https://example.sona-systems.com/webstudy_credit.aspx?experiment_id=123&credit_token=0123456789abcdef&survey_code={id} is an example address, so nobody can be sent there; put in the real link before the study runs',
    ]);
  });

  it('warn about example links and codes in any study', () => {
    const sona = (creditUrl: string) => exampleValueWarnings(parseStudy({ ...base, platform: { kind: 'sona', idParam: 'id', creditUrl } }));
    expect(sona('https://uni.sona-systems.com/webstudy_credit.aspx?survey_code={id}')).toEqual([]);
    expect(sona('https://example.sona-systems.com/webstudy_credit.aspx?survey_code={id}')).toHaveLength(1);
    const generic = parseStudy({ ...base, platform: { kind: 'generic', idParam: 'pid', redirect: 'https://example.org/done?pid={id}' }, after: { redirect: 'https://survey.example.com/s?p={participant_id}' } });
    expect(exampleValueWarnings(generic).map((w) => w.split(':')[0])).toEqual(['after.redirect', 'platform.redirect']);
    expect(isExampleHost('https://www.example.net/x')).toBe(true);
    expect(isExampleHost('https://examples.org/x')).toBe(false);
    const codes = (completed: string) =>
      exampleValueWarnings(
        parseStudy({
          ...base,
          platform: { kind: 'prolific', completion: { completed: { code: completed }, no_group: { code: 'N2' }, dropped: { code: 'D3' }, failed_quiz: { code: 'F4' }, declined: { code: 'X5' } } },
        }),
      );
    expect(codes('C1RIVER')).toEqual([
      'platform.completion: C1RIVER is a code from the example study files. If this is a real study, use the codes from its Prolific study page',
    ]);
    expect(codes('ABC123')).toEqual([]);
  });

  it('load with their conditions and consent text', () => {
    const pilot = loadStudy('pilot-prolific');
    expect(pilot.study.platform.kind).toBe('prolific');
    expect([...pilot.conditions.keys()]).toEqual(['starvation-2024']);
    expect(pilot.consent).toContain('# Consent to take part');
    expect(pilot.file).toMatch(/config\/studies\/pilot-prolific\.yaml$/);
    expect(loadAllStudies().size).toBe(4);
  });

  it('match their stated purpose', () => {
    expect(loadStudy('pilot-sona').study.platform.kind).toBe('sona');
    expect(loadStudy('lab').study.platform).toMatchObject({ kind: 'lab' });
    const test = loadStudy('local-test');
    expect(test.study.conditions).toEqual({ assign: 'fixed', list: ['test-short'] });
    expect(test.study.practice.durationSeconds).toBeLessThanOrEqual(10);
    expect(test.study.waiting.maxWaitSeconds).toBeLessThanOrEqual(30);
  });

  it('keep the surveys short, with an attention check after the game in the pilots', () => {
    for (const id of ['pilot-prolific', 'pilot-sona']) {
      const { questions } = loadStudy(id).study;
      expect(questions.pre.length).toBeLessThanOrEqual(4);
      expect(questions.post.length).toBeLessThanOrEqual(7);
      expect(questions.post.some((q) => q.type === 'single' && q.expected !== undefined)).toBe(true);
    }
  });
});

describe('loading problems', () => {
  let dir = '';
  const setup = () => {
    dir = mkdtempSync(join(tmpdir(), 'river-studies-'));
    cpSync(defaultConfigDir(), dir, { recursive: true });
    rmSync(join(dir, 'studies'), { recursive: true });
    cpSync(join(defaultConfigDir(), 'studies'), join(dir, 'studies'), { recursive: true });
  };
  const write = (path: string, text: string) => writeFileSync(join(dir, path), text);
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('name the file and the field', () => {
    setup();
    const lab = 'title: T\nplatform: { kind: lab }\nconsent: content/consent-example.md\nquestions: { pre: [{ id: a, type: number, text: A }], post: [{ id: b, type: number, text: B }] }\n';
    write('studies/no-condition.yaml', `${lab}conditions: { list: [lake] }\n`);
    write('studies/no-consent.yaml', `${lab.replace('consent-example', 'missing')}conditions: { list: [test-short] }\n`);
    write('studies/wrong-id.yaml', 'id: other\n');
    write('studies/bad-yaml.yaml', 'title: [1, 2\n');
    write('studies/typo.yaml', `${lab}conditions: { list: [test-short] }\nqestions: {}\n`);
    const { problems } = validateAll(dir);
    expect(problems).toEqual([
      expect.stringMatching(/^studies\/bad-yaml\.yaml: the file is not valid YAML: /),
      'studies/no-condition.yaml: conditions.list[1]: there is no condition "lake" (looked for conditions/lake.yaml)',
      'studies/no-consent.yaml: consent: there is no file content/missing.md',
      'studies/typo.yaml: qestions: is not a known field. Did you mean "questions"?',
      'studies/wrong-id.yaml: id is "other" but the file is called wrong-id.yaml; they must match',
    ]);
    expect(() => loadStudy('typo', dir)).toThrow(ConfigError);
    expect(() => loadAllStudies(dir)).toThrow(/studies\/no-condition\.yaml/);
  });

  it('include the problems of a broken condition the study uses', () => {
    setup();
    write('conditions/broken.yaml', 'trash: { intervall: 1 }\n');
    write('studies/uses-broken.yaml', 'title: T\nplatform: { kind: lab }\nsteps: { consent: false, pre: false, post: false }\nconditions: { list: [broken] }\n');
    expect(() => loadStudy('uses-broken', dir)).toThrow(
      'studies/uses-broken.yaml: conditions.list[1]: the condition "broken" is not valid:\n  - conditions/broken.yaml: trash.intervall: is not a known setting. Did you mean "interval"?',
    );
  });
});
