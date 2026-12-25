// The bot policy registry. Each policy lives in its own file; list it in BUILT_IN to make it
// available by name in condition files. registerBotPolicy() adds one from outside the engine.
import { cleaner } from './cleaner.js';
import { greedy } from './greedy.js';
import { humanLike } from './human-like.js';
import { idle } from './idle.js';
import { random } from './random.js';
import { stepInEarly } from './step-in-early.js';
import { waitForFailure } from './wait-for-failure.js';
import type { BotPolicy } from './types.js';

export type { BotDecision, BotMove, BotPolicy, BotSetup, BotTurn } from './types.js';

// The river_sim.c policies in the order of its header, then idle and random.
const BUILT_IN: readonly BotPolicy[] = [greedy, cleaner, waitForFailure, stepInEarly, humanLike, idle, random];

const registry = new Map<string, BotPolicy>();

export function registerBotPolicy<M>(policy: BotPolicy<M>): void {
  const taken = registry.get(policy.name);
  if (taken && taken !== policy) throw new Error(`A bot policy named "${policy.name}" is already registered.`);
  const letter = policy.letter && [...registry.values()].find((p) => p.letter === policy.letter && p.name !== policy.name);
  if (letter) throw new Error(`Bot policies "${letter.name}" and "${policy.name}" both use the letter "${policy.letter}".`);
  registry.set(policy.name, policy);
}

export function getBotPolicy(name: string): BotPolicy | undefined {
  return registry.get(name);
}

export function botPolicyByLetter(letter: string): BotPolicy | undefined {
  return [...registry.values()].find((p) => p.letter === letter);
}

export function listBotPolicies(): string[] {
  return [...registry.keys()];
}

for (const policy of BUILT_IN) registerBotPolicy(policy);
