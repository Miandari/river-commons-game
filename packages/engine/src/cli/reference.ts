// The 2023 reference: reference/river_sim.c, compiled and called the way reference/run_mixes.py
// calls it, and its published results in reference/mixes.csv.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultConfigDir } from '../node.js';
import { mean, populationSd } from './simulate.js';

// The command line runs from the source, so the repository is found from this file.
export const REFERENCE_DIR = fileURLToPath(new URL('../../../../reference', import.meta.url));
export const HUMAN_RATES_FILE = join(defaultConfigDir(), 'bots', 'human_rates.csv');

/** Per-second chances by [oranges stopped 0 | 1][others in the river 0, 1, 2+]. */
export interface HumanRatesTable {
  enter: number[][];
  leave: number[][];
}

/** Reads human_rates.csv (columns oranges_stopped, others_in_river, enter, leave). */
export function readHumanRates(file = HUMAN_RATES_FILE): HumanRatesTable {
  const [header, ...lines] = readFileSync(file, 'utf8').trim().split(/\r?\n/);
  const columns = header!.split(',');
  const at = (name: string) => columns.indexOf(name);
  const table: HumanRatesTable = { enter: [[], []], leave: [[], []] };
  for (const line of lines) {
    const cells = line.split(',').map(Number);
    const stopped = cells[at('oranges_stopped')]!;
    const others = cells[at('others_in_river')]!;
    table.enter[stopped]![others] = cells[at('enter')]!;
    table.leave[stopped]![others] = cells[at('leave')]!;
  }
  return table;
}

/** One row of reference/mixes.csv. */
export interface ReferenceRow {
  mix: string;
  types: string;
  trash_interval: number;
  oranges: number;
  sd: number;
  people_in_river: number;
}

export function readReferenceMixes(file = join(REFERENCE_DIR, 'mixes.csv')): ReferenceRow[] {
  const [, ...lines] = readFileSync(file, 'utf8').trim().split(/\r?\n/);
  return lines.map((line) => {
    const [mix, types, interval, oranges, sd, river] = line.split(',');
    return { mix: mix!, types: types!, trash_interval: Number(interval), oranges: Number(oranges), sd: Number(sd), people_in_river: Number(river) };
  });
}

/** Compiles reference/river_sim.c unless the program is already there and newer. Returns its path. */
export function compileReference(exe = join(REFERENCE_DIR, 'river_sim')): string {
  const source = join(REFERENCE_DIR, 'river_sim.c');
  if (!existsSync(exe) || statSync(exe).mtimeMs < statSync(source).mtimeMs) {
    execFileSync('cc', ['-O2', '-o', exe, source, '-lm'], { stdio: 'inherit' });
  }
  return exe;
}

export interface ReferenceRun {
  types: string;
  trashInterval: number;
  games?: number;
  seed?: number;
  limit?: number;
  speed?: number;
}

/** Runs the C simulation for one mix with run_mixes.py's defaults (300 games, seed 1, limit 5, speed 8). */
export function runReference(exe: string, run: ReferenceRun, rates = readHumanRates()): Omit<ReferenceRow, 'mix'> {
  const { types, trashInterval, games = 300, seed = 1, limit = 5, speed = 8 } = run;
  const chances = [...rates.enter.flat(), ...rates.leave.flat()].map((p) => p.toFixed(5));
  const args = [types, trashInterval, games, seed, limit, speed].map(String);
  const out = execFileSync(exe, [...args, ...chances], { encoding: 'utf8' });
  // Each line: eaten, cleaned and river share for every player, then the mean trash level.
  const lines = out.trim().split('\n').map((line) => line.trim().split(/\s+/).map(Number));
  const sumOf = (cells: number[], offset: number) => types.split('').reduce((sum, _, i) => sum + cells[3 * i + offset]!, 0);
  const oranges = lines.map((cells) => sumOf(cells, 0));
  return {
    types,
    trash_interval: trashInterval,
    oranges: mean(oranges),
    sd: populationSd(oranges),
    people_in_river: mean(lines.map((cells) => sumOf(cells, 2))),
  };
}
