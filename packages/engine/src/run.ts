// Playing a whole game headlessly (simulations, tests, practice summaries).
import { botInputs } from './bots/run.js';
import { step } from './step.js';
import type { EndReason, GameState, Input, RoundStats, StepResult } from './types.js';

export interface PlayOptions {
  /** People's inputs for the coming tick (bots are added automatically). */
  inputs?: (state: GameState) => readonly Input[];
  /** Called after every tick. */
  onStep?: (result: StepResult, state: GameState) => void;
  /** Safety stop. Default: enough ticks for every round, countdown and break. */
  maxTicks?: number;
}

/** Steps the game until it ends, with bots playing their seats. */
export function playToEnd(state: GameState, options: PlayOptions = {}): GameSummary {
  const { timing } = state;
  const limit = options.maxTicks ?? (timing.countdown + timing.play + timing.break + 1) * state.settings.rounds.count + 1;
  for (let i = 0; i < limit && state.phase !== 'ended'; i++) {
    const people = options.inputs?.(state) ?? [];
    const result = step(state, [...people, ...botInputs(state)]);
    options.onStep?.(result, state);
  }
  return summarize(state);
}

export interface PlayerSummary {
  seat: number;
  id: string;
  isBot: boolean;
  policy: string | null;
  /** The score shown at the end: the last round's only, unless rounds.carryScores. */
  score: number;
  /** Points over the whole game (the sum of the round scores): the number to pay a bonus on. */
  total: number;
  eaten: number;
  cleaned: number;
  alive: boolean;
  rounds: RoundStats[];
}

export interface GameSummary {
  gameId: string;
  seed: number;
  roundsPlayed: number;
  ended: boolean;
  endReason: EndReason | null;
  players: PlayerSummary[];
}

export function summarize(state: GameState): GameSummary {
  return {
    gameId: state.gameId,
    seed: state.seed,
    roundsPlayed: state.round,
    ended: state.phase === 'ended',
    endReason: state.endReason,
    players: state.players.map((p) => ({
      seat: p.seat,
      id: p.id,
      isBot: p.isBot,
      policy: state.bots[p.seat]?.policy ?? null,
      score: p.score,
      total: p.rounds.reduce((sum, r) => sum + r.score, 0),
      eaten: p.rounds.reduce((sum, r) => sum + r.eaten, 0),
      cleaned: p.rounds.reduce((sum, r) => sum + r.cleaned, 0),
      alive: p.alive,
      rounds: structuredClone(p.rounds),
    })),
  };
}
