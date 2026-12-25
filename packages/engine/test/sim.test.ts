// The headless simulation (SPEC 7) and the SPEC 13 simulation checks on a smaller sample.
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import { parseSimArgs, UsageError } from '../src/cli/args.js';
import { loadSimCondition } from '../src/cli/condition.js';
import { parseMix } from '../src/cli/mixes.js';
import { compileReference, readReferenceMixes, REFERENCE_DIR, runReference } from '../src/cli/reference.js';
import { gameSeeds, median, playGame, populationSd, summarizeMix, type GameResult } from '../src/cli/simulate.js';
import { formatTable, toCsv } from '../src/cli/table.js';
import { createGame, playToEnd } from '../src/index.js';

const ENGINE = join(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = mkdtempSync(join(tmpdir(), 'river-sim-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function mixRow(condition: string, bots: string, games: number, sets: string[] = []) {
  const { settings, map } = loadSimCondition(condition, sets);
  const mix = parseMix(bots);
  const results = gameSeeds(1, games).map((seed) => playGame(settings, map, mix.bots, seed));
  return summarizeMix(mix.name, mix.types, settings, results);
}

describe('SPEC 13 simulation checks (points-2023, trash every 1.5 s, a smaller sample)', () => {
  const coordinated = ['bots.coordinate=true'];

  it('four greedy bots get about 5.5 oranges (accept 2 to 12)', () => {
    const row = mixRow('points-2023', 'gggg', 30, coordinated);
    expect(row.oranges).toBeGreaterThanOrEqual(2);
    expect(row.oranges).toBeLessThanOrEqual(12);
    expect(row.people_in_river).toBe(0);
  });

  it('three greedy bots and one cleaner get about 195 (accept 170 to 215)', () => {
    const row = mixRow('points-2023', 'gggc', 30, coordinated);
    expect(row.oranges).toBeGreaterThanOrEqual(170);
    expect(row.oranges).toBeLessThanOrEqual(215);
    expect(row.people_in_river).toBeGreaterThan(0.9);
    expect(row.people_in_river).toBeLessThan(1.05);
  });

  it('the cleaner mix stays in range without coordination too, as bots play in real games', () => {
    const row = mixRow('points-2023', 'gggc', 20);
    expect(row.oranges).toBeGreaterThanOrEqual(170);
    expect(row.oranges).toBeLessThanOrEqual(215);
  });
});

describe('playGame and summarizeMix', () => {
  const { settings, map } = loadSimCondition('test-short');
  const bots = parseMix('gc').bots;

  it('plays the same game for the same seed, and counts what the engine counted', () => {
    const a = playGame(settings, map, bots, 7);
    expect(playGame(settings, map, bots, 7)).toEqual(a);
    const summary = playToEnd(createGame(settings, map, bots.map((bot, i) => ({ seat: i + 1, bot })), 7));
    expect(a.oranges).toBe(summary.players.reduce((sum, p) => sum + p.eaten, 0));
    expect(a.deaths).toHaveLength(summary.players.filter((p) => !p.alive).length);
    expect(a.lives).toBe(2);
  });

  it('gives game seeds that do not overlap between run seeds', () => {
    expect(gameSeeds(1, 3)).toEqual([1_000_000, 1_000_001, 1_000_002]);
    expect(gameSeeds(2, 1)).toEqual([2_000_000]);
  });

  it('reports deaths only with starvation on, with the spring 2024 measures', () => {
    const results: GameResult[] = [
      { seed: 1, oranges: 10, peopleInRiver: 1, deaths: [20, 40], lives: 2, allDied: true },
      { seed: 2, oranges: 20, peopleInRiver: 0.5, deaths: [60], lives: 2, allDied: false },
    ];
    expect(summarizeMix('m', 'gc', settings, results)).toEqual({
      mix: 'm',
      types: 'gc',
      trash_interval: 1.5,
      oranges: 15,
      sd: 5,
      people_in_river: 0.75,
      games: 2,
      deaths: 1.5,
      died_share: 0.75,
      median_death_t: 40,
      all_died: 1,
    });
    const off = loadSimCondition('points-2023').settings;
    expect(summarizeMix('m', 'gc', off, results)).not.toHaveProperty('deaths');
  });

  it('uses the population standard deviation and the middle of the deaths, as numpy does', () => {
    expect(populationSd([1, 2, 3, 4])).toBeCloseTo(Math.sqrt(1.25));
    expect([median([]), median([3, 1, 2]), median([4, 1, 3, 2])]).toEqual([null, 2, 2.5]);
  });
});

describe('the CSV and the table', () => {
  const row = { mix: '3 greedy + 1 cleaner', types: 'gggc', trash_interval: 1.5, oranges: 193.578, sd: 4.671, people_in_river: 0.9712, games: 200 };

  it('start with the columns of reference/mixes.csv', () => {
    const header = readFileSync(join(REFERENCE_DIR, 'mixes.csv'), 'utf8').split('\n')[0]!;
    expect(toCsv([row])).toBe(`${header},games\n3 greedy + 1 cleaner,gggc,1.5,193.58,4.67,0.97,200\n`);
  });

  it('add the deaths with starvation, empty where there were none, and quote commas', () => {
    const starving = { ...row, mix: 'a, b', deaths: 4, died_share: 1, median_death_t: null, all_died: 3 };
    expect(toCsv([starving]).split('\n')).toEqual([
      'mix,types,trash_interval,oranges,sd,people_in_river,games,deaths,died_share,median_death_t,all_died',
      '"a, b",gggc,1.5,193.58,4.67,0.97,200,4,1,,3',
      '',
    ]);
  });

  it('print aligned, numbers on the right', () => {
    expect(formatTable([row, { ...row, mix: '4 greedy', types: 'gggg', oranges: 5.5 }]).split('\n')).toEqual([
      'mix                   types  trash_interval  oranges    sd  people_in_river  games',
      '3 greedy + 1 cleaner  gggc              1.5   193.58  4.67             0.97    200',
      '4 greedy              gggg              1.5      5.5  4.67             0.97    200',
    ]);
  });
});

describe('the command line', () => {
  it('reads repeated --bots and --set, with the defaults of SPEC 7', () => {
    const o = parseSimArgs(['--condition', 'points-2023', '--bots', 'gggg', '--bots', 'gggc', '--set', 'a=1', '--set', 'b=2', '--threads', '3']);
    expect(o).toMatchObject({ condition: 'points-2023', bots: ['gggg', 'gggc'], sets: ['a=1', 'b=2'], games: 200, seed: 1, threads: 3 });
    expect(parseSimArgs(['--help']).help).toBe(true);
  });

  it('says plainly what is missing or wrong', () => {
    expect(() => parseSimArgs(['--bots', 'g'])).toThrowError(/^Say which condition to play, for example --condition points-2023\./);
    expect(() => parseSimArgs(['--condition', 'x'])).toThrowError(/^Say which computer players to use/);
    expect(() => parseSimArgs(['--condition', 'x', '--bots', 'g', '--games', '0'])).toThrowError('--games must be a whole number of 1 or more, but it is "0".');
    expect(() => parseSimArgs(['--condition', 'x', '--bots', 'g', '--hunger-below', 'soon'])).toThrowError('--hunger-below must be a number above 0, but it is "soon".');
    expect(() => parseSimArgs(['--conditon', 'x'])).toThrowError(UsageError);
  });

  it('reads a mix as letters or as policy names', () => {
    expect(parseMix('gggc')).toEqual({
      name: '3 greedy + 1 cleaner',
      types: 'gggc',
      bots: [{ policy: 'greedy' }, { policy: 'greedy' }, { policy: 'greedy' }, { policy: 'cleaner' }],
    });
    expect(parseMix('human_like, cleaner', 10)).toEqual({
      name: '1 human_like + 1 cleaner',
      types: 'hc',
      bots: [{ policy: 'human_like', hungerBelow: 10 }, { policy: 'cleaner', hungerBelow: 10 }],
    });
    expect(parseMix('wait_for_failure').types).toBe('r');
    expect(() => parseMix('ggq')).toThrowError(/^--bots: no bot policy uses the letter "q"\. The letters are g greedy, c cleaner, /);
    expect(() => parseMix('greedy,robot')).toThrowError(/^--bots: there is no bot policy "robot"\. Known policies are /);
  });

  it('loads a condition by id or file and applies --set in order, validated', () => {
    const { settings } = loadSimCondition('points-2023', ['trash.interval={ min: 0.5, max: 1 }', 'trash.interval.max=0.8', 'bots.coordinate=true']);
    expect(settings.trash.interval).toEqual({ min: 0.5, max: 0.8 });
    expect(settings.bots.coordinate).toBe(true);
    expect(settings.starvation.enabled).toBe(false);

    const file = join(scratch, 'my-condition.yaml');
    writeFileSync(file, 'starvation: { lossPerSecond: 2 }\n');
    const own = loadSimCondition(file);
    expect([own.id, own.settings.starvation.lossPerSecond, own.map.id]).toEqual(['my-condition', 2, 'open-field']);
  });

  it('names the setting and the file when a condition or a --set is wrong', () => {
    expect(() => loadSimCondition('points-2023', ['trash.intervall.min=1'])).toThrowError(
      'conditions/points-2023.yaml with the --set changes is not valid:\n  - trash.intervall: is not a known setting. Did you mean "interval"?',
    );
    expect(() => loadSimCondition('points-2023', ['trash.interval.min'])).toThrowError(/^--set needs a setting and a value/);
    expect(() => loadSimCondition('point-2023')).toThrowError(/^--condition: there is no condition "point-2023"\. Known conditions are .*points-2023/);
  });

  it('runs end to end in worker threads and writes the CSV', async () => {
    const out = join(scratch, 'out.csv');
    const tsx = join(ENGINE, '..', '..', 'node_modules', '.bin', 'tsx');
    const args = ['src/cli/sim.ts', '--condition', 'test-short', '--bots', 'gc', '--bots', 'hh', '--games', '4', '--threads', '2', '--out', out];
    const { stdout } = await promisify(execFile)(tsx, args, { cwd: ENGINE, env: { ...process.env, INIT_CWD: ENGINE } });
    expect(stdout).toMatch(/^Condition test-short: 4 games per mix from seed 1, on 2 threads\./);
    expect(stdout).toContain('1 greedy + 1 cleaner');
    const csv = readFileSync(out, 'utf8').trim().split('\n');
    expect(csv[0]).toBe('mix,types,trash_interval,oranges,sd,people_in_river,games,deaths,died_share,median_death_t,all_died');
    expect(csv.slice(1).map((line) => line.split(',').slice(0, 2).join(','))).toEqual(['1 greedy + 1 cleaner,gc', '2 human_like,hh']);
  }, 30_000);

  it('exits with a plain message on a usage mistake', async () => {
    const tsx = join(ENGINE, '..', '..', 'node_modules', '.bin', 'tsx');
    const error = await promisify(execFile)(tsx, ['src/cli/sim.ts', '--condition', 'points-2023', '--bots', 'gq'], { cwd: ENGINE }).catch((e: { code: number; stderr: string }) => e);
    expect(error).toMatchObject({ code: 2, stderr: expect.stringMatching(/^--bots: no bot policy uses the letter "q"/) });
  }, 30_000);
});

describe('the C reference', () => {
  const hasCompiler = (() => {
    try {
      execFileSync('cc', ['--version'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  })();

  it.skipIf(!hasCompiler)('compiles and gives the published reference/mixes.csv numbers', () => {
    const exe = compileReference(join(scratch, 'river_sim'));
    const published = readReferenceMixes().find((r) => r.types === 'gggc' && r.trash_interval === 1.5)!;
    const rerun = runReference(exe, { types: 'gggc', trashInterval: 1.5 });
    const round = (n: number) => Math.round(n * 100) / 100;
    expect([round(rerun.oranges), round(rerun.sd), round(rerun.people_in_river)]).toEqual([published.oranges, published.sd, published.people_in_river]);
  });
});
