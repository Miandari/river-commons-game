// Study files (SPEC 8): the platform, the flow, the questions and the conditions of one study.
// Every field but id, title, platform and conditions has a default.
import { BotSeatSchema, ValidationError, type DeepReadonly } from '@river/engine';
import { z } from 'zod';
import { AUTO_QUIZ_IDS } from '../instructions/quiz.js';
import { PAGE_IDS } from '../instructions/types.js';
import { deepFreeze } from '../merge.js';
import { PlatformSchema, type PlatformConfig } from '../platforms/index.js';
import { describeIssues } from '../problems.js';
import { QuestionSchema } from '../questions/schema.js';
import { QuizQuestionSchema } from '../quiz.js';
import { CODE_OUTCOMES } from '../steps.js';
import { templateProblems } from '../templates.js';

const fileId = (what: string) =>
  z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, `must be letters, digits, - or _ (it names ${what})`);
const on = () => z.boolean().default(true);

/** Values the `after.redirect` link may use. */
export const AFTER_PLACEHOLDERS = ['participant_id', 'player_id', 'game_id', 'condition', 'session_id', 'code'] as const;

const pageOverride = z.strictObject({
  title: z.string().min(1).optional(),
  body: z.array(z.string().min(1)).min(1).optional(),
});

const bot = BotSeatSchema.omit({ seat: true });

