import type { BotPolicy } from './types.js';

/** Never presses a key. */
export const idle: BotPolicy<null> = {
  name: 'idle',
  letter: 'i',
  description: 'Never presses a key.',
  init: () => null,
  decide: () => ({ kind: 'none' }),
};
