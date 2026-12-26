// `npm run export -- --study <id> --out <dir>`: writes one study's data files (docs/DATA.md).
// Reads the database in DATA_DIR (or --data) without changing it, so it can run while the server
// does. The folder is written next to --out first and moved into place when complete; --out must
// not exist yet or be empty. Relative paths are taken from where npm was started.
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, rmdir } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { PLAY_STUDY_ID } from '@river/shared';
import { DB_FILE_NAME, parseEnv } from '../config/env.js';
import { exportStudy, ExportError } from '../export/index.js';
import { onSnapshot } from '../export/snapshot.js';

const USAGE = 'Usage: npm run export -- --study <study id> --out <folder> [--data <data folder>] [--games-ended-after <ISO time>]';

async function main(): Promise<number> {
  let values: { study?: string; out?: string; data?: string; 'games-ended-after'?: string; help?: boolean };
  try {
    ({ values } = parseArgs({
      options: { study: { type: 'string' }, out: { type: 'string' }, data: { type: 'string' }, 'games-ended-after': { type: 'string' }, help: { type: 'boolean', short: 'h' } },
    }));
  } catch (error) {
    console.error(`${(error as Error).message}\n${USAGE}`);
    return 1;
  }
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  const { study, out: given } = values;
  const after = values['games-ended-after'];
  const gamesEndedAfter = after === undefined ? undefined : Date.parse(after);
  if (gamesEndedAfter !== undefined && !Number.isFinite(gamesEndedAfter)) {
    console.error(`--games-ended-after must be a time such as 2026-05-01T12:00:00Z, not "${after}".\n${USAGE}`);
    return 1;
  }
  if (!study || !given) {
    console.error(`Please give the study and the folder to write to.\n${USAGE}`);
    return 1;
  }
  // npm runs the script in apps/server; INIT_CWD is the folder npm was started from.
  const cwd = process.env.INIT_CWD ?? process.cwd();
  const env = parseEnv({ DATA_DIR: values.data ?? process.env.DATA_DIR }, cwd);
  if (!env.ok) {
    for (const problem of env.problems) console.error(problem);
    return 1;
  }
  const file = join(env.env.dataDir, DB_FILE_NAME);
  if (!existsSync(file)) {
    console.error(`There is no database at ${file}. Set DATA_DIR or --data to the server's data folder.`);
    return 1;
  }
  const out = resolve(cwd, given);
  if (existsSync(out) && readdirSync(out).length > 0) {
    console.error(`The folder ${out} is not empty. Choose a new folder, or empty this one first.`);
    return 1;
  }

  await mkdir(dirname(out), { recursive: true });
  const temp = await mkdtemp(join(dirname(out), `.${basename(out)}-`));
  try {
    // Study play has no platform ids and pays nobody, so it has no private/ folder.
    const play = study === PLAY_STUDY_ID;
    const manifest = await onSnapshot(file, (sqlite) => exportStudy(sqlite, study, temp, { includePrivate: !play, gamesEndedAfter }));
    if (existsSync(out)) await rmdir(out);
    await rename(temp, out);
    console.log(`Exported ${manifest.games} games and ${manifest.sessions} sessions of ${manifest.studyId} to ${out}`);
    for (const [name, rows] of Object.entries(manifest.files)) console.log(`  ${name}: ${rows} ${rows === 1 ? 'row' : 'rows'}`);
    for (const name of manifest.settings) console.log(`  ${name}`);
    if (!play) {
      console.log('The files in private/ hold the platform ids. Keep them apart from the rest.');
      if (gamesEndedAfter !== undefined) console.log(`The bonus files list only games that ended after ${new Date(gamesEndedAfter).toISOString()}.`);
      else console.log('The bonus files list every game of the study: leave out the ones paid before (--games-ended-after).');
    }
    for (const warning of manifest.warnings) console.warn(`Warning: ${warning}`);
    return 0;
  } catch (error) {
    await rm(temp, { recursive: true, force: true });
    if (error instanceof ExportError) {
      console.error(error.message);
      return 1;
    }
    throw error;
  }
}

process.exitCode = await main();
