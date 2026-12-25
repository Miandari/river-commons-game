// The bot policy interface (SPEC 6). A policy sees only its seat's observation and acts only
// through the same inputs a person sends; the runner turns its decision into those inputs.
import type { ItemKind } from '../map/index.js';
import type { Rng } from '../rng.js';
import type { Settings } from '../settings/index.js';
import type { BotConfig, Direction } from '../types.js';
import type { Observation } from '../views.js';

export type BotMove =
  /** Keep doing what it does now. */
  | { kind: 'none' }
  /** Press a direction key. */
  | { kind: 'press'; dir: Direction }
  /** Head for a point (the runner steers, one axis at a time). */
  | { kind: 'goto'; x: number; y: number }
  /**
   * Head for the nearest item of this kind (Manhattan distance, as in river_sim.c). With
   * bots.coordinate, no two bots chase the same item. With no item left, go to `otherwise`
   * (a missing coordinate means stay on the current one), or keep going if there is none.
   */
  | { kind: 'seek'; item: ItemKind; otherwise?: { x?: number; y?: number } };

export type BotDecision = BotMove & { punish?: boolean };

export interface BotSetup {
  seat: number;
  config: BotConfig;
  settings: Settings;
}

export interface BotTurn<M> {
  obs: Observation;
  /** The policy's own memory: mutate it in place, and keep it plain data (it lives in the game state). */
  memory: M;
  /** This bot's own random stream. */
  rng: Rng;
  config: BotConfig;
}

export interface BotPolicy<M = unknown> {
  /** The name used in condition files: bots.seats[].policy. */
  readonly name: string;
  /** One letter for the headless simulation's --bots string (g, c, r, a, h as in river_sim.c). */
  readonly letter?: string;
  readonly description?: string;
  init(setup: BotSetup): M;
  /** Called 5 times a second while the bot is on the field. */
  decide(turn: BotTurn<M>): BotDecision;
}