export const StudySchema = z
  .strictObject({
    id: fileId('the study file'),
    /** For researchers only: the admin pages and the export. Participants never see it. */
    title: z.string().min(1),
    platform: PlatformSchema,
    conditions: z.strictObject({
      /** balanced: the condition with the fewest sessions so far; random; fixed: the first in the list. */
      assign: z.enum(['balanced', 'random', 'fixed']).default('balanced'),
      list: z.array(fileId('a condition file')).min(1),
    }),
    device: z
      .strictObject({ desktopOnly: z.boolean().default(true), minWidth: z.number().int().min(0).default(900) })
      .prefault({}),
    /** The consent text, a Markdown file in config/content/. */
    consent: z
      .string()
      .regex(/^content\/(?!.*\.\.)[A-Za-z0-9_-][A-Za-z0-9_./-]*\.md$/, 'must be a Markdown file in content/, such as content/consent.md')
      .nullable()
      .default(null),
    pay: z
      .strictObject({
        /** Shown as written, e.g. "£3.00". */
        base: z.string().default(''),
        bonusPerPoint: z.number().min(0).default(0),
        currency: z
          .string()
          .regex(/^[A-Z]{3}$/, 'must be a three-letter currency code such as GBP, CAD or USD')
          .nullable()
          .default(null),
        /** Shown on the waiting screen, e.g. "You are paid for the time you wait." */
        waitingNote: z.string().default(''),
      })
      .prefault({}),
    steps: z
      .strictObject({ consent: on(), pre: on(), instructions: on(), quiz: on(), practice: on(), post: on() })
      .prefault({}),
    questions: z
      .strictObject({ pre: z.array(QuestionSchema).default([]), post: z.array(QuestionSchema).default([]) })
      .prefault({}),
    instructions: z
      .strictObject({
        /** Replaces the generated title or body of a page, by page id. */
        overrides: z.partialRecord(z.enum(PAGE_IDS), pageOverride).default({}),
      })
      .prefault({}),
    quiz: z
      .strictObject({
        /** Questions made from the condition's rules. */
        auto: z.boolean().default(true),
        /** Tries before the session ends with failed_quiz. */
        attempts: z.number().int().min(1).max(10).default(2),
        extra: z.array(QuizQuestionSchema).default([]),
      })
      .prefault({}),
    practice: z
      .strictObject({
        durationSeconds: z.number().positive().default(60),
        /** Computer players in the practice round, on seats 2, 3 and so on. */
        bots: z.array(bot).default([]),
      })
      .prefault({}),
    waiting: z
      .strictObject({
        maxWaitSeconds: z.number().positive().default(480),
        readySeconds: z.number().positive().default(15),
        onShortfall: z.enum(['start_smaller', 'fill_bots', 'release']).default('start_smaller'),
        /** The computer player that takes empty seats with fill_bots. */
        fillBot: bot.prefault({ policy: 'human_like' }),
      })
      .prefault({}),
    after: z
      .strictObject({
        /** A link to go on to after the game (another survey), used instead of the platform's for completed sessions. */
        redirect: z.string().nullable().default(null),
      })
      .prefault({}),
    audio: z.strictObject({ enabled: z.boolean().default(true) }).prefault({}),
    /** What a session the server had to stop is shown as. */
    onInterrupted: z.enum(CODE_OUTCOMES).default('completed'),
    /** What a session on an unsuitable device is shown as, if the participant cannot switch. */
    onDevice: z.enum(CODE_OUTCOMES).default('declined'),
  })
  .superRefine((study, ctx) => {
    const problem = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });

    const seen = new Map<string, string>();
    for (const part of ['pre', 'post'] as const) {
      study.questions[part].forEach((q, i) => {
        const where = `questions.${part}[${i + 1}]`;
        const earlier = seen.get(q.id);
        if (earlier) problem(['questions', part, i, 'id'], `"${q.id}" is already the id of ${earlier}; every question needs its own id`);
        seen.set(q.id, where);
      });
      if (study.steps[part] && study.questions[part].length === 0) {
        problem(['steps', part], `is on, but questions.${part} lists no questions; add some or set steps.${part} to false`);
      }
    }

    if (study.steps.consent && study.consent === null) {
      problem(['consent'], 'is missing; steps.consent is on, so name the consent text, for example content/consent.md');
    }

    const quiz = study.quiz;
    if (study.steps.quiz && !quiz.auto && quiz.extra.length === 0) {
      problem(['quiz'], 'has no questions: quiz.auto is false and quiz.extra is empty; add questions or set steps.quiz to false');
    }
    const quizIds = new Set<string>(quiz.auto ? AUTO_QUIZ_IDS : []);
    quiz.extra.forEach((q, i) => {
      if (quizIds.has(q.id)) problem(['quiz', 'extra', i, 'id'], `"${q.id}" is already used by another quiz question`);
      quizIds.add(q.id);
    });

    if (study.pay.bonusPerPoint > 0 && study.pay.currency === null) {
      problem(['pay', 'currency'], 'is missing; it is needed because pay.bonusPerPoint is more than 0');
    }

    if (study.after.redirect !== null) {
      for (const message of templateProblems(study.after.redirect, AFTER_PLACEHOLDERS)) problem(['after', 'redirect'], message);
    }

    const conditions = study.conditions.list;
    conditions.forEach((id, i) => {
      if (conditions.indexOf(id) !== i) problem(['conditions', 'list', i], `"${id}" is listed twice`);
    });
  });

export type StudyInput = z.input<typeof StudySchema>;
/** A study: a file's, or the play site's built-in one, whose platform is `play` (playStudy). */
export type Study = DeepReadonly<Omit<z.output<typeof StudySchema>, 'platform'>> & { readonly platform: PlatformConfig };

export type Checked<T> = { ok: true; value: T } | { ok: false; problems: string[] };

/** Validates a study file's contents and fills in every default. Never throws. */
export function checkStudy(input: unknown): Checked<Study> {
  const result = StudySchema.safeParse(input, { reportInput: true });
  if (!result.success) return { ok: false, problems: describeIssues(result.error.issues, StudySchema) };
  return { ok: true, value: deepFreeze(result.data) as Study };
}

/** Like checkStudy, but throws a ValidationError in plain words. */
export function parseStudy(input: unknown): Study {
  const checked = checkStudy(input);
  if (!checked.ok) {
    const id = (input as { id?: unknown } | null)?.id;
    throw new ValidationError(typeof id === 'string' ? `Study "${id}"` : 'The study', checked.problems);
  }
  return checked.value;
}
