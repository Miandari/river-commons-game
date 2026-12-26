// What a study makes of one of its conditions: the practice round, the instructions and the quiz.
import {
  checkReferences,
  checkSettings,
  expandSettings,
  getBotPolicy,
  listBotPolicies,
  listOr,
  seatsFor,
  type SeatSpec,
  type Settings,
  type SettingsInput,
} from '@river/engine';
import { buildInstructions } from '../instructions/index.js';
import { autoQuiz } from '../instructions/quiz.js';
import type { ConditionRules, InstructionOptions, Instructions, PageId } from '../instructions/types.js';
import { deepMerge } from '../merge.js';
import { gradeQuiz, type QuizQuestion, type QuizResult } from '../quiz.js';
import { peopleSeats, seatsOfSmallestGame } from '../seats.js';
import { listAnd, seatLetter } from '../text.js';
import type { Study } from './schema.js';

/** The longest countdown a practice round gets, whatever the condition's. */
const PRACTICE_COUNTDOWN_SECONDS = 3;

/** A practice round: how long it lasts and its computer players (seats 2, 3 and so on). */
export interface PracticeBlock {
  readonly durationSeconds: number;
  readonly bots: Study['practice']['bots'];
}

/** The practice round's rules: the condition's, for one round with the practice bots, played in the browser. */
export function practiceSettings(study: Study, condition: Settings): Settings {
  return practiceRules(study.practice, condition);
}

/** A practice round's rules from its block (a study's `practice`, or the play file's) and a condition's settings. */
export function practiceRules(practice: PracticeBlock, condition: Settings): Settings {
  return expandSettings(practiceInput(practice, condition));
}

/** Problems with a practice round under a condition, in plain words (empty when it fits). */
export function practiceProblems(practice: PracticeBlock, condition: ConditionRules): string[] {
  const checked = checkSettings(practiceInput(practice, condition.settings));
  return checked.ok ? checkReferences(checked.value, condition.map) : checked.problems;
}

function practiceInput(practice: PracticeBlock, condition: Settings): SettingsInput {
  const bots = practice.bots;
  const size = 1 + bots.length;
  const p = condition.punishment;
  const changes: SettingsInput = {
    id: 'practice',
    label: '',
    group: { size, min: size },
    rounds: {
      count: 1,
      durationSeconds: practice.durationSeconds,
      countdownSeconds: Math.min(PRACTICE_COUNTDOWN_SECONDS, condition.rounds.countdownSeconds),
      breakSeconds: 0,
    },
    bots: { seats: bots.map((bot, i) => ({ seat: i + 2, ...bot })) },
    seed: null,
    // With who: leader the participant is on the leader's seat in practice, so the key works for
    // them there. With no practice bots nobody is near enough for a press to do anything.
    ...(p.enabled && p.who === 'leader' ? { punishment: { leaderSeat: 1 } } : {}),
  };
  return deepMerge(condition as SettingsInput, changes);
}

/** The practice round's seats: the participant on seat 1, then the practice bots. */
export function practiceSeats(settings: Settings): SeatSpec[] {
  return seatsFor(settings).map((seat) => (seat.bot ? seat : { ...seat, connected: true }));
}

/** What the instruction text needs to know about the study. */
export function instructionOptions(study: Study, settings: Settings): InstructionOptions {
  const { size, min } = settings.group;
  const smaller = study.waiting.onShortfall === 'start_smaller';
  return {
    players: { min: smaller ? min : size, max: size },
    botsMayFill: study.waiting.onShortfall === 'fill_bots',
    pay: { base: study.pay.base, bonusPerPoint: study.pay.bonusPerPoint, currency: study.pay.currency },
    overrides: study.instructions.overrides,
  };
}

export function studyInstructions(study: Study, condition: ConditionRules): Instructions {
  return buildInstructions(condition, instructionOptions(study, condition.settings));
}

