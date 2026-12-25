// The quiz made from a condition: one question per rule that is on, each with the right answer
// and a short explanation shown when it is answered wrong. Wording matches the pages.
import type { MapDef, Settings } from '@river/engine';
import type { Choice } from '../questions/schema.js';
import type { QuizQuestion } from '../quiz.js';
import { count, listAnd, num, seatLetter } from '../text.js';
import { growthRule, keyName, orangeHealth, outFor, pointsFor, punishEffects, reach, reachWidths, riversCounted, stopsAt, trashCount, type Rivers } from './words.js';

/** The ids of the quiz questions the generator can make, so a study's extra questions avoid them. */
export const AUTO_QUIZ_IDS = [
  'rule_moving',
  'rule_orange_points',
  'rule_trash_points',
  'rule_growth',
  'rule_health_orange',
  'rule_health_zero',
  'rule_punishment',
] as const;

export function autoQuiz({ settings: s, map }: { settings: Settings; map: MapDef }): QuizQuestion[] {
  return [moving(map), orangePoints(s), trashPoints(s), growth(s, riversCounted(map)), healthOrange(s), healthZero(s), punishment(s)].filter(
    (q): q is QuizQuestion => q !== null,
  );
}

function moving(map: MapDef): QuizQuestion {
  const stop = stopsAt(map);
  return {
    id: 'rule_moving',
    text: 'You press the right arrow key once. What does your character do?',
    choices: [
      { value: 'one_square', label: 'It takes one step to the right and stops.' },
      { value: 'keeps_moving', label: `It keeps moving right until it reaches ${stop} or you press another key.` },
      { value: 'while_held', label: 'It moves right only while you hold the key down.' },
    ],
    answer: 'keeps_moving',
    explanation: `Your character keeps moving in the direction you chose until it reaches ${stop} or you press another key.`,
  };
}

function orangePoints(s: Settings): QuizQuestion {
  return pointsQuestion('rule_orange_points', 'How many points does each orange you eat give you?', s.points.orange, pointsFor(s.points.orange, 'Each orange you eat'));
}

function trashPoints(s: Settings): QuizQuestion {
  return pointsQuestion(
    'rule_trash_points',
    'How many points does removing a piece of trash give you?',
    s.points.trash,
    pointsFor(s.points.trash, 'Removing a piece of trash'),
  );
}

function pointsQuestion(id: string, text: string, right: number, explanation: string): QuizQuestion {
  return { id, text, choices: numberChoices(right).map((n) => ({ value: String(n), label: count(n, 'point') })), answer: String(right), explanation };
}

/** The right number and three others near it, in increasing order. */
function numberChoices(right: number): number[] {
  const near = [0, right + 1, right * 2, right + 2, right + 3, right - 1, -right];
  const picked = [right];
  for (const n of near) {
    if (picked.length === 4) break;
    if (!picked.includes(n) && (n >= 0 || right < 0)) picked.push(n);
  }
  return picked.sort((a, b) => a - b);
}

function growth(s: Settings, r: Rivers): QuizQuestion | null {
  const g = s.oranges.growth;
  const explanation = growthRule(s, r).join(' ');
  switch (g.mode) {
    case 'limit': {
      const right = g.maxTrash === 0 ? `When there is any trash in ${r.the}.` : `When ${r.the} ${r.holds} more than ${trashCount(g.maxTrash)}.`;
      const wrong = g.maxTrash === 0 ? 'When there are any oranges in the orchard.' : `When the orchard holds more than ${count(g.maxTrash, 'orange')}.`;
      return {
        id: 'rule_growth',
        text: 'When do new oranges stop growing?',
        choices: [
          { value: 'many_oranges', label: wrong },
          { value: 'half_time', label: 'When half of the time has passed.' },
          { value: 'river_trash', label: right },
          { value: 'never', label: 'They never stop growing.' },
        ],
        answer: 'river_trash',
        explanation: `New oranges grow only while ${r.the} ${r.holds} ${g.maxTrash === 0 ? 'no trash at all' : `${trashCount(g.maxTrash)} or fewer`}.`,
      };
    }
    case 'linear':
      return {
        id: 'rule_growth',
        text: `What happens to new oranges as trash builds up in ${r.the}?`,
        choices: [
          { value: 'more', label: 'More of them grow.' },
          { value: 'fewer', label: `Fewer of them grow, and none with ${num(g.zeroAtTrash)} pieces of trash or more.` },
          { value: 'same', label: 'Nothing changes.' },
        ],
        answer: 'fewer',
        explanation,
      };
    case 'always':
      return {
        id: 'rule_growth',
        text: `Does trash in ${r.the} change how oranges grow?`,
        choices: [
          { value: 'fewer', label: 'Yes. Fewer oranges grow.' },
          { value: 'more', label: 'Yes. More oranges grow.' },
          { value: 'no', label: 'No.' },
        ],
        answer: 'no',
        explanation,
      };
  }
}

function healthOrange(s: Settings): QuizQuestion | null {
  const st = s.starvation;
  if (!st.enabled) return null;
  const { mode, amount } = st.onOrange;
  const right =
    mode === 'add'
      ? `It goes up by ${num(amount)}, but not above ${num(st.maxHealth)}.`
      : amount === st.maxHealth
        ? `It goes back to ${num(amount)}.`
        : `It goes up to ${num(amount)} if it was lower.`;
  return {
    id: 'rule_health_orange',
    text: 'What happens to your health when you eat an orange?',
    choices: [
      { value: 'nothing', label: 'Nothing happens to it.' },
      { value: 'right', label: right },
      { value: 'zero', label: 'It falls to 0.' },
    ],
    answer: 'right',
    explanation: orangeHealth(s),
  };
}

function healthZero(s: Settings): QuizQuestion | null {
  const st = s.starvation;
  if (!st.enabled) return null;
  return {
    id: 'rule_health_zero',
    text: 'What happens when your health reaches 0?',
    choices: [
      { value: 'lose_points', label: 'You lose all your points and play on.' },
      { value: 'refill', label: `Your health goes back to ${num(st.startHealth)} at once.` },
      { value: 'out', label: `You are out ${outFor(s)}.` },
      { value: 'nothing', label: 'Nothing happens.' },
    ],
    answer: 'out',
    explanation: `When your health reaches 0, you are out ${outFor(s)}.`,
  };
}

function punishment(s: Settings): QuizQuestion | null {
  const p = s.punishment;
  if (!p.enabled) return null;
  const effects = punishEffects(s);
  const presses = p.who === 'leader' ? `player ${seatLetter(p.leaderSeat)} presses` : 'you press';
  const choices: Choice[] = [
    { value: 'swap', label: 'The two players swap places.' },
    { value: 'right', label: effects.length ? `The nearest of them ${listAnd(effects)}.` : 'Nothing happens to them.' },
    { value: 'gain', label: 'The player who pressed gets their points.' },
  ];
  if (effects.length) choices.push({ value: 'nothing', label: 'Nothing happens to them.' });
  return {
    id: 'rule_punishment',
    text: `What happens when ${presses} ${keyName(p.key)} while other players are ${reach(reachWidths(s))} away or closer?`,
    choices,
    answer: 'right',
    explanation: effects.length
      ? `The nearest other player that close ${listAnd(effects)}.`
      : `Pressing ${keyName(p.key)} does nothing to the other players.`,
  };
}
