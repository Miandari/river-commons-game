// Saves what the config files say into the studies and conditions tables, at every start, so
// that sessions and games can refer to them and the data says what each condition was. Each
// version of a study file is kept (study_versions), and studies or conditions whose files are
// gone while sessions still use them are served from these copies (Catalog: retired).
import { canonicalJson } from '@river/engine';
import type { LoadedStudy } from '@river/shared/node';
import type { Db } from '../db/index.js';
import type { Sqlite } from '../db/sqlite.js';
import type { Catalog } from './catalog.js';

export interface SyncReport {
  /** Worth a look at start, in plain words: changed pay or codes, files gone that sessions use. */
  warnings: string[];
}

export function syncCatalog(db: Db, catalog: Catalog, now: number): SyncReport {
  const warnings: string[] = [];
  db.transaction(() => {
    for (const id of catalog.studyIds()) {
      const loaded = catalog.requireStudy(id);
      const before = db.studies.savedConfig(id);
      db.studies.upsert(loaded.study, loaded.consent, now);
      if (before) warnings.push(...changeWarnings(db.sqlite, before, loaded));
    }
    for (const condition of catalog.conditions()) db.conditions.upsert(condition.id, condition.settings, condition.map, now);
  });
  warnings.push(...retire(db, catalog));
  return { warnings };
}

/** What changed in a study file that sessions already started on: their pay and codes stay as they saw them. */
function changeWarnings(sqlite: Sqlite, before: LoadedStudy['study'], now: LoadedStudy): string[] {
  const changed: string[] = [];
  if (canonicalJson(before.pay) !== canonicalJson(now.study.pay)) changed.push('the pay');
  if (canonicalJson(before.platform) !== canonicalJson(now.study.platform)) changed.push('the platform settings (completion codes or links)');
  if (changed.length === 0) return [];
  const sessions = sqlite.prepare<[string], number>('SELECT COUNT(*) FROM sessions WHERE study_id = ?').pluck().get(now.id) ?? 0;
  if (sessions === 0) return [];
  return [
    `studies/${now.id}.yaml: ${changed.join(' and ')} changed since the last start, and ${sessions} session(s) started before. ` +
      'They keep what they saw: the export pays each session at its own version\'s rate and shows its own codes (settings/study-*.json)',
  ];
}

/** Every study and condition that sessions use, by the files that must define them. */
export function referencedByStudy(sqlite: Sqlite): Map<string, { conditions: Map<string, number>; sessions: number }> {
  const rows = sqlite
    .prepare<[], { study_id: string; condition_id: string; n: number }>('SELECT study_id, condition_id, COUNT(*) AS n FROM sessions GROUP BY study_id, condition_id')
    .all();
  const byStudy = new Map<string, { conditions: Map<string, number>; sessions: number }>();
  for (const row of rows) {
    let entry = byStudy.get(row.study_id);
    if (!entry) byStudy.set(row.study_id, (entry = { conditions: new Map(), sessions: 0 }));
    entry.conditions.set(row.condition_id, row.n);
    entry.sessions += row.n;
  }
  return byStudy;
}

/**
 * Studies and conditions that sessions use but the config folder no longer defines, from the
 * database's copies, so that those sessions can go on. Returns one warning for each.
 */
function retire(db: Db, catalog: Catalog): string[] {
  const warnings: string[] = [];
  for (const [studyId, used] of referencedByStudy(db.sqlite)) {
    if (!catalog.study(studyId)) {
      const version = db.studies.versions(studyId).at(-1);
      if (!version) {
        warnings.push(`studies/${studyId}.yaml is gone and the database keeps no copy of it: its ${used.sessions} session(s) cannot be served`);
        continue;
      }
      catalog.retireStudy({ id: studyId, file: '', study: version.study, conditions: new Map(), consent: version.consent, warnings: [] });
      warnings.push(
        `studies/${studyId}.yaml is gone, and ${used.sessions} session(s) use it: they go on with the copy the database keeps, and nobody new can join through its link`,
      );
    }
    for (const [conditionId, sessions] of used.conditions) {
      if (catalog.condition(conditionId)) continue;
      const saved = db.conditions.get(conditionId);
      if (!saved) {
        warnings.push(`conditions/${conditionId}.yaml is gone and the database keeps no copy of it: its ${sessions} session(s) cannot be served`);
        continue;
      }
      catalog.retireCondition({ id: conditionId, file: '', settings: saved.settings, map: saved.map });
      warnings.push(
        `conditions/${conditionId}.yaml is gone, and ${sessions} session(s) of ${studyId} use it: they go on with the copy the database keeps, and nobody new is given it`,
      );
    }
  }
  return warnings;
}
