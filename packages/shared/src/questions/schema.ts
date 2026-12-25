// Questions asked before and after the game (SPEC 8). The server validates answers against them
// and the browser renders them.
import type { DeepReadonly } from '@river/engine';
import { z } from 'zod';

export const QUESTION_TYPES = ['single', 'multi', 'likert', 'slider', 'number', 'text'] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

const questionId = () =>
  z.string().regex(/^[a-z][a-z0-9_]*$/, 'must start with a small letter and use only small letters, digits and _ (it becomes a column name)');

/** "Prefer not to say" -> "prefer_not_to_say": a stable value for the data. */
export function choiceValue(label: string): string {
  return label
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

export interface Choice {
  /** What is stored. */
  value: string;
  /** What the participant reads. */
  label: string;
}

/** A choice is its label, or { value, label } to choose the stored value. */
const choice = z
  .union([
    z.string().min(1),
    z.strictObject({ value: z.string().regex(/^[A-Za-z0-9_-]+$/, 'must use only letters, digits, - and _'), label: z.string().min(1) }),
  ])
  .transform((c): Choice => (typeof c === 'string' ? { value: choiceValue(c) || c, label: c } : c));

export const ChoicesSchema = z
  .array(choice)
  .min(2)
  .superRefine((list, ctx) => {
    const seen = new Set<string>();
    list.forEach((c, i) => {
      if (seen.has(c.value)) ctx.addIssue({ code: 'custom', path: [i], message: `the value "${c.value}" is used twice; every choice needs its own` });
      seen.add(c.value);
    });
  });

const common = {
  id: questionId(),
  text: z.string().min(1),
  /** A short note under the question. */
  help: z.string().min(1).optional(),
  required: z.boolean().default(true),
  /** Questions with the same page number are shown together, pages in increasing order. */
  page: z.number().int().min(1).default(1),
};

const endLabels = z.tuple([z.string().min(1), z.string().min(1)]);

const single = z.strictObject({
  ...common,
  type: z.literal('single'),
  choices: ChoicesSchema,
  /** Makes this an attention check: the value a reader picks. Recorded as passed or not; never blocks anyone. */
  expected: z.string().optional(),
});

const multi = z.strictObject({
  ...common,
  type: z.literal('multi'),
  choices: ChoicesSchema,
  minPicks: z.number().int().min(1).optional(),
  maxPicks: z.number().int().min(1).optional(),
});

const likert = z.strictObject({
  ...common,
  type: z.literal('likert'),
  /** Number of points; answers are 1..scale. */
  scale: z.number().int().min(2).max(11).default(7),
  /** The words at the two ends. */
  labels: endLabels,
  /** The word for the middle point (odd scales only). */
  middle: z.string().min(1).optional(),
});

const slider = z.strictObject({
  ...common,
  type: z.literal('slider'),
  min: z.number().default(0),
  max: z.number().default(100),
  step: z.number().positive().default(1),
  /** The words at the two ends. */
  labels: endLabels.optional(),
  /** Shown after the value, e.g. "%". */
  unit: z.string().min(1).optional(),
  // There is no starting value on purpose: the thumb appears only when the participant chooses,
  // so nobody is anchored by where it starts.
});

const number = z.strictObject({
  ...common,
  type: z.literal('number'),
  min: z.number().optional(),
  max: z.number().optional(),
  integer: z.boolean().default(true),
  /** Shown after the field, e.g. "years". */
  unit: z.string().min(1).optional(),
});

const text = z.strictObject({
  ...common,
  type: z.literal('text'),
  /** A large box for a few sentences instead of one line. */
  long: z.boolean().default(false),
  /** Default 200 for short answers and 2000 for long ones. */
  maxLength: z.number().int().min(1).max(10_000).optional(),
});

export const QuestionSchema = z
  .discriminatedUnion('type', [single, multi, likert, slider, number, text])
  .superRefine((q, ctx) => {
    const problem = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    switch (q.type) {
      case 'single':
        if (q.expected !== undefined && !q.choices.some((c) => c.value === q.expected)) {
          problem('expected', `must be the value of one of the choices (${q.choices.map((c) => c.value).join(', ')})`);
        }
        break;
      case 'multi':
        if (q.minPicks !== undefined && q.maxPicks !== undefined && q.minPicks > q.maxPicks) problem('minPicks', `cannot be more than maxPicks (${q.maxPicks})`);
        if (q.maxPicks !== undefined && q.maxPicks > q.choices.length) problem('maxPicks', `cannot be more than the number of choices (${q.choices.length})`);
        if (q.minPicks !== undefined && q.minPicks > q.choices.length) problem('minPicks', `cannot be more than the number of choices (${q.choices.length})`);
        break;
      case 'likert':
        if (q.middle !== undefined && q.scale % 2 === 0) problem('middle', `needs an odd scale, so that there is a middle point (scale is ${q.scale})`);
        break;
      case 'slider':
        if (q.min >= q.max) problem('min', `must be less than max (${q.max})`);
        else if (q.step > q.max - q.min) problem('step', `cannot be more than max - min (${q.max - q.min})`);
        break;
      case 'number':
        if (q.min !== undefined && q.max !== undefined && q.min > q.max) problem('min', `cannot be more than max (${q.max})`);
        break;
      case 'text':
        break;
    }
  });

export type QuestionInput = z.input<typeof QuestionSchema>;
export type Question = DeepReadonly<z.output<typeof QuestionSchema>>;
export type SingleQuestion = Extract<Question, { type: 'single' }>;

/** A question as the browser gets it: an attention check's expected answer is left out. */
export type PublicQuestion = Question extends infer Q ? (Q extends { type: 'single' } ? Omit<Q, 'expected'> : Q) : never;

export function publicQuestion(question: Question): PublicQuestion {
  if (question.type !== 'single') return question;
  const { expected: _expected, ...rest } = question;
  return rest;
}

/** The longest answer a text question accepts. */
export function maxLength(question: Extract<Question, { type: 'text' }>): number {
  return question.maxLength ?? (question.long ? 2000 : 200);
}
