// Writes what the field harness (dev/field.html) and the field tests play: for every condition in
// config/conditions, the browser's study config (settings, map, practice, instruction pages with
// their demo scenes), plus the default condition on every other map. All of it comes from the real
// files through the shared generator.
//
//   npx tsx apps/client/dev/field-fixtures.ts
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { publicStudyConfig, type PublicStudyConfig } from '@river/shared';
import { listMaps, loadAllConditions, loadMap } from '@river/engine/node';
import { loadStudy } from '@river/shared/node';

export interface FieldFixture {
  /** Condition id, or condition@map for the extra maps. */
  id: string;
  label: string;
  config: PublicStudyConfig;
}

const OUT = join(dirname(fileURLToPath(import.meta.url)), 'field-fixtures.json');
/** The study whose flow (practice, pay, instructions) the fixtures use. */
const STUDY = 'pilot-prolific';
const BASE_CONDITION = 'starvation-2024';

const { study } = loadStudy(STUDY);
const conditions = loadAllConditions();
const fixtures: FieldFixture[] = [];

for (const [id, condition] of conditions) {
  fixtures.push({ id, label: condition.settings.label || id, config: publicStudyConfig({ study, condition, consent: null }) });
}

const base = conditions.get(BASE_CONDITION);
if (!base) throw new Error(`There is no condition "${BASE_CONDITION}".`);
for (const mapId of listMaps()) {
  if (mapId === base.map.id) continue;
  const map = loadMap(mapId);
  fixtures.push({
    id: `${BASE_CONDITION}@${mapId}`,
    label: `${base.settings.label} on the map ${map.name}`,
    config: publicStudyConfig({ study, condition: { settings: base.settings, map }, consent: null }),
  });
}

writeFileSync(OUT, `${JSON.stringify(fixtures)}\n`);
const demos = fixtures.reduce((n, f) => n + f.config.instructions.filter((p) => p.demo).length, 0);
console.log(`Wrote ${fixtures.length} fixtures with ${demos} demo scenes to ${OUT}`);
