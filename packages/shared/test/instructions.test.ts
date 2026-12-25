import type { Settings, SettingsInput } from '@river/engine';
import { describe, expect, it } from 'vitest';
import { AUTO_QUIZ_IDS, buildInstructions, money, type InstructionOptions, type Instructions, type PageId } from '../src/index.js';
import { condition, shipped, SHIPPED_CONDITIONS, withMap } from './helpers.js';

const text = (rules = condition(), options: InstructionOptions = {}) => buildInstructions(rules, { demos: false, ...options });
const page = (made: Instructions, id: PageId) => made.pages.find((p) => p.id === id);
const body = (made: Instructions, id: PageId) => page(made, id)?.body.join(' ') ?? '';

/** Every sentence a participant can read: page titles and bodies, quiz questions, choices and explanations. */
function allText(made: Instructions): string[] {
  return [
    ...made.pages.flatMap((p) => [p.title, ...p.body]),
    ...made.quiz.flatMap((q) => [q.text, q.explanation, ...q.choices.map((c) => c.label)]),
  ];
}

/** Conditions that between them switch every rule on and off. */
const VARIANTS: Record<string, SettingsInput> = {
  defaults: {},
  points: { starvation: { enabled: false } },
  linear: { oranges: { growth: { mode: 'linear', fullAtTrash: 2, zeroAtTrash: 12 } } },
  always: { oranges: { growth: { mode: 'always' } } },
  clean: { oranges: { growth: { mode: 'limit', maxTrash: 0 } } },
  freeze: { punishment: { enabled: true } },
  costly: { punishment: { enabled: true, cost: { points: 1, health: 2 }, effect: { points: 3, health: 4, freezeSeconds: 0 }, reveal: 'everyone' } },
  leader: { punishment: { enabled: true, who: 'leader', leaderSeat: 2, reveal: 'none', key: 'KeyP' } },
  hidden: { hud: { scores: 'none', timer: false, ownHealth: false, cleaned: 'all' }, disconnect: { avatarWhileAway: 'hide' } },
  own: { hud: { scores: 'own', othersHealth: true, cleaned: 'own' }, movement: { playersBlock: false } },
  rounds: { rounds: { count: 3, durationSeconds: 150, breakSeconds: 10, carryScores: false } },
  add: { starvation: { onOrange: { mode: 'add', amount: 10 }, whenOut: 'leave' } },
};

const PAY = { base: '£3.00', bonusPerPoint: 0.02, currency: 'GBP' };

