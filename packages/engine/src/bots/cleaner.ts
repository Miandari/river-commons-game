import { chase, countItems } from './helpers.js';
import type { BotPolicy } from './types.js';

/** river_sim.c 'c': a full-time cleaner. */
export const cleaner: BotPolicy<null> = {
  name: 'cleaner',
  letter: 'c',
  description: 'Cleans whenever there is trash and eats when the river is clean.',
  init: () => null,
  decide: ({ obs }) => chase(obs, countItems(obs, 'trash') > 0),
};