/** The quiz with its answers: the generated questions (if quiz.auto) and then the study's own. */
export function studyQuiz(study: Study, condition: ConditionRules): readonly QuizQuestion[] {
  return [...(study.quiz.auto ? autoQuiz(condition) : []), ...study.quiz.extra];
}

/** Grades a quiz submission for a participant in this condition. Called by the server. */
export function gradeStudyQuiz(study: Study, condition: ConditionRules, answers: unknown): QuizResult {
  return gradeQuiz(studyQuiz(study, condition), answers);
}

/**
 * Letters go A, B, C... over the seats a game has, so in a smaller game with an empty seat below
 * the leader's, the leader gets an earlier letter than the instructions name. Says so, or null.
 */
function leaderInSmallerGame(settings: Settings): string | null {
  const p = settings.punishment;
  if (!p.enabled || p.who !== 'leader') return null;
  const seats = seatsOfSmallestGame(settings);
  const shownAs = seats.filter((seat) => seat < p.leaderSeat).length + 1;
  if (shownAs === p.leaderSeat) return null;
  return (
    `a smaller game (start_smaller) has seats ${listAnd(seats.map(String))}, so the leader on seat ${p.leaderSeat} would be ` +
    `player ${seatLetter(shownAs)} while the instructions name player ${seatLetter(p.leaderSeat)}. Choose a lower leaderSeat, ` +
    'move the computer players to lower seats, or use another waiting.onShortfall'
  );
}

export interface StudyReport {
  /** The study cannot run until these are fixed. */
  problems: string[];
  /** Worth a look, but the study can run. */
  warnings: string[];
}

/** Checks that a study and its loaded conditions work together. Pure: the caller loads the files. */
export function checkStudyConditions(study: Study, conditions: ReadonlyMap<string, ConditionRules>): StudyReport {
  const problems: string[] = [];
  const warnings: string[] = [];
  const seenPages = new Set<PageId>();

  for (const id of study.conditions.list) {
    const condition = conditions.get(id);
    if (!condition) {
      problems.push(`conditions.list: there is no loaded condition "${id}"`);
      continue;
    }
    const where = `with condition "${id}"`;
    if (peopleSeats(condition.settings).length === 0) {
      problems.push(`group ${where}: every seat is a computer player, so nobody could join this condition`);
      continue;
    }
    for (const p of practiceProblems(study.practice, condition)) problems.push(`practice ${where}: the practice round does not fit: ${p}`);
    if (study.steps.instructions) {
      const instructions = studyInstructions(study, condition);
      for (const page of instructions.pages) seenPages.add(page.id);
      for (const warning of instructions.warnings) warnings.push(`instructions ${where}: ${warning}`);
    }
    if (study.waiting.onShortfall === 'start_smaller' && condition.settings.group.min === condition.settings.group.size) {
      warnings.push(`waiting.onShortfall ${where}: start_smaller cannot start a smaller game, because group.min equals group.size (${condition.settings.group.size})`);
    }
    if (study.waiting.onShortfall === 'start_smaller') {
      const leader = leaderInSmallerGame(condition.settings);
      if (leader) problems.push(`punishment.leaderSeat ${where}: ${leader}`);
    }
  }

  if (study.waiting.onShortfall === 'fill_bots') {
    const report = checkFillBot(study, conditions);
    problems.push(...report.problems);
    warnings.push(...report.warnings);
  }
  if (study.steps.instructions) {
    for (const page of Object.keys(study.instructions.overrides) as PageId[]) {
      if (!seenPages.has(page)) warnings.push(`instructions.overrides.${page}: no condition in this study shows the "${page}" page, so this text is never used`);
    }
    warnings.push(...overrideWarnings(study, conditions));
  }
  return { problems, warnings };
}

/**
 * The computer player that fills empty seats with fill_bots plays under each condition's rules,
 * so it needs what the engine asks of bots.seats (SettingsSchema): hungerBelow only with
 * starvation and hud.ownHealth. Without hungerBelow under starvation it may starve early.
 */
