// Everything the browser needs to run a study for one participant, and nothing it may not see:
// no completion codes, no quiz answers, no attention-check answers, no seeds, no bot seats, and
// not the study's title, which is for researchers (the tab always says "The orchard game").
import { expandSettings, type MapDef, type SeatSpec, type Settings, type SettingsInput } from '@river/engine';
import type { ConditionRules, InstructionPage } from '../instructions/types.js';
import { money } from '../instructions/pages.js';
import { publicPlatform, type PublicPlatform } from '../platforms/index.js';
import { publicQuestion, type PublicQuestion } from '../questions/schema.js';
import { publicQuizQuestion, type PublicQuizQuestion } from '../quiz.js';
import { fewestPeople, peopleSeats } from '../seats.js';
import { activeSteps, type StepName } from '../steps.js';
import { practiceSeats, practiceSettings, studyInstructions, studyQuiz } from './conditions.js';
import type { Study } from './schema.js';

export interface PublicStudyConfig {
  studyId: string;
  platform: PublicPlatform;
  /** The steps this participant goes through, in order (for the row of dots). */
  steps: StepName[];
  /** The consent text (Markdown), or null when the study has no consent step. */
  consent: string | null;
  questions: { pre: PublicQuestion[]; post: PublicQuestion[] };
  instructions: InstructionPage[];
  quiz: { questions: PublicQuizQuestion[]; attempts: number };
  /** The practice round, played in the browser on the condition's map. Null when switched off. */
  practice: { durationSeconds: number; settings: Settings; seats: SeatSpec[] } | null;
  /** The condition's rules and map, for the browser's engine (prediction, drawing). */
  condition: { settings: Settings; map: MapDef };
  pay: { base: string; bonusPerPoint: number; currency: string | null; bonusText: string | null; waitingNote: string };
  waiting: {
    maxWaitSeconds: number;
    readySeconds: number;
    onShortfall: Study['waiting']['onShortfall'];
    /** The people a full group needs: the seats not played by the condition's computer players. */
    groupSize: number;
    /** The fewest people start_smaller starts a game with (computer players not counted). */
    groupMin: number;
  };
  audio: { enabled: boolean };
  device: { desktopOnly: boolean; minWidth: number };
}

export interface PublicConfigInput {
  study: Study;
  condition: ConditionRules;
  /** The consent file's text, loaded by the caller. */
  consent: string | null;
}

/** Builds the browser's copy of a study for one condition. Pure; cache it per study and condition. */
export function publicStudyConfig({ study, condition, consent }: PublicConfigInput): PublicStudyConfig {
  const { settings, map } = condition;
  const { steps, pay } = study;
  return {
    studyId: study.id,
    platform: publicPlatform(study.platform),
    steps: activeSteps(steps),
    consent: steps.consent ? consent : null,
    questions: {
      pre: steps.pre ? study.questions.pre.map(publicQuestion) : [],
      post: steps.post ? study.questions.post.map(publicQuestion) : [],
    },
    instructions: steps.instructions ? studyInstructions(study, condition).pages : [],
    quiz: { questions: steps.quiz ? studyQuiz(study, condition).map(publicQuizQuestion) : [], attempts: study.quiz.attempts },
    practice: steps.practice ? practiceRound(study, settings) : null,
    condition: { settings: browserSettings(settings), map },
    pay: {
      base: pay.base,
      bonusPerPoint: pay.bonusPerPoint,
      currency: pay.currency,
      bonusText: pay.bonusPerPoint > 0 ? `${money(pay.bonusPerPoint, pay.currency)} for each point` : null,
      waitingNote: pay.waitingNote,
    },
    waiting: {
      maxWaitSeconds: study.waiting.maxWaitSeconds,
      readySeconds: study.waiting.readySeconds,
      onShortfall: study.waiting.onShortfall,
      groupSize: peopleSeats(settings).length,
      groupMin: fewestPeople(settings),
    },
    audio: { enabled: study.audio.enabled },
    device: { desktopOnly: study.device.desktopOnly, minWidth: study.device.minWidth },
  };
}

function practiceRound(study: Study, condition: Settings): NonNullable<PublicStudyConfig['practice']> {
  const settings = practiceSettings(study, condition);
  return { durationSeconds: study.practice.durationSeconds, settings, seats: practiceSeats(settings) };
}

/**
 * The condition's settings as a browser may hold them. Its name and label could tell a participant
 * what is being studied, a fixed seed would let a browser foresee spawns, and bot seats say who is
 * a computer player even where that is not disclosed. (Practice settings need none of this: they
 * are made with no name, no seed and only the practice bots.)
 */
export function browserSettings(settings: Settings): Settings {
  const hidden: SettingsInput = { ...(settings as SettingsInput), id: 'condition', label: '', seed: null, bots: { ...settings.bots, seats: [] } };
  return expandSettings(hidden);
}
