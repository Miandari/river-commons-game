// What the tests need to know about a study that the browser is not told: the quiz answers.
// Read from the same config folder the server runs with.
import { studyQuiz } from '@river/shared';
import { loadStudy } from '@river/shared/node';
import type { QuizAnswer } from './screens.js';

export interface QuizKey {
  /** The right answer to every question. */
  right: QuizAnswer[];
  /** A wrong answer to every question. */
  wrong: QuizAnswer[];
}

export function quizKey(studyId: string, configDir: string): QuizKey {
  const loaded = loadStudy(studyId, configDir);
  const conditionId = loaded.study.conditions.list[0]!;
  const condition = loaded.conditions.get(conditionId);
  if (!condition) throw new Error(`Study ${studyId} has no condition ${conditionId}`);
  const questions = studyQuiz(loaded.study, { settings: condition.settings, map: condition.map });
  return {
    right: questions.map((q) => ({ text: q.text, value: q.answer })),
    wrong: questions.map((q) => ({ text: q.text, value: q.choices.find((c) => c.value !== q.answer)!.value })),
  };
}
