// Headless games with computer players, and the numbers river_sim.c reports for them.
// Plain engine code: the CLI runs it in worker threads, the tests call it directly.
import { inRiver } from '../bots/helpers.js';
import { createGame } from '../game.js';
import type { MapDef } from '../map/index.js';
import { playToEnd } from '../run.js';
import type { Settings } from '../settings/index.js';
import type { BotConfig } from '../types.js';

/** Game g (from 0) of a run with this seed. Readable, so one game can be replayed alone. */
export function gameSeeds(seed: number, games: number): number[] {
  return Array.from({ length: games }, (_, g) => seed * 1_000_000 + g);
}

export interface GameResult {
  seed: number;
  /** Oranges eaten by everyone, in all rounds. */
  oranges: number;
  /** The sum over players of the share of play time each spent in a river. */
  peopleInRiver: number;
  /** Round time (seconds) of each death. */
  deaths: number[];
  /** Players times rounds played: how many times someone could have died. */
  lives: number;
  /** Some round ended with everyone out. */
  allDied: boolean;
}

/** Plays one game to the end with a bot on every seat, measuring it from its events and positions. */
export function playGame(settings: Settings, map: MapDef, bots: readonly BotConfig[], seed: number): GameResult {
  const seats = bots.map((bot, i) => ({ seat: i + 1, bot: structuredClone(bot) }));
  const state = createGame(settings, map, seats, seed, { gameId: `sim-${seed}` });
  const samples = new Array<number>(bots.length).fill(0);
  const inWater = new Array<number>(bots.length).fill(0);
  const result: GameResult = { seed, oranges: 0, peopleInRiver: 0, deaths: [], lives: 0, allDied: false };

  const summary = playToEnd(state, {
    onStep({ events, positions }) {
      for (const e of events) {
        if (e.event === 'eat') result.oranges += 1;
        else if (e.event === 'death') result.deaths.push(e.t);
        else if (e.event === 'round_end' && e.value === 'all_out') result.allDied = true;
      }
      for (const row of positions) {
        if (row.t <= 0) continue; // the countdown
        samples[row.seat - 1]! += 1;
        if (row.alive && inRiver(state.layout, row)) inWater[row.seat - 1]! += 1;
      }
    },
  });
  result.peopleInRiver = samples.reduce((sum, n, i) => sum + (n ? inWater[i]! / n : 0), 0);
  result.lives = bots.length * summary.roundsPlayed;
  return result;
}

/** One row of the simulation table: the columns of reference/mixes.csv, plus deaths with starvation. */
export interface MixRow {
  mix: string;
  types: string;
  /** Mean seconds between trash spawns. */
  trash_interval: number;
  /** Mean oranges eaten per game, by the whole group. */
  oranges: number;
  /** Their standard deviation over games (population, as numpy's std in run_mixes.py). */
  sd: number;
  /** Mean number of players in a river at any moment. */
  people_in_river: number;
  games: number;
  /** With starvation on: mean deaths per game. */
  deaths?: number;
  /** With starvation on: the share of players (per round) who died. */
  died_share?: number;
  /** With starvation on: the median round time of death in seconds, null without deaths. */
  median_death_t?: number | null;
  /** With starvation on: how many games had a round in which everyone died. */
  all_died?: number;
}

export function summarizeMix(mix: string, types: string, settings: Settings, results: readonly GameResult[]): MixRow {
  const oranges = results.map((r) => r.oranges);
  const row: MixRow = {
    mix,
    types,
    trash_interval: (settings.trash.interval.min + settings.trash.interval.max) / 2,
    oranges: mean(oranges),
    sd: populationSd(oranges),
    people_in_river: mean(results.map((r) => r.peopleInRiver)),
    games: results.length,
  };
  if (settings.starvation.enabled) {
    const deaths = results.flatMap((r) => r.deaths);
    const lives = results.reduce((sum, r) => sum + r.lives, 0);
    row.deaths = deaths.length / results.length;
    row.died_share = lives ? deaths.length / lives : 0;
    row.median_death_t = median(deaths);
    row.all_died = results.filter((r) => r.allDied).length;
  }
  return row;
}

export function mean(values: readonly number[]): number {
  return values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : 0;
}

export function populationSd(values: readonly number[]): number {
  const m = mean(values);
  return Math.sqrt(mean(values.map((v) => (v - m) ** 2)));
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}
