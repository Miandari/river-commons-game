import { chase, countItems, growthLimit, playersInRiver } from './helpers.js';
import type { BotPolicy } from './types.js';

/** river_sim.c 'a' stops cleaning once the trash is down to this. */
const DONE_AT = 1;

/** river_sim.c 'a': steps in just before the oranges would stop, when nobody else is cleaning. */
export const stepInEarly: BotPolicy<{ cleaning: boolean }> = {
  name: 'step_in_early',
  letter: 'a',
  description: `Cleans when the trash is one short of stopping the oranges and nobody is in the river, until ${DONE_AT} piece is left.`,
  init: () => ({ cleaning: false }),
  decide({ obs, memory }) {
    const trash = countItems(obs, 'trash');
    memory.cleaning = memory.cleaning
      ? trash > DONE_AT
      : trash >= growthLimit(obs.settings) - 1 && playersInRiver(obs) === 0;
    return chase(obs, memory.cleaning);
  },
};
