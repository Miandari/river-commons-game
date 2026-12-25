// SONA: the survey code arrives in a configured link parameter, and the credit link (with {id})
// grants the credit. Outcomes not in `creditFor` end on our done screen without a redirect.
import { z } from 'zod';
import { CODE_OUTCOMES } from '../steps.js';
import { fillTemplate, templateProblems } from '../templates.js';
import { defineAdapter, idPattern, paramName, readIdSet } from './types.js';

const schema = z.strictObject({
  kind: z.literal('sona'),
  /** The link parameter that carries SONA's survey code (?id=%SURVEY_CODE%). */
  idParam: paramName().default('id'),
  /** SONA's credit-granting link, with {id} where the survey code goes. */
  creditUrl: z.string().superRefine((url, ctx) => {
    for (const message of templateProblems(url, ['id'], ['id'])) ctx.addIssue({ code: 'custom', message });
  }),
  /** The outcomes that are granted the credit. Default: all of them. */
  creditFor: z.array(z.enum(CODE_OUTCOMES)).min(1).default([...CODE_OUTCOMES]),
  idPattern: idPattern('[A-Za-z0-9_-]{1,64}'),
  /** What participants call the system. */
  name: z.string().min(1).default('SONA'),
});

export const sona = defineAdapter({
  kind: 'sona',
  schema,
  idSource: 'link',
  displayName: (config) => config.name,
  idParams: (config) => [config.idParam],

  readIds(config, params) {
    return readIdSet(params, [
      { param: config.idParam, pattern: config.idPattern, label: `${config.name} ID`, remedy: `Please open the study again from ${config.name}.` },
    ]);
  },

  destination(config, outcome, ids) {
    if (!config.creditFor.includes(outcome)) return { code: null, redirect: null };
    return { code: null, redirect: fillTemplate(config.creditUrl, { id: ids.participantId }) };
  },

  words(config, _outcome, destination) {
    if (!destination.redirect) {
      return { lines: ['No credit is recorded for this. If you have a question, please contact the researcher.'], button: null };
    }
    return { lines: [`The button takes you back to ${config.name}, where your credit is recorded.`], button: `Back to ${config.name}` };
  },
});
