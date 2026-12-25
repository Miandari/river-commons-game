// The --bots argument: a mix of computer players, one per seat.
import { botPolicyByLetter, getBotPolicy, listBotPolicies } from '../bots/index.js';
import type { BotConfig } from '../types.js';
import { listOr } from '../util/words.js';
import { UsageError } from './args.js';

export interface Mix {
  /** For people: "3 greedy + 1 cleaner". */
  name: string;
  /** For the CSV: one letter per seat when every policy has one ("gggc"), else names joined by "+". */
  types: string;
  bots: BotConfig[];
}

/**
 * Reads one --bots value: letters, one per seat ("gggc"), or policy names separated by commas
 * ("greedy,greedy,cleaner"). A single policy name ("human_like") is one seat.
 */
export function parseMix(spec: string, hungerBelow?: number): Mix {
  const text = spec.trim();
  if (!text) throw new UsageError('--bots needs at least one computer player, for example --bots gggc.');
  const byName = text.includes(',') || getBotPolicy(text) !== undefined;
  const names = byName ? text.split(',').map((n) => n.trim()) : [...text].map(policyForLetter);
  for (const name of names) {
    if (!getBotPolicy(name)) {
      throw new UsageError(`--bots: there is no bot policy "${name}". Known policies are ${listOr(listBotPolicies())}.`);
    }
  }
  const bots = names.map((policy) => (hungerBelow === undefined ? { policy } : { policy, hungerBelow }));
  return { name: describeMix(names), types: typesOf(names), bots };
}

function policyForLetter(letter: string): string {
  const policy = botPolicyByLetter(letter);
  if (policy) return policy.name;
  throw new UsageError(`--bots: no bot policy uses the letter "${letter}". ${lettersHelp()}`);
}

/** "g greedy, c cleaner, ..." for messages and the usage text. */
export function lettersHelp(): string {
  const lettered = listBotPolicies()
    .map((name) => getBotPolicy(name)!)
    .filter((p) => p.letter)
    .map((p) => `${p.letter} ${p.name}`);
  return `The letters are ${listOr(lettered)}.`;
}

function describeMix(names: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].map(([name, n]) => `${n} ${name}`).join(' + ');
}

function typesOf(names: readonly string[]): string {
  const letters = names.map((name) => getBotPolicy(name)!.letter);
  return letters.every(Boolean) ? letters.join('') : names.join('+');
}
