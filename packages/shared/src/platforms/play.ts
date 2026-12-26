// The play site's own platform: people come with no link ids, get no code and go nowhere at the
// end. Only the built-in study `play` (playStudy) uses it; a study file that names it is refused.
import { z } from 'zod';
import { defineAdapter } from './types.js';

const schema = z.strictObject({ kind: z.literal('play') });

export const play = defineAdapter({
  kind: 'play',
  schema,
  idSource: 'none',
  displayName: () => null,
  idParams: () => [],
  // Play sessions are made by the play site (SessionService.startUnlinked), never from a link.
  readIds: () => ({
    ok: false,
    errors: [{ problem: 'missing', param: '', message: 'This game is not reached through a study link.', detail: 'the play platform takes no link ids' }],
  }),
  destination: () => ({ code: null, redirect: null }),
  words: () => ({ lines: [], button: null }),
});
