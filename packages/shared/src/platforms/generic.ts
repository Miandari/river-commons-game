// Any other recruitment site: the participant id arrives in a configured link parameter, and the
// end redirect is a template with {id} and {outcome}.
import { z } from 'zod';
import { fillTemplate, templateProblems } from '../templates.js';
import { defineAdapter, idPattern, paramName, readIdSet } from './types.js';

const schema = z.strictObject({
  kind: z.literal('generic'),
  idParam: paramName(),
  /** Where everyone goes at the end, e.g. https://example.org/done?pid={id}&outcome={outcome}. */
  redirect: z.string().superRefine((url, ctx) => {
    for (const message of templateProblems(url, ['id', 'outcome'])) ctx.addIssue({ code: 'custom', message });
  }),
  idPattern: idPattern('[A-Za-z0-9_.-]{1,64}'),
  /** What participants call the site, for the button ("Back to ..."). Without it the button says "Continue". */
  name: z.string().min(1).nullable().default(null),
});

export const generic = defineAdapter({
  kind: 'generic',
  schema,
  idSource: 'link',
  displayName: (config) => config.name,
  idParams: (config) => [config.idParam],

  readIds(config, params) {
    const where = config.name ? `from ${config.name}` : 'from the page that sent you here';
    return readIdSet(params, [
      { param: config.idParam, pattern: config.idPattern, label: 'participant ID', remedy: `Please open the study again ${where}.` },
    ]);
  },

  destination(config, outcome, ids) {
    return { code: null, redirect: fillTemplate(config.redirect, { id: ids.participantId, outcome }) };
  },

  words(config) {
    return { lines: ['Use the button to continue.'], button: config.name ? `Back to ${config.name}` : 'Continue' };
  },
});
