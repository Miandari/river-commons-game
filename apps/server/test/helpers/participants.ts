// Participants for tests: study links for every platform, devices, and valid (or wrong)
// submissions for every step, so a test can walk a session to any step.
import {
  PROLIFIC_PARAMS,
  studyQuiz,
  type Answers,
  type ConditionRules,
  type DeviceInfo,
  type Question,
  type StepRequest,
  type StepName,
  type Study,
} from '@river/shared';

export const DESKTOP: DeviceInfo = { width: 1280, height: 800, mobile: false, pointer: 'fine' };
export const NARROW: DeviceInfo = { width: 700, height: 800, mobile: false, pointer: 'fine' };
export const PHONE: DeviceInfo = { width: 390, height: 844, mobile: true, pointer: 'coarse' };

let counter = 0;

/** A fresh id of `length` letters and digits (Prolific ids are 24). */
export function freshId(length = 24): string {
  counter += 1;
  const stamp = `${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2)}`.replace(/[^a-z0-9]/g, '');
  return stamp.padEnd(length, '0').slice(-length);
}

/** The query string a study link carries for one participant (a fresh one unless `id` is given). */
export function linkQuery(study: Study, id: string = freshId()): string {
  const platform = study.platform;
  switch (platform.kind) {
    case 'prolific':
      return `?${PROLIFIC_PARAMS.map((p, i) => `${p}=${i === 0 ? id : freshId()}`).join('&')}`;
    case 'sona':
    case 'generic':
    case 'lab':
      return `?${platform.idParam}=${id}`;
    case 'play':
      return '';
  }
}

/** A random tab id, as the browser makes one per tab. */
export function newTab(): string {
  return `tab-${freshId(12)}`;
}

/** Answers that pass validation for every question. */
export function validAnswers(questions: readonly Question[]): Answers {
  return Object.fromEntries(questions.map((q) => [q.id, validAnswer(q)]));
}

function validAnswer(q: Question): Answers[string] {
  switch (q.type) {
    case 'single':
      return q.expected ?? q.choices[0]!.value;
    case 'multi':
      return [q.choices[0]!.value];
    case 'likert':
      return 1;
    case 'slider':
      return q.min;
    case 'number':
      return q.min ?? 1;
    case 'text':
      return q.required ? 'An answer.' : null;
  }
}

/** The right answer to every quiz question. */
export function rightQuizAnswers(study: Study, rules: ConditionRules): Record<string, string> {
  return Object.fromEntries(studyQuiz(study, rules).map((q) => [q.id, q.answer]));
}

/** Every quiz answer wrong. */
export function wrongQuizAnswers(study: Study, rules: ConditionRules): Record<string, string> {
  return Object.fromEntries(studyQuiz(study, rules).map((q) => [q.id, q.choices.find((c) => c.value !== q.answer)!.value]));
}

export const TIMING = { shownAt: 1_700_000_000_000, doneAt: 1_700_000_005_000 };

/** A valid submission that finishes `step` and moves on. */
export function submission(step: StepName, study: Study, rules: ConditionRules): StepRequest {
  const timing = TIMING;
  switch (step) {
    case 'consent':
      return { step, agreed: true, timing };
    case 'pre':
    case 'post':
      return { step, answers: validAnswers(study.questions[step]), timing };
    case 'instructions':
      return { step, pages: [{ id: 'field', seconds: 4.5 }], timing };
    case 'quiz':
      return { step, answers: rightQuizAnswers(study, rules), timing };
    case 'practice':
      return { step, summary: { secondsPlayed: 10, score: 2, eaten: 2, cleaned: 1, out: false, presses: 14, endedEarly: false }, timing };
    default:
      throw new Error(`The browser cannot finish the ${step} step.`);
  }
}
