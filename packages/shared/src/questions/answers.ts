// Checking submitted answers. The server calls validateAnswers on every submission; the browser
// can call it per page to show the same messages before sending.
import { num } from '../text.js';
import { maxLength, type Question } from './schema.js';

export type AnswerValue = string | number | string[];
/** Answers by question id. null = an optional question left unanswered. */
export type Answers = Record<string, AnswerValue | null>;

export interface AnswerProblem {
  /** The question id ('' for a problem with the submission as a whole). */
  id: string;
  /** For the participant, in plain words. */
  message: string;
}

export type AnswersResult = { ok: true; answers: Answers } | { ok: false; problems: AnswerProblem[] };

export interface ValidateOptions {
  /** Check only the questions on this page. */
  page?: number;
}

/**
 * Checks answers against their questions and returns them cleaned (text trimmed, unanswered
 * optional questions as null). Unknown question ids are a problem, so nothing unexpected is stored.
 */
export function validateAnswers(questions: readonly Question[], submitted: unknown, options: ValidateOptions = {}): AnswersResult {
  if (submitted === null || typeof submitted !== 'object' || Array.isArray(submitted)) {
    return { ok: false, problems: [{ id: '', message: 'The answers did not arrive in the expected form. Please try again.' }] };
  }
  const given = submitted as Record<string, unknown>;
  const inScope = options.page === undefined ? questions : questions.filter((q) => q.page === options.page);
  const problems: AnswerProblem[] = [];
  const answers: Answers = {};

  for (const id of Object.keys(given)) {
    if (!inScope.some((q) => q.id === id)) problems.push({ id, message: 'There is no such question here.' });
  }
  for (const question of inScope) {
    const checked = checkAnswer(question, given[question.id]);
    if ('problem' in checked) problems.push({ id: question.id, message: checked.problem });
    else answers[question.id] = checked.value;
  }
  return problems.length ? { ok: false, problems } : { ok: true, answers };
}

type Checked = { value: AnswerValue | null } | { problem: string };

/** One answer: its cleaned value, or what the participant should change. */
export function checkAnswer(question: Question, raw: unknown): Checked {
  const value = typeof raw === 'string' ? raw.trim() : raw;
  const empty = value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);
  if (empty) return question.required ? { problem: missingMessage(question) } : { value: null };

  switch (question.type) {
    case 'single':
      if (typeof value !== 'string' || !question.choices.some((c) => c.value === value)) return { problem: 'Please choose one of the options.' };
      return { value };

    case 'multi': {
      const values = question.choices.map((c) => c.value);
      if (!Array.isArray(value) || !value.every((v) => typeof v === 'string' && values.includes(v)) || new Set(value).size !== value.length) {
        return { problem: 'Please choose from the options shown.' };
      }
      if (question.minPicks !== undefined && value.length < question.minPicks) return { problem: `Please choose at least ${question.minPicks}.` };
      if (question.maxPicks !== undefined && value.length > question.maxPicks) return { problem: `Please choose at most ${question.maxPicks}.` };
      // Stored in the order the choices are listed, so equal answers look equal.
      return { value: values.filter((v) => value.includes(v)) };
    }

    case 'likert':
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > question.scale) {
        return { problem: 'Please choose a point on the scale.' };
      }
      return { value };

    case 'slider': {
      const onStep = typeof value === 'number' && Math.abs(Math.round((value - question.min) / question.step) * question.step - (value - question.min)) < 1e-9;
      if (typeof value !== 'number' || !Number.isFinite(value) || value < question.min || value > question.max || !onStep) {
        return { problem: `Please choose a value from ${num(question.min)} to ${num(question.max)}.` };
      }
      return { value };
    }

    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return { problem: 'Please enter a number.' };
      if (question.integer && !Number.isInteger(value)) return { problem: 'Please enter a whole number.' };
      const { min, max } = question;
      if ((min !== undefined && value < min) || (max !== undefined && value > max)) return { problem: rangeMessage(min, max) };
      return { value };
    }

    case 'text': {
      if (typeof value !== 'string') return { problem: 'Please type your answer.' };
      const limit = maxLength(question);
      if (value.length > limit) return { problem: `Please keep your answer to ${limit} characters or fewer.` };
      return { value };
    }
  }
}

function missingMessage(question: Question): string {
  switch (question.type) {
    case 'multi':
      return question.minPicks && question.minPicks > 1 ? `Please choose at least ${question.minPicks}.` : 'Please choose at least one.';
    case 'slider':
      // The slider has no thumb until it is answered, so there is nothing to move yet.
      return 'Please choose a point on the line.';
    case 'text':
      return 'Please type your answer.';
    default:
      return 'Please answer this question.';
  }
}

function rangeMessage(min: number | undefined, max: number | undefined): string {
  if (min !== undefined && max !== undefined) return `Please enter a number from ${num(min)} to ${num(max)}.`;
  if (min !== undefined) return `Please enter a number of at least ${num(min)}.`;
  return `Please enter a number of at most ${num(max!)}.`;
}

/** Questions grouped by page, pages in increasing order, questions in file order. */
export function questionPages<Q extends { page: number }>(questions: readonly Q[]): Q[][] {
  const pages = [...new Set(questions.map((q) => q.page))].sort((a, b) => a - b);
  return pages.map((page) => questions.filter((q) => q.page === page));
}

export interface AttentionResult {
  id: string;
  passed: boolean;
}

/** Whether each attention check (a single-choice question with `expected`) was answered as expected. */
export function attentionResults(questions: readonly Question[], answers: Answers): AttentionResult[] {
  return questions.flatMap((q) => (q.type === 'single' && q.expected !== undefined ? [{ id: q.id, passed: answers[q.id] === q.expected }] : []));
}
