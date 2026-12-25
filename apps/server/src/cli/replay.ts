// `npm run replay -w @river/server -- --data <DATA_DIR> [--game <id>] [--json]`: checks that each
// stored game is complete and true (docs/DATA.md, "Checking a game"), with the replay in
// src/replay.ts. Reads the database read-only, from one snapshot, so it can run while the server
// runs. Exit code 0 when every game passes, 1 otherwise.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { DB_FILE_NAME, parseEnv } from '../config/env.js';
import { onSnapshot } from '../export/snapshot.js';
import { checkGames, type GameCheck } from '../replay.js';

export { checkGame, checkGames, replayStored, type GameCheck, type GameCounts } from '../replay.js';

const USAGE = 'Usage: npm run replay -w @river/server -- --data <data folder> [--game <game id>] [--json]';

// ---------------------------------------------------------------- the command

function report(check: GameCheck): string {
  const lines = [
    `${check.ok ? 'ok  ' : 'FAIL'} ${check.gameId} (${check.conditionId}, ${check.status}): ${check.rows.events} events and ${check.rows.positions} positions stored, ${check.rows.replayedEvents} and ${check.rows.replayedPositions} replayed`,
  ];
  for (const line of check.missing) lines.push(`     missing: ${line}`);
  for (const line of check.problems) lines.push(`     wrong: ${line}`);
  for (const line of check.assumed) lines.push(`     assumed: ${line}`);
  for (const line of check.notes) lines.push(`     note: ${line}`);
  return lines.join('\n');
}

async function main(): Promise<number> {
  let values: { data?: string; game?: string; json?: boolean; help?: boolean };
  try {
    ({ values } = parseArgs({ options: { data: { type: 'string' }, game: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } }));
  } catch (error) {
    console.error(`${(error as Error).message}\n${USAGE}`);
    return 2;
  }
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  // npm runs the script in apps/server; INIT_CWD is the folder npm was started from.
  const cwd = process.env.INIT_CWD ?? process.cwd();
  const env = parseEnv({ DATA_DIR: values.data ?? process.env.DATA_DIR }, cwd);
  if (!env.ok) {
    for (const problem of env.problems) console.error(problem);
    return 2;
  }
  const dataDir = resolve(cwd, env.env.dataDir);
  const file = join(dataDir, DB_FILE_NAME);
  if (!existsSync(file)) {
    console.error(`There is no database at ${file}. Set DATA_DIR or --data to the server's data folder.`);
    return 2;
  }
  const checks = await onSnapshot(file, async (sqlite) => checkGames(sqlite, values.game, dataDir));
  if (values.game && checks.length === 0) {
    console.error(`There is no game ${values.game} in ${file}.`);
    return 2;
  }
  if (values.json) console.log(JSON.stringify(checks, null, 2));
  else {
    for (const check of checks) console.log(report(check));
    const failed = checks.filter((c) => !c.ok).length;
    console.log(`${checks.length} game(s) checked: ${checks.length - failed} replayed exactly, ${failed} with problems.`);
  }
  return checks.every((c) => c.ok) ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = await main();
