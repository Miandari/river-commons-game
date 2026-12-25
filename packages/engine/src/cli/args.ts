// The command line of the headless simulation (SPEC 7).
import { availableParallelism } from 'node:os';
import { parseArgs } from 'node:util';

/** A mistake on the command line, said in plain words. */
export class UsageError extends Error {
  override name = 'UsageError';
}

export interface SimOptions {
  help: boolean;
  condition: string;
  /** One mix per --bots value. */
  bots: string[];
  games: number;
  seed: number;
  /** `path=value` overrides, in order. */
  sets: string[];
  /** Mean seconds between trash spawns, in river_sim.c's convention. */
  trashInterval?: number;
  hungerBelow?: number;
  threads: number;
  out?: string;
}

export const USAGE = `Usage: npm run sim -- --condition <id or file> --bots <mix> [options]

Plays games with a computer player on every seat and prints, for each mix, the oranges the
group ate, how many players were in the river and, with starvation on, who died and when.

  --condition <id or file>  a condition in config/conditions, such as points-2023, or a YAML file
  --bots <mix>              one letter per player, such as gggc, or policy names separated by
                            commas; repeat --bots to compare several mixes. The mix fills every
                            seat, in place of the condition's own bots.seats
  --games <n>               games per mix (default 200)
  --seed <n>                game g (from 0) uses seed n * 1000000 + g (default 1)
  --set <path=value>        change one setting, such as --set trash.interval.min=1 (repeatable)
  --trash-interval <s>      trash every s seconds on average: uniform between 2s/3 and 4s/3, as
                            in river_sim.c (1.5 gives the 2023 game's 1 to 2 seconds)
  --hunger-below <n>        with starvation, every bot goes to eat when its health is under n
  --threads <n>             worker threads (default: one per core, less one)
  --out <file.csv>          also write the table as CSV, in the columns of reference/mixes.csv
                            followed by games and, with starvation, the deaths
  --help                    show this text`;

export function parseSimArgs(argv: readonly string[]): SimOptions {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        help: { type: 'boolean', short: 'h' },
        condition: { type: 'string' },
        bots: { type: 'string', multiple: true },
        games: { type: 'string' },
        seed: { type: 'string' },
        set: { type: 'string', multiple: true },
        'trash-interval': { type: 'string' },
        'hunger-below': { type: 'string' },
        threads: { type: 'string' },
        out: { type: 'string' },
      },
    });
  } catch (error) {
    throw new UsageError(`${(error as Error).message.split('\n')[0]}\n\n${USAGE}`);
  }
  const v = parsed.values;
  const options: SimOptions = {
    help: v.help ?? false,
    condition: v.condition ?? '',
    bots: v.bots ?? [],
    games: whole('--games', v.games, 200, 1),
    seed: whole('--seed', v.seed, 1, 0),
    sets: v.set ?? [],
    threads: whole('--threads', v.threads, Math.max(1, availableParallelism() - 1), 1),
  };
  if (v['trash-interval'] !== undefined) options.trashInterval = positive('--trash-interval', v['trash-interval']);
  if (v['hunger-below'] !== undefined) options.hungerBelow = positive('--hunger-below', v['hunger-below']);
  if (v.out !== undefined) options.out = v.out;
  if (options.help) return options;
  if (!options.condition) throw new UsageError(`Say which condition to play, for example --condition points-2023.\n\n${USAGE}`);
  if (options.bots.length === 0) throw new UsageError(`Say which computer players to use, for example --bots gggc.\n\n${USAGE}`);
  return options;
}

function whole(flag: string, text: string | undefined, fallback: number, min: number): number {
  if (text === undefined) return fallback;
  const n = Number(text);
  if (!Number.isSafeInteger(n) || n < min) throw new UsageError(`${flag} must be a whole number of ${min} or more, but it is "${text}".`);
  return n;
}

function positive(flag: string, text: string): number {
  const n = Number(text);
  if (!Number.isFinite(n) || n <= 0) throw new UsageError(`${flag} must be a number above 0, but it is "${text}".`);
  return n;
}
