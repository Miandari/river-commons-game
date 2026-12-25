// A lab session: a researcher types the participant id on the start screen (the browser sends it
// as the `idParam` link parameter), and nobody is redirected at the end.
import { z } from 'zod';
import { defineAdapter, idPattern, paramName, readIdSet } from './types.js';

const schema = z.strictObject({
  kind: z.literal('lab'),
  idParam: paramName().default('participant'),
  idPattern: idPattern('[A-Za-z0-9_-]{1,40}'),
  /** The label of the field the researcher types into. */
  idLabel: z.string().min(1).default('Participant ID'),
});

export const lab = defineAdapter({
  kind: 'lab',
  schema,
  idSource: 'typed',
  displayName: () => null,
  idParams: (config) => [config.idParam],

  readIds(config, params) {
    return readIdSet(params, [
      {
        param: config.idParam,
        pattern: config.idPattern,
        label: config.idLabel.toLowerCase(),
        remedy: 'Please ask the researcher to type it again. It may use letters, digits, - and _.',
      },
    ]);
  },

  destination: () => ({ code: null, redirect: null }),

  words: () => ({ lines: ['Please let the researcher know that you have finished.'], button: null }),
});
