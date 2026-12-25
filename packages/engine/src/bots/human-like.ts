import { chase, playersInRiver } from './helpers.js';
import { HUMAN_RATES } from './human-rates.js';
import type { BotPolicy } from './types.js';

/** Oranges count as stopped after this long without a new one. */
const STOPPED_AFTER_SECONDS = 5;
/** Policies decide 5 times a second. */
const DECISION_SECONDS = 0.2;

interface HumanMemory {
  cleaning: boolean;
  round: number;
  /** The highest item id seen on an orange, to notice new ones. */
  newestOrange: number;
  /** Round time (seconds) at which a new orange was last seen. */
  lastOrangeAt: number;
}

/**
 * river_sim.c 'h': goes to the river and leaves it at random, at the per-second rates people
 * showed in 2023 (config/bots/human_rates.csv), which depend on whether the oranges have stopped
 * and how many others are in the river. Applied as 1 - (1 - p)^0.2 every 0.2 seconds of play.
 */
export const humanLike: BotPolicy<HumanMemory> = {
  name: 'human_like',
  letter: 'h',
  description: 'Goes to the river and leaves it at random, at the rates people showed in 2023.',
  init: () => ({ cleaning: false, round: 1, newestOrange: 0, lastOrangeAt: 0 }),
  decide({ obs, memory, rng }) {
    const { view } = obs;
    if (view.round !== memory.round) Object.assign(memory, { cleaning: false, round: view.round, lastOrangeAt: 0 });
    for (const item of view.items) {
      if (item.kind !== 'orange' || item.id <= memory.newestOrange) continue;
      memory.newestOrange = item.id;
      memory.lastOrangeAt = Math.max(0, view.t);
    }
    if (view.phase === 'playing') {
      const stopped = view.t - memory.lastOrangeAt > STOPPED_AFTER_SECONDS ? 1 : 0;
      const others = Math.min(2, playersInRiver(obs, obs.seat));
      const perSecond = (memory.cleaning ? HUMAN_RATES.leave : HUMAN_RATES.enter)[stopped][others]!;
      if (rng.random() < 1 - (1 - perSecond) ** DECISION_SECONDS) memory.cleaning = !memory.cleaning;
    }
    return chase(obs, memory.cleaning);
  },
};
