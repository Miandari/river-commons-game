import { DIRECTIONS } from '../types.js';
import type { BotPolicy } from './types.js';

const PRESS_CHANCE = 0.25;

/** Presses a random direction now and then (about once a second). */
export const random: BotPolicy<null> = {
  name: 'random',
  letter: 'x',
  description: 'Presses a random direction about once a second.',
  init: () => null,
  decide: ({ rng }) => (rng.random() < PRESS_CHANCE ? { kind: 'press', dir: rng.pick(DIRECTIONS)! } : { kind: 'none' }),
};
