import { chase, countItems, growthLimit } from './helpers.js';
import type { BotPolicy } from './types.js';

/** river_sim.c 'r' stops cleaning once the trash is down to this. */
const DONE_AT = 2;

/** river_sim.c 'r': eats until the oranges have stopped and are all gone, then cleans. */
export const waitForFailure: BotPolicy<{ cleaning: boolean }> = {
  name: 'wait_for_failure',
  letter: 'r',
  description: `Eats until the oranges have stopped growing and none are left, then cleans until ${DONE_AT} pieces of trash are left.`,
  init: () => ({ cleaning: false }),
  decide({ obs, memory }) {
    const trash = countItems(obs, 'trash');
    memory.cleaning = memory.cleaning
      ? trash > DONE_AT
      : trash > growthLimit(obs.settings) && countItems(obs, 'orange') === 0;
    return chase(obs, memory.cleaning);
  },
};