function checkFillBot(study: Study, conditions: ReadonlyMap<string, ConditionRules>): StudyReport {
  const problems: string[] = [];
  const warnings: string[] = [];
  const bot = study.waiting.fillBot;
  if (!getBotPolicy(bot.policy)) {
    problems.push(`waiting.fillBot.policy: there is no bot policy "${bot.policy}"; known policies are ${listOr(listBotPolicies())}`);
  }
  for (const id of study.conditions.list) {
    const settings = conditions.get(id)?.settings;
    if (!settings) continue;
    const where = `with condition "${id}"`;
    const st = settings.starvation;
    if (bot.hungerBelow !== undefined) {
      if (!st.enabled) problems.push(`waiting.fillBot.hungerBelow ${where}: needs starvation.enabled, because health only exists with starvation`);
      else if (!settings.hud.ownHealth) {
        problems.push(`waiting.fillBot.hungerBelow ${where}: needs hud.ownHealth, because a computer player sees only what a person in its seat would see`);
      }
    } else if (st.enabled && st.lossPerSecond > 0) {
      const seconds = Math.round(st.startHealth / st.lossPerSecond);
      warnings.push(
        `waiting.fillBot ${where}: has no hungerBelow, so a computer player that does not eat when hungry runs out of health after about ${seconds} seconds. ` +
          'Give waiting.fillBot a hungerBelow (for example 10) to have it eat when its health is low',
      );
    }
  }
  return { problems, warnings };
}

/** The auto quiz questions that test what each page says, so an override can be checked against them. */
const QUIZ_FOR_PAGE: Partial<Record<PageId, readonly string[]>> = {
  moving: ['rule_moving'],
  oranges: ['rule_orange_points'],
  trash: ['rule_trash_points'],
  growth: ['rule_growth'],
  health: ['rule_health_orange'],
  out: ['rule_health_zero'],
  punishment: ['rule_punishment'],
};

/**
 * An override is the same text for every condition of the study, while the page it replaces is
 * made from each condition's rules. Warns when the conditions would show different text on that
 * page (one of them then gets text that does not fit its rules), and when the quiz still asks
 * about a rule the page explained.
 */
function overrideWarnings(study: Study, conditions: ReadonlyMap<string, ConditionRules>): string[] {
  const overrides = study.instructions.overrides;
  const pages = Object.keys(overrides) as PageId[];
  if (pages.length === 0) return [];
  const listed = study.conditions.list.filter((id) => conditions.has(id)).map((id) => [id, conditions.get(id)!] as const);
  const generated = listed.map(([id, condition]) => {
    const options = { ...instructionOptions(study, condition.settings), overrides: {}, demos: false };
    const made = buildInstructions(condition, options);
    return { id, pages: new Map(made.pages.map((page) => [page.id, page])), quiz: made.quiz };
  });
  const warnings: string[] = [];
  for (const page of pages) {
    const override = overrides[page]!;
    const shown = generated.filter((g) => g.pages.has(page));
    const texts = shown.map((g) => {
      const made = g.pages.get(page)!;
      return { id: g.id, text: JSON.stringify([override.title ? made.title : null, override.body ? made.body : null]) };
    });
    const other = texts.find((t) => t.text !== texts[0]!.text);
    if (other) {
      warnings.push(
        `instructions.overrides.${page}: conditions "${texts[0]!.id}" and "${other.id}" would show different text on this page, but your text is shown to both`,
      );
    }
    if (!override.body || !study.steps.quiz || !study.quiz.auto) continue;
    const ids = QUIZ_FOR_PAGE[page] ?? [];
    const asked = new Set(shown.flatMap((g) => g.quiz.filter((q) => ids.includes(q.id)).map((q) => q.text)));
    for (const question of asked) warnings.push(`instructions.overrides.${page}: the quiz still asks: ${question} Check that your text still says it.`);
  }
  return warnings;
}

