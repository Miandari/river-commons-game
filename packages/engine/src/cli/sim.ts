// The headless simulation (SPEC 7), for example:
//   npm run sim -- --condition points-2023 --bots gggg --bots gggc --games 200 --seed 1 --out mixes.csv
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Settings } from '../settings/index.js';
import { ConfigError } from '../node.js';
import { parseSimArgs, UsageError, USAGE } from './args.js';
import { loadSimCondition } from './condition.js';
import { parseMix } from './mixes.js';
import { createPool } from './pool.js';
import { gameSeeds, summarizeMix, type MixRow } from './simulate.js';
import { formatTable, toCsv } from './table.js';

async function main(argv: readonly string[]): Promise<void> {
  const options = parseSimArgs(argv);
  if (options.help) {
    console.log(USAGE);
    return;
  }
  // npm runs workspace scripts in the package folder; paths on the command line mean the caller's.
  const cwd = process.env.INIT_CWD ?? process.cwd();
  const sets = options.trashInterval === undefined ? options.sets : [trashIntervalSet(options.trashInterval), ...options.sets];
  const { id, settings, map } = loadSimCondition(options.condition, sets, cwd);
  const mixes = options.bots.map((spec) => parseMix(spec, options.hungerBelow));
  const seeds = gameSeeds(options.seed, options.games);
  const threads = Math.min(options.threads, options.games);

  console.log(describeRun(id, settings, options.games, options.seed, threads));
  const started = performance.now();
  const pool = createPool(threads);
  const rows: MixRow[] = [];
  try {
    for (const mix of mixes) {
      const results = await pool.play({ settings, map, bots: mix.bots, seeds });
      rows.push(summarizeMix(mix.name, mix.types, settings, results));
    }
  } finally {
    await pool.close();
  }
  console.log(`\n${formatTable(rows)}\n`);
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  if (options.out) {
    const out = resolve(cwd, options.out);
    writeFileSync(out, toCsv(rows));
    console.log(`Played ${rows.length * options.games} games in ${seconds} s. Wrote ${out}.`);
  } else {
    console.log(`Played ${rows.length * options.games} games in ${seconds} s.`);
  }
}

/** river_sim.c's trash interval I: uniform between 2I/3 and 4I/3 seconds. */
function trashIntervalSet(interval: number): string {
  return `trash.interval={ min: ${(2 * interval) / 3}, max: ${(4 * interval) / 3} }`;
}

function describeRun(id: string, s: Settings, games: number, seed: number, threads: number): string {
  const round = (n: number) => Math.round(n * 100) / 100;
  const growth = s.oranges.growth;
  const grows =
    growth.mode === 'limit'
      ? `oranges grow while the river holds ${growth.maxTrash} pieces of trash or fewer`
      : growth.mode === 'linear'
        ? `oranges slow down from ${growth.fullAtTrash} to ${growth.zeroAtTrash} pieces of trash`
        : 'oranges always grow';
  return [
    `Condition ${id}: ${games} games per mix from seed ${seed}, on ${threads} thread${threads === 1 ? '' : 's'}.`,
    `Trash every ${round(s.trash.interval.min)} to ${round(s.trash.interval.max)} s; ${grows}; ` +
      `starvation ${s.starvation.enabled ? 'on' : 'off'}; bots coordinate: ${s.bots.coordinate ? 'yes' : 'no'}.`,
  ].join('\n');
}

main(process.argv.slice(2)).catch((error: unknown) => {
  if (error instanceof UsageError || error instanceof ConfigError) {
    console.error(error.message);
    process.exitCode = error instanceof UsageError ? 2 : 1;
  } else {
    console.error(error);
    process.exitCode = 1;
  }
});
