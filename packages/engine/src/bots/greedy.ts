import { chase } from './helpers.js';
import type { BotPolicy } from './types.js';

/** river_sim.c 'g': only ever eats. */
export const greedy: BotPolicy<null> = {
  name: 'greedy',
  letter: 'g',
  description: 'Only eats: chases the nearest orange and never cleans.',
  init: () => null,
  decide: ({ obs }) => chase(obs, false),
};
