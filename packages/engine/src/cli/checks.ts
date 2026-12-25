// The checks in docs/CHECKS.md: our bots in our engine against river_sim.c, and the starvation
// report. Prints the tables as Markdown.
//   npx tsx packages/engine/src/cli/checks.ts [--games 200] [--seed 1] [--threads n]
import { availableParallelism } from 'node:os';
import { parseArgs } from 'node:util';
import type { MapDef } from '../map/index.js';
import type { Settings } from '../settings/index.js';
import { loadSimCondition } from './condition.js';
import { parseMix } from './mixes.js';
import { createPool, type GamePool } from './pool.js';
import { compileReference, readReferenceMixes, runReference, type ReferenceRow } from './reference.js';
import { gameSeeds, summarizeMix, type MixRow } from './simulate.js';

/** SPEC 13: the two mixes with an acceptance range, at the 2023 trash interval. */
const ACCEPT: Record<string, [number, number]> = { gggg: [2, 12], gggc: [170, 215] };

/** The starvation report's rows: human-like bots with and without a hunger rule, then the other policies. */
const STARVATION_ROWS: { bots: string; hunger?: number; coordinate?: boolean }[] = [
  { bots: 'hhhh' },
  { bots: 'hhhh', hunger: 5 },
  { bots: 'hhhh', hunger: 10 },
  { bots: 'hhhh', hunger: 15 },
  { bots: 'hhhh', hunger: 20 },
  { bots: 'hhhh', coordinate: true },
  { bots: 'hhhh', hunger: 15, coordinate: true },
  { bots: 'gggg' },
  { bots: 'gggc' },
  { bots: 'gggc', hunger: 10 },
  { bots: 'cccc' },
  { bots: 'cccc', hunger: 10 },
  { bots: 'rrrr', hunger: 10 },
  { bots: 'aaaa', hunger: 10 },
];

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { games: { type: 'string' }, seed: { type: 'string' }, threads: { type: 'string' } },
  });
  const games = whole('games', values.games, 200, 1);
  const seed = whole('seed', values.seed, 1, 0);
  const pool = createPool(whole('threads', values.threads, Math.max(1, availableParallelism() - 1), 1));
  try {
    console.log(await referenceTable(pool, games, seed));
    console.log(await starvationTable(pool, games, seed));
  } finally {
    await pool.close();
  }
}

async function play(pool: GamePool, settings: Settings, map: MapDef, spec: string, games: number, seed: number, hungerBelow?: number): Promise<MixRow> {
  const mix = parseMix(spec, hungerBelow);
  const results = await pool.play({ settings, map, bots: mix.bots, seeds: gameSeeds(seed, games) });
  return summarizeMix(mix.name, mix.types, settings, results);
}

/** Every row of reference/mixes.csv: the C simulation re-run, ours with and without coordination. */
async function referenceTable(pool: GamePool, games: number, seed: number): Promise<string> {
  const exe = compileReference();
  const published = readReferenceMixes();
  const lines = [
    `Ours: points-2023, ${games} games per row from seed ${seed}. Reference: river_sim.c re-run with run_mixes.py's arguments (300 games, seed 1).`,
    '',
    '| mix | types | trash every (s) | reference | ours | difference | verdict | ours, bots not coordinated | in river: reference / ours |',
    '|---|---|---|---|---|---|---|---|---|',
  ];
  const mismatches: string[] = [];
  for (const row of published) {
    const rerun = runReference(exe, { types: row.types, trashInterval: row.trash_interval });
    if (round(rerun.oranges) !== row.oranges || round(rerun.sd) !== row.sd) mismatches.push(`${row.types} at ${row.trash_interval} s`);
    const interval = `trash.interval={ min: ${(2 * row.trash_interval) / 3}, max: ${(4 * row.trash_interval) / 3} }`;
    const coordinated = loadSimCondition('points-2023', [interval, 'bots.coordinate=true']);
    const independent = loadSimCondition('points-2023', [interval, 'bots.coordinate=false']);
    const ours = await play(pool, coordinated.settings, coordinated.map, row.types, games, seed);
    const alone = await play(pool, independent.settings, independent.map, row.types, games, seed);
    lines.push(
      `| ${row.mix} | ${row.types} | ${row.trash_interval} | ${meanSd(rerun.oranges, rerun.sd)} | ${meanSd(ours.oranges, ours.sd)} | ` +
        `${signed(ours.oranges - rerun.oranges)} (${signed((100 * (ours.oranges - rerun.oranges)) / rerun.oranges, 0)}%) | ` +
        `${verdict(row, rerun, ours, games)} | ${meanSd(alone.oranges, alone.sd)} | ${round(rerun.people_in_river)} / ${round(ours.people_in_river)} |`,
    );
  }
  lines.push('', mismatches.length ? `The re-run differs from reference/mixes.csv for ${mismatches.join(', ')}.` : 'The re-run gives reference/mixes.csv exactly, row for row.', '');
  return lines.join('\n');
}

