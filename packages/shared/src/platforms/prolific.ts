// Prolific: ids in the link (PROLIFIC_PID, STUDY_ID, SESSION_ID), one completion code per outcome,
// and the completion redirect that records the code.
import { z } from 'zod';
import { CODE_OUTCOMES, type CodeOutcome } from '../steps.js';
import { defineAdapter, idPattern, readIdSet, type IdRule } from './types.js';

const code = z.strictObject({
  code: z.string().regex(/^[A-Za-z0-9]{2,40}$/, 'must be a completion code: letters and digits only'),
});

const completion = z.strictObject(
  Object.fromEntries(CODE_OUTCOMES.map((outcome) => [outcome, code])) as Record<CodeOutcome, typeof code>,
);

export const PROLIFIC_PARAMS = ['PROLIFIC_PID', 'STUDY_ID', 'SESSION_ID'] as const;
export const PROLIFIC_COMPLETE_URL = 'https://app.prolific.com/submissions/complete';

const schema = z.strictObject({
  kind: z.literal('prolific'),
  /** One code per outcome; Prolific lets a study have several. */
  completion,
  /** Prolific ids are 24 letters and digits. */
  idPattern: idPattern('[A-Za-z0-9]{24}'),
});

const LABELS: Record<(typeof PROLIFIC_PARAMS)[number], string> = {
  PROLIFIC_PID: 'Prolific ID',
  STUDY_ID: 'Prolific study ID',
  SESSION_ID: 'Prolific session ID',
};

export const prolific = defineAdapter({
  kind: 'prolific',
  schema,
  idSource: 'link',
  displayName: () => 'Prolific',
  idParams: () => [...PROLIFIC_PARAMS],

  readIds(config, params) {
    const rules: IdRule[] = PROLIFIC_PARAMS.map((param) => ({
      param,
      pattern: config.idPattern,
      label: LABELS[param],
      remedy: 'Please open the study again from Prolific.',
    }));
    return readIdSet(params, rules);
  },

  destination(config, outcome) {
    const cc = config.completion[outcome].code;
    return { code: cc, redirect: `${PROLIFIC_COMPLETE_URL}?cc=${encodeURIComponent(cc)}` };
  },

  words(config, outcome) {
    return {
      lines: [`Your completion code is ${config.completion[outcome].code}.`, 'The button takes you back to Prolific and sends the code for you.'],
      button: 'Back to Prolific',
    };
  },
});
