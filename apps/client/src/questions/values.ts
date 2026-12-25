// What the inputs hold while the participant answers, and how that becomes the answers the server
// checks. The same validateAnswers the server runs gives the messages, so both always agree.
import { checkAnswer, validateAnswers, type AnswerProblem, type Answers, type AnswerValue, type PublicQuestion, type Question } from '@river/shared';

/** single: choice value; multi: choice values; likert and slider: the number; number and text: what was typed. */
export type DraftValue = string | string[] | number | null;
export type DraftValues = Record<string, DraftValue>;

/** Starting values: answers the server saved earlier, else empty. */
export function initialValues(questions: readonly PublicQuestion[], saved: Answers | null): DraftValues {
  return Object.fromEntries(questions.map((q) => [q.id, fromAnswer(q, saved?.[q.id] ?? null)]));
}

function fromAnswer(question: PublicQuestion, answer: AnswerValue | null): DraftValue {
  if (answer === null) return emptyValue(question);
  if (question.type === 'number' || question.type === 'text') return String(answer);
  return answer;
}

export function emptyValue(question: PublicQuestion): DraftValue {
  switch (question.type) {
    case 'multi':
      return [];
    case 'number':
    case 'text':
      return '';
    default:
      return null;
  }
}

const NUMBER = /^[+-]?(\d+([.]\d*)?|[.]\d+)$/;

/** What is sent for one question. A typed number that is not a number stays text, so the check says so. */
export function toRaw(question: PublicQuestion, value: DraftValue | undefined): unknown {
  if (value === undefined || value === null) return null;
  if (question.type === 'number' && typeof value === 'string') {
    const typed = value.trim();
    if (typed === '') return null;
    return NUMBER.test(typed) ? Number(typed) : typed;
  }
  return value;
}

function asQuestions(questions: readonly PublicQuestion[]): readonly Question[] {
  // A public question is a question without an attention check's expected answer, which
  // validateAnswers does not look at.
  return questions as readonly Question[];
}

export type Checked = { ok: true; answers: Answers } | { ok: false; problems: AnswerProblem[] };

/** Checks the answers on one page, or on every page when `page` is left out. */
export function checkValues(questions: readonly PublicQuestion[], values: DraftValues, page?: number): Checked {
  const scope = page === undefined ? questions : questions.filter((q) => q.page === page);
  const raw = Object.fromEntries(scope.map((q) => [q.id, toRaw(q, values[q.id])]));
  const result = validateAnswers(asQuestions(scope), raw);
  return result.ok ? { ok: true, answers: result.answers } : { ok: false, problems: result.problems };
}

/** The message for one question now, or null when its answer is fine. */
export function problemFor(question: PublicQuestion, value: DraftValue | undefined): string | null {
  const checked = checkAnswer(question as Question, toRaw(question, value));
  return 'problem' in checked ? checked.problem : null;
}
