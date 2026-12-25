// The real study data written by dev/make-fixtures.ts, for the screen gallery and the tests.
import type { Finish, NoGroupReason, Outcome, PublicQuestion, PublicStudyConfig, QuizFeedback } from '@river/shared';
import labJson from './fixtures/lab.json';
import localTestJson from './fixtures/local-test.json';
import pilotProlificJson from './fixtures/pilot-prolific.json';
import pilotSonaJson from './fixtures/pilot-sona.json';
import showcaseJson from './fixtures/question-showcase.json';

export interface StudyFixture {
  studyId: string;
  platform: string;
  /** The browser's config for each of the study's conditions. */
  conditions: Record<string, PublicStudyConfig>;
  /** A quiz try with the first two answers wrong, per condition: the answers sent, and the feedback. */
  quizTry: Record<string, Record<string, string>>;
  quizFeedback: Record<string, QuizFeedback>;
  /** The done screen for every outcome (no_group as timed out, when no reason was saved). */
  finishes: Record<Outcome, Finish>;
  /** The no_group done screen for each reason the server records. */
  noGroup: Record<NoGroupReason, Finish>;
}

export const FIXTURES = {
  'pilot-prolific': pilotProlificJson as unknown as StudyFixture,
  'pilot-sona': pilotSonaJson as unknown as StudyFixture,
  lab: labJson as unknown as StudyFixture,
  'local-test': localTestJson as unknown as StudyFixture,
} satisfies Record<string, StudyFixture>;

export type FixtureStudy = keyof typeof FIXTURES;

/** The config of a study's first condition (or the named one). */
export function fixtureConfig(study: FixtureStudy, condition?: string): PublicStudyConfig {
  const { conditions } = FIXTURES[study];
  return conditions[condition ?? Object.keys(conditions)[0]!]!;
}

/** One question of every type and option (two pages). */
export const QUESTION_SHOWCASE = showcaseJson as unknown as PublicQuestion[];