/**
 * The two SPEC 13 rows pass or fail on their range. The others are "same" when the difference is
 * within three standard errors, "close" within 5%, and "differs" otherwise (explained in CHECKS.md).
 */
function verdict(row: ReferenceRow, ref: Omit<ReferenceRow, 'mix'>, ours: MixRow, games: number): string {
  const range = row.trash_interval === 1.5 ? ACCEPT[row.types] : undefined;
  if (range) return ours.oranges >= range[0] && ours.oranges <= range[1] ? `pass (${range[0]} to ${range[1]})` : `FAIL (${range[0]} to ${range[1]})`;
  const se = Math.sqrt(ref.sd ** 2 / 300 + ours.sd ** 2 / games);
  const diff = Math.abs(ours.oranges - ref.oranges);
  if (diff <= 3 * se) return 'same';
  return diff <= 0.05 * ref.oranges ? 'close' : 'differs';
}

/** starvation-2024 with human-like bots and other mixes, next to the spring 2024 groups. */
async function starvationTable(pool: GamePool, games: number, seed: number): Promise<string> {
  const lines = [
    `starvation-2024, ${games} games per row from seed ${seed}. Bots are not coordinated unless the row says so (the game's default).`,
    '',
    '| mix | hunger below | coordinated | oranges | deaths per game | share died | median time of death (s) | groups where all died |',
    '|---|---|---|---|---|---|---|---|',
    '| people, spring 2024 | | | | | 71% | 75 | 25 of 63 (40%) |',
  ];
  for (const { bots, hunger, coordinate = false } of STARVATION_ROWS) {
    const { settings, map } = loadSimCondition('starvation-2024', [`bots.coordinate=${coordinate}`]);
    const r = await play(pool, settings, map, bots, games, seed, hunger);
    const share = (n: number) => `${Math.round(100 * n)}%`;
    lines.push(
      `| ${r.mix} | ${hunger ?? ''} | ${coordinate ? 'yes' : ''} | ${meanSd(r.oranges, r.sd)} | ${round(r.deaths!)} | ${share(r.died_share!)} | ` +
        `${r.median_death_t === null ? '' : round(r.median_death_t!, 1)} | ${r.all_died} of ${r.games} (${share(r.all_died! / r.games)}) |`,
    );
  }
  return lines.join('\n');
}

function whole(name: string, text: string | undefined, fallback: number, min: number): number {
  const n = text === undefined ? fallback : Number(text);
  if (!Number.isSafeInteger(n) || n < min) throw new Error(`--${name} must be a whole number of ${min} or more, but it is "${text}".`);
  return n;
}

const round = (n: number, digits = 2) => Math.round(n * 10 ** digits) / 10 ** digits;
const meanSd = (m: number, sd: number) => `${round(m)} ± ${round(sd)}`;
const signed = (n: number, digits = 2) => {
  const r = round(n, digits) || 0; // no "-0"
  return `${r > 0 ? '+' : ''}${r}`;
};

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
