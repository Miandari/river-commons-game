// `npm run validate`: checks every study, condition and map file, as the server does at start,
// and the play site's config/play/. With SITE=research only the research files, with SITE=play
// only the play site's (and the maps it uses). Prints problems and warnings in plain words; exits
// with 1 when there are problems.
// The folder is CONFIG_DIR, or the repository's config/ (or the one given with --config). With
// --data <DATA_DIR> it also checks the server's database: a study or condition file that
// sessions there still use but that is gone (removed or renamed) is named, as the server would
// at its next start. Relative paths are taken from where npm was started.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import Database from 'better-sqlite3';
import { validateAll, type FullReport } from '@river/shared/node';
import { DB_FILE_NAME, parseEnv } from '../config/env.js';
import { describeReport } from '../config/report.js';
import { referencedByStudy } from '../config/sync.js';
import type { Sqlite } from '../db/index.js';

function main(): number {
  const { values } = parseArgs({ options: { config: { type: 'string' }, data: { type: 'string' } } });
  // npm runs the script in apps/server; INIT_CWD is the folder npm was started from.
  const cwd = process.env.INIT_CWD ?? process.cwd();
  const env = parseEnv({ CONFIG_DIR: process.env.CONFIG_DIR, DATA_DIR: values.data ?? process.env.DATA_DIR, SITE: process.env.SITE }, cwd);
  if (!env.ok) {
    for (const problem of env.problems) console.error(problem);
    return 1;
  }
  const configDir = values.config ? resolve(cwd, values.config) : env.env.configDir;
  // SITE unset: both sites' files (the repository's check).
  const report = validateAll(configDir, process.env.SITE?.trim() ? env.env.site : undefined);
  if (values.data !== undefined) {
    const file = join(env.env.dataDir, DB_FILE_NAME);
    if (!existsSync(file)) {
      console.error(`There is no database at ${file}. Give --data the server's data folder.`);
      return 1;
    }
    const sqlite: Sqlite = new Database(file, { readonly: true, fileMustExist: true });
    try {
      report.warnings.push(...goneFiles(sqlite, report));
    } finally {
      sqlite.close();
    }
  }
  console.log(describeReport(report, configDir).join('\n'));
  return report.problems.length ? 1 : 0;
}

/** Study and condition files that sessions in the database use but the config folder no longer has. */
export function goneFiles(sqlite: Sqlite, report: Pick<FullReport, 'studies' | 'conditions'>): string[] {
  const studies = new Set(report.studies);
  const conditions = new Set(report.conditions);
  const lines: string[] = [];
  for (const [studyId, used] of referencedByStudy(sqlite)) {
    if (!studies.has(studyId)) {
      lines.push(`studies/${studyId}.yaml is gone, but ${used.sessions} session(s) in the database use it; the server serves them from its copy, and takes nobody new`);
    }
    for (const [conditionId, n] of used.conditions) {
      if (!conditions.has(conditionId)) {
        lines.push(`conditions/${conditionId}.yaml is gone, but ${n} session(s) of ${studyId} in the database use it; the server serves them from its copy, and gives it to nobody new`);
      }
    }
  }
  return lines;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = main();
