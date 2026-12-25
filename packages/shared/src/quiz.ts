// The quiz on the rules. Questions come from the condition (see instructions/quiz.ts) plus any
// the study adds. The browser gets them without answers; the server grades them.
import { z } from 'zod';
import { ChoicesSchema, type Choice } from './questions/schema.js';

export interface QuizQuestion {
  id: string;
  text: string;
  choices: readonly Choice[];
  /** The value of the right choice. */
  answer: string;
  /** Shown when the answer was wrong: the rule, in one or two short sentences. */
  explanation: string;
}

/** A quiz question as the browser gets it. */
export type PublicQuizQuestion = Omit<QuizQuestion, 'answer' | 'explanation'>;

export function publicQuizQuestion({ id, text, choices }: QuizQuestion): PublicQuizQuestion {
  return { id, text, choices };
}

/** An extra quiz question in a study file. `answer` may be the right choice's value or its label. */
export const QuizQuestionSchema = z
  .strictObject({
    id: z.string().regex(/^[a-z][a-z0-9_]*$/, 'must start with a small letter and use only small letters, digits and _'),
    text: z.string().min(1),
    choices: ChoicesSchema,
    answer: z.string().min(1),
    explanation: z.string().min(1),
  })
  .transform((q, ctx): QuizQuestion => {
    const right = q.choices.find((c) => c.value === q.answer || c.label === q.answer);
    if (!right) {
      ctx.addIssue({ code: 'custom', path: ['answer'], message: `must be one of the choices (${q.choices.map((c) => c.label).join(', ')})` });
      return z.NEVER;
    }
    return { ...q, answer: right.value };
  });

export interface QuizMistake {
  id: string;
  /** Why the right answer is right. */
  explanation: string;
}

export interface QuizResult {
  /** Every question answered right. */
  passed: boolean;
  right: number;
  total: number;
  /** The questions answered wrong or not at all, in quiz order. */
  wrong: QuizMistake[];
}

/** Grades submitted answers ({ questionId: choiceValue }). Anything not a right answer counts as wrong. */
export function gradeQuiz(questions: readonly QuizQuestion[], submitted: unknown): QuizResult {
  const given = submitted !== null && typeof submitted === 'object' && !Array.isArray(submitted) ? (submitted as Record<string, unknown>) : {};
  const wrong = questions.filter((q) => given[q.id] !== q.answer).map(({ id, explanation }) => ({ id, explanation }));
  return { passed: wrong.length === 0, right: questions.length - wrong.length, total: questions.length, wrong };
}