describe('instruction pages', () => {
  it('appear in order, each only when its rule is on', () => {
    const ids = (changes: SettingsInput, options?: InstructionOptions) => text(condition(changes), options).pages.map((p) => p.id);
    expect(ids({}, { pay: PAY })).toEqual(['field', 'moving', 'oranges', 'trash', 'growth', 'others', 'health', 'out', 'game', 'screen', 'pay']);
    expect(ids(VARIANTS.points!)).toEqual(['field', 'moving', 'oranges', 'trash', 'growth', 'others', 'game', 'screen']);
    expect(ids(VARIANTS.freeze!)).toContain('punishment');
    expect(ids({ starvation: { enabled: false }, punishment: { enabled: true } })).toEqual([
      'field', 'moving', 'oranges', 'trash', 'growth', 'others', 'punishment', 'game', 'screen',
    ]);
  });

  it('describe the 2023 field and the default rules with the numbers from the settings', () => {
    const made = text(shipped('starvation-2024'), { players: { min: 3, max: 4 }, pay: PAY });
    expect(body(made, 'field')).toBe(
      'The field has an orchard at the bottom and a river at the top, with a strip of bank in between. ' +
        'Oranges grow in the orchard. Trash appears in the river. Each game has 3 to 4 players, including you.',
    );
    expect(body(made, 'oranges')).toContain('Each orange you eat gives you +1 point.');
    expect(body(made, 'trash')).toContain('A new piece of trash appears in the river every 1 to 2 seconds.');
    expect(body(made, 'trash')).toContain('Removing a piece of trash gives no points.');
    expect(body(made, 'growth')).toBe(
      'A new orange grows in the orchard every 1 to 2 seconds. This happens only while the river holds 5 pieces of trash or fewer. ' +
        'When the river holds more, no new oranges grow.',
    );
    expect(body(made, 'health')).toBe(
      'Your health starts at 30. You lose 1 health every second. Eating an orange sets your health back to 30. Your health is shown on the screen.',
    );
    expect(body(made, 'out')).toContain('When your health reaches 0, you are out for the rest of the game.');
    expect(body(made, 'game')).toBe('The game lasts 5 minutes. It starts with a 5-second countdown. The field starts with no oranges and no trash.');
    expect(body(made, 'pay')).toBe('You receive £3.00 for taking part. You also receive £0.02 for each point you score.');
  });

  it('say that an orange tops health up, never down, and that a bigger health is restored in full', () => {
    const partial = text(condition({ starvation: { onOrange: { amount: 20 } } }));
    expect(body(partial, 'health')).toContain('Eating an orange brings your health up to 20 if it is lower.');
    expect(partial.quiz.find((q) => q.id === 'rule_health_orange')!.choices).toContainEqual({ value: 'right', label: 'It goes up to 20 if it was lower.' });
    const big = text(condition({ starvation: { startHealth: 60, maxHealth: 60 } }));
    expect(body(big, 'health')).toContain('Eating an orange sets your health back to 60.');
  });

  it('take every number from the settings', () => {
    const odd: SettingsInput = {
      group: { size: 6, min: 2 },
      rounds: { count: 3, durationSeconds: 135, countdownSeconds: 4, breakSeconds: 12, carryScores: false },
      trash: { interval: { min: 1.25, max: 3.5 }, perSpawn: 2, initial: 6 },
      oranges: { interval: { min: 0.75, max: 1.75 }, perSpawn: 3, initial: 4, growth: { mode: 'limit', maxTrash: 7 } },
      points: { orange: 2, trash: 0.5 },
      starvation: { startHealth: 37, maxHealth: 44, lossPerSecond: 2, onOrange: { mode: 'add', amount: 11 } },
      punishment: { enabled: true, range: 4.5, cost: { points: 2, health: 1 }, effect: { points: 6, health: 3, freezeSeconds: 2.5 }, cooldownSeconds: 7 },
    };
    const rules = condition(odd);
    const made = text(rules, { players: { min: 2, max: 6 }, pay: { base: '£4.50', bonusPerPoint: 0.25, currency: 'GBP' } });
    const allowed = new Set([...settingNumbers(rules.settings), 4.5, 0.25, 0]);
    const pages = made.pages.flatMap((p) => p.body).join(' ');
    const used = [...pages.matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
    expect(used.filter((n) => !allowed.has(n))).toEqual([]);
    for (const shown of ['every 1.25 to 3.5 seconds', '2 pieces of trash appear', '3 new oranges grow', '7 pieces of trash or fewer', '+2 points', '+0.5 points',
      'starts at 37', 'You lose 2 health every second', 'adds 11 health, up to 44', 'about three character widths away or less', 'loses 6 points, loses 3 health and cannot move for 2.5 seconds',
      'It costs you 2 points and 1 health.', 'does nothing for 7 seconds', '3 rounds of 135 seconds each, with a 12-second break', '4-second countdown',
      '4 oranges and 6 pieces of trash', 'Points start again from 0 in each round.', '2 to 6 players', '£0.25 for each point']) {
      expect(pages).toContain(shown);
    }
  });

  it('describe rules only, in neutral words', () => {
    // Nothing about cooperation, commons, dilemmas or fairness, no advice, and no hint that
    // cleaning (or anything else) is good or bad.
    const loaded = /cooperat|collaborat|commons|dilemma|\bfair|strateg|\bgood\b|\bbad\b|\bbest\b|\bbetter\b|\bworse\b|\bshould\b|\bmust\b|\bteam|together|selfish|greed|\bhelp|benefit|sustain|tragedy|\bshar(e|ed|ing)\b|\bwise\b|\bsmart\b|reward|punish|penalt|\bfine\b|\bwin\b|\bharm|pollut|\bdirty\b|\bsave\b|\bprotect|\bcare\b|\bresponsib|\bduty\b/i;
    for (const [name, changes] of Object.entries(VARIANTS)) {
      for (const line of allText(text(condition(changes), { pay: PAY, botsMayFill: true }))) {
        expect(loaded.exec(line)?.[0], `${name}: ${line}`).toBeUndefined();
      }
    }
  });

  it('follow the house style: short plain sentences, no em dashes, exclamation marks, emoji or capitals for effect', () => {
    for (const [name, changes] of Object.entries(VARIANTS)) {
      for (const line of allText(text(condition(changes), { pay: PAY }))) {
        expect(line, name).not.toMatch(/[—–!]|\p{Extended_Pictographic}|\b[A-Z]{3,}\b/u);
        for (const sentence of line.split(/(?<=\.)\s+/)) expect(sentence.split(/\s+/).length, `${name}: ${sentence}`).toBeLessThanOrEqual(22);
      }
    }
  });

  it('change their wording when scores, time or health are hidden', () => {
    const hidden = text(condition(VARIANTS.hidden), { pay: PAY });
    expect(body(hidden, 'screen')).toBe(
      'The time left is not shown. Scores are not shown during the game. Your points are still counted. You also see how many pieces of trash each player has removed.',
    );
    expect(body(hidden, 'pay')).toContain('This counts your points, even though they are not shown during the game.');
    expect(body(hidden, 'others')).not.toContain('scores');
    expect(body(hidden, 'others')).toContain('their character leaves the field until they are back');
    expect(body(hidden, 'health')).toContain('Your health is not shown on the screen.');
    const own = text(condition(VARIANTS.own));
    expect(body(own, 'screen')).toContain('You see your own score, but not the scores of the others.');
    expect(body(own, 'health')).toContain('You also see the health of the other players.');
    expect(body(own, 'others')).toContain('Players can walk through each other.');
  });

  it('describe each growth rule', () => {
    expect(body(text(condition(VARIANTS.linear)), 'growth')).toBe(
      'A new orange grows in the orchard every 1 to 2 seconds. The more trash there is in the river, the less often new oranges grow. ' +
        'With 2 pieces of trash or fewer in the river they grow at the full rate. With 12 pieces or more, none grow.',
    );
    expect(body(text(condition(VARIANTS.always)), 'growth')).toBe(
      'A new orange grows in the orchard every 1 to 2 seconds. Trash in the river does not change how oranges grow.',
    );
    expect(body(text(condition(VARIANTS.clean)), 'growth')).toContain('only while the river holds no trash at all');
  });

  it('describe the key press in neutral words for everyone or a leader', () => {
    expect(body(text(condition(VARIANTS.freeze)), 'punishment')).toBe(
      'You can press the space bar when another player is close: about two character widths away or less. The nearest such player then cannot move for 3 seconds. ' +
        'It costs you nothing. After that, the space bar does nothing for 5 seconds. If no other player is that close, nothing happens. ' +
        'The player it affects is told who pressed.',
    );
    const leader = text(condition(VARIANTS.leader));
    expect(page(leader, 'punishment')?.title).toBe('The P key');
    expect(body(leader, 'punishment')).toContain('Player B can press the P key when another player is close: about two character widths away or less. Nobody else can.');
    expect(body(leader, 'punishment')).toContain('It costs player B nothing.');
    expect(body(leader, 'punishment')).toContain('The player it affects is not told who pressed.');
    expect(body(text(condition(VARIANTS.costly)), 'punishment')).toContain('Every player is told who pressed and who was affected.');
  });

  it('describe rounds, health over rounds and leaving when out', () => {
    const rounds = text(condition(VARIANTS.rounds));
    expect(body(rounds, 'game')).toBe(
      'The game has 3 rounds of 2.5 minutes each, with a 10-second break between them. Each round starts with a 5-second countdown. ' +
        'The field starts with no oranges and no trash. At the start of each round the field is cleared and everyone starts in a new place. ' +
        'Points start again from 0 in each round.',
    );
    expect(body(rounds, 'out')).toContain('you are out until the next round starts');
    expect(body(rounds, 'out')).toContain('A round ends early if every player is out.');
    expect(body(rounds, 'health')).toContain('Health starts again at 30 in each round.');
    const add = text(condition(VARIANTS.add));
    expect(body(add, 'health')).toContain('Eating an orange adds 10 health, up to 30.');
    expect(body(add, 'out')).toContain('Your part in the game then ends, and you go on to the next part of the study.');
  });

  it('say how long being out lasts, so the out page and the quiz agree with what the engine does', () => {
    const outText = (changes: SettingsInput) => {
      const made = text(condition(changes));
      const rule = made.quiz.find((q) => q.id === 'rule_health_zero')!;
      return { page: body(made, 'out'), right: rule.choices.find((c) => c.value === rule.answer)!.label, explanation: rule.explanation };
    };
    // Leaving is for good: nobody who has gone on to the questions comes back in a later round.
    const leave = outText({ rounds: { count: 2 }, starvation: { whenOut: 'leave' } });
    expect(leave.page).toContain('When your health reaches 0, you are out for the rest of the game.');
    expect(leave.page).toContain('Your part in the game then ends, and you go on to the next part of the study.');
    expect(leave.page).not.toContain('next round');
    expect(leave.right).toBe('You are out for the rest of the game.');
    expect(leave.explanation).toBe('When your health reaches 0, you are out for the rest of the game.');

    const watch = outText({ rounds: { count: 2 }, starvation: { whenOut: 'watch', reviveEachRound: true } });
    expect(watch.page).toContain('When your health reaches 0, you are out until the next round starts.');
    expect(watch.page).toContain('You can then watch the others until the round ends. In the next round you play again.');
    expect(watch.page).not.toContain('until the game ends');
    expect(watch.right).toBe('You are out until the next round starts.');

    const stayOut = outText({ rounds: { count: 2 }, starvation: { whenOut: 'watch', reviveEachRound: false } });
    expect(stayOut.page).toContain('you are out for the rest of the game.');
    expect(stayOut.page).toContain('You can then watch the others until the game ends.');

    const single = outText({});
    expect(single.page).toBe(
      'When your health reaches 0, you are out for the rest of the game. A player who is out leaves the field. ' +
        'You can then watch the others until the game ends. The others play on. The game ends early if every player is out.',
    );
    expect(single.right).toBe('You are out for the rest of the game.');
  });

  it('speak of several rivers where an orchard counts more than one', () => {
    const shared = text(withMap({}, { ...TWO_ORCHARDS, id: 'one-orchard', orchards: [{ id: 'orchard', xMin: -27, xMax: 28, yMin: -14, yMax: 2 }] }));
    expect(body(shared, 'growth')).toContain('This happens only while the rivers hold 5 pieces of trash or fewer. When the rivers hold more, no new oranges grow.');
    const rule = shared.quiz.find((q) => q.id === 'rule_growth')!;
    expect(rule.choices.find((c) => c.value === rule.answer)!.label).toBe('When the rivers hold more than 5 pieces of trash.');
  });

  it('describe other maps', () => {
    const two = text(withMap({}, TWO_ORCHARDS));
    expect(body(two, 'field')).toContain('The field has two orchards at the bottom and two rivers at the top');
    expect(body(two, 'growth')).toContain('Each orchard counts only the trash in its own river.');
    expect(body(two, 'trash')).toContain('appears in one of the rivers');
    const walls = text(withMap({}, { ...TWO_ORCHARDS, id: 'walled', walls: [{ xMin: -3.5, xMax: 3.5, yMin: -10.5, yMax: -9.5 }] }));
    expect(body(walls, 'moving')).toContain('until it reaches an edge or a wall');
    expect(walls.quiz[0]!.explanation).toContain('until it reaches an edge or a wall');
  });

  it('say how many players there are and whether some are computer players', () => {
    const field = (changes: SettingsInput, options: InstructionOptions = {}) => body(text(condition(changes), options), 'field');
    expect(field({ group: { size: 4, min: 4 } })).toContain('Each game has 4 players: you and 3 others.');
    expect(field({ group: { size: 2, min: 1 } })).toContain('Each game has 2 players: you and 1 other player.');
    expect(field({ group: { size: 1, min: 1 } })).toContain('You play on your own.');
    expect(field({}, { botsMayFill: true })).toContain('If not enough people join, computer players take the empty places. Their labels say (computer).');
    expect(field({ bots: { disclose: false } }, { botsMayFill: true })).not.toContain('computer');
    expect(body(text(shipped('with-bots')), 'field')).toContain('One of the 4 players is a computer player. Its label says (computer).');
  });

  it('say how many of the players are computer players, as their labels show it', () => {
    const field = (changes: SettingsInput, options: InstructionOptions = {}) => body(text(condition(changes), options), 'field');
    const one = { group: { size: 4, min: 4 }, bots: { seats: [{ seat: 4, policy: 'greedy' }] } };
    const two = { group: { size: 4, min: 4 }, bots: { seats: [{ seat: 3, policy: 'greedy' }, { seat: 4, policy: 'cleaner' }] } };
    expect(field(one)).toContain('One of the 4 players is a computer player. Its label says (computer).');
    expect(field(two)).toContain('2 of the 4 players are computer players. Their labels say (computer).');
    expect(field(one, { players: { min: 3, max: 4 } })).toContain('One of the players is a computer player.');
    expect(field(two, { botsMayFill: true })).toContain(
      '2 of the 4 players are computer players. Their labels say (computer). If not enough people join, computer players also take the empty places.',
    );
    // Without disclosure the labels do not say it either, so neither do the instructions.
    expect(field({ ...one, bots: { ...one.bots, disclose: false } })).not.toContain('computer');
  });

  it('give the key press range in character widths, since the field has no grid', () => {
    const punishPage = (range: number, playerRadius = 0.7) =>
      text(condition({ punishment: { enabled: true, range }, sizes: { playerRadius } }));
    const sentence = (range: number, playerRadius?: number) => body(punishPage(range, playerRadius), 'punishment').split('. ')[0];
    expect(sentence(3)).toBe('You can press the space bar when another player is close: about two character widths away or less');
    expect(sentence(2)).toContain('about one and a half character widths away');
    expect(sentence(1.4)).toContain('about one character width away');
    expect(sentence(0.5)).toContain('about half a character width away');
    expect(sentence(6, 1)).toContain('about three character widths away');
    expect(sentence(42)).toContain('about 30 character widths away');
    const quiz = punishPage(2).quiz.find((q) => q.id === 'rule_punishment')!;
    expect(quiz.text).toBe('What happens when you press the space bar while other players are about one and a half character widths away or closer?');
    for (const made of [punishPage(3), punishPage(2)]) expect(allText(made).join(' ')).not.toMatch(/square/);
  });

  it('can have their title or body replaced by the study', () => {
    const made = text(condition(), { overrides: { trash: { title: 'Litter', body: ['Litter turns up in the river.'] }, moving: { title: 'Keys' } } });
    expect(page(made, 'trash')).toMatchObject({ title: 'Litter', body: ['Litter turns up in the river.'] });
    expect(page(made, 'moving')?.title).toBe('Keys');
    expect(page(made, 'moving')?.body[0]).toBe('Use the arrow keys or the W, A, S and D keys to choose a direction.');
  });

  it('format money as participants read it', () => {
    expect(money(0.02, 'GBP')).toBe('£0.02');
    expect(money(0.05, 'CAD')).toBe('$0.05');
    expect(money(0.015, 'USD')).toBe('$0.015');
    expect(money(1, 'EUR')).toBe('€1.00');
  });
});

describe('the quiz made from a condition', () => {
  it('has one question per rule that is on', () => {
    const ids = (changes: SettingsInput) => text(condition(changes)).quiz.map((q) => q.id);
    expect(ids({})).toEqual(['rule_moving', 'rule_orange_points', 'rule_trash_points', 'rule_growth', 'rule_health_orange', 'rule_health_zero']);
    expect(ids(VARIANTS.points!)).toEqual(['rule_moving', 'rule_orange_points', 'rule_trash_points', 'rule_growth']);
    expect(ids(VARIANTS.freeze!)).toContain('rule_punishment');
  });

  it('uses only the ids studies are told to avoid', () => {
    for (const changes of Object.values(VARIANTS)) {
      for (const q of text(condition(changes)).quiz) expect(AUTO_QUIZ_IDS).toContain(q.id);
    }
  });

  it('always has its right answer among distinct choices', () => {
    for (const [name, changes] of Object.entries(VARIANTS)) {
      for (const q of text(condition(changes)).quiz) {
        expect(q.choices.map((c) => c.value), `${name} ${q.id}`).toContain(q.answer);
        expect(new Set(q.choices.map((c) => c.label)).size, `${name} ${q.id}`).toBe(q.choices.length);
        expect(new Set(q.choices.map((c) => c.value)).size, `${name} ${q.id}`).toBe(q.choices.length);
        expect(q.choices.length, `${name} ${q.id}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it('asks about the numbers in the settings', () => {
    const quiz = text(condition({ points: { orange: 2, trash: 1 }, oranges: { growth: { mode: 'limit', maxTrash: 7 } }, starvation: { maxHealth: 40, onOrange: { mode: 'reset', amount: 40 } } })).quiz;
    const right = (id: string) => {
      const q = quiz.find((x) => x.id === id)!;
      return q.choices.find((c) => c.value === q.answer)!.label;
    };
    expect(right('rule_orange_points')).toBe('2 points');
    expect(right('rule_trash_points')).toBe('1 point');
    expect(right('rule_growth')).toBe('When the river holds more than 7 pieces of trash.');
    expect(right('rule_health_orange')).toBe('It goes back to 40.');
    expect(quiz.find((q) => q.id === 'rule_growth')!.explanation).toBe('New oranges grow only while the river holds 7 pieces of trash or fewer.');
  });

  it('asks about the key press as the condition has it', () => {
    const q = text(condition(VARIANTS.leader)).quiz.find((x) => x.id === 'rule_punishment')!;
    expect(q.text).toBe('What happens when player B presses the P key while other players are about two character widths away or closer?');
    expect(q.choices.find((c) => c.value === q.answer)!.label).toBe('The nearest of them cannot move for 3 seconds.');
    const costly = text(condition(VARIANTS.costly)).quiz.find((x) => x.id === 'rule_punishment')!;
    expect(costly.explanation).toBe('The nearest other player that close loses 3 points and loses 4 health.');
  });

  it('is the same every time for the same condition', () => {
    for (const id of SHIPPED_CONDITIONS) expect(text(shipped(id))).toEqual(text(shipped(id)));
  });
});

const TWO_ORCHARDS = {
  id: 'two',
  bounds: { xMin: -27.45, xMax: 28.45, yMin: -14.45, yMax: 14.45 },
  cells: { xMin: -27, xMax: 28, yMin: -14, yMax: 14 },
  orchards: [
    { id: 'west', xMin: -27, xMax: -1, yMin: -14, yMax: 2, rivers: ['river-west'] },
    { id: 'east', xMin: 2, xMax: 28, yMin: -14, yMax: 2, rivers: ['river-east'] },
  ],
  rivers: [
    { id: 'river-west', xMin: -27, xMax: -1, yMin: 6, yMax: 14 },
    { id: 'river-east', xMin: 2, xMax: 28, yMin: 6, yMax: 14 },
  ],
};

/** The numbers in the settings the text may mention (not the tick rate, sizes or speed). */
function settingNumbers(s: Settings): number[] {
  const { tickRate: _t, sizes: _s, movement: _m, seed: _seed, ...rest } = s;
  const out: number[] = [];
  const walk = (v: unknown) => {
    if (typeof v === 'number') out.push(v, v / 60);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(rest);
  return out;
}
