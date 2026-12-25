// settings/<condition>.json: the fully expanded settings and the map each condition's games were
// played with. Settings are frozen per game, so if a condition file was changed during a study its
// games may differ: the version of the most recent game is <condition>.json, and each older
// version is <condition>@<first 12 digits of its hash>.json. games.csv gives each game's hash.
import type { MapDef, Settings } from '@river/engine';
import type { Study } from '@river/shared';
import type { DataSource, GameRow, StudyVersionRow } from './source.js';

export interface SettingsFile {
  name: string;
  content: { condition: string; settingsHash: string; settings: Settings; map: MapDef; games: number } | Record<string, unknown>;
}

export function settingsFiles(conditions: readonly string[], games: readonly GameRow[], source: DataSource): SettingsFile[] {
  const files: SettingsFile[] = [];
  for (const condition of [...conditions].sort()) {
    const versions = new Map<string, { game: GameRow; games: number }>();
    for (const game of games) {
      if (game.conditionId !== condition) continue;
      const version = versions.get(game.settingsHash);
      // Games come oldest first, so the last one seen is the most recent.
      versions.set(game.settingsHash, { game, games: (version?.games ?? 0) + 1 });
    }
    const ordered = [...versions.values()].sort((a, b) => b.game.createdAt - a.game.createdAt);
    ordered.forEach(({ game, games: count }, i) => {
      const name = i === 0 ? `${condition}.json` : `${condition}@${game.settingsHash.slice(0, 12)}.json`;
      files.push({ name, content: { condition, settingsHash: game.settingsHash, settings: game.settings, map: game.map, games: count } });
    });
    if (ordered.length === 0) {
      const saved = source.condition(condition);
      if (saved) files.push({ name: `${condition}.json`, content: { condition, settingsHash: saved.settingsHash, settings: saved.settings, map: saved.map, games: 0 } });
    }
  }
  return files;
}

/**
 * settings/study-<id>@<hash>.json for each version of the study file that sessions started on:
 * the questions with their choices and attention answers, the pay, the steps and the consent
 * text, as a codebook. Completion codes and credit links are left out (they are in the study
 * file): they could still be used while a study runs.
 */
export function studyVersionFiles(studyId: string, versions: readonly StudyVersionRow[], used: ReadonlyMap<string, number>): SettingsFile[] {
  return versions
    .filter((v) => used.has(v.hash))
    .map((v) => ({
      name: `study-${studyId}@${v.hash}.json`,
      content: {
        studyId,
        studyHash: v.hash,
        configHash: v.configHash,
        consentHash: v.consentHash,
        firstSeenAt: new Date(v.firstSeenAt).toISOString(),
        sessions: used.get(v.hash) ?? 0,
        study: withoutSecrets(v.study),
        consent: v.consent,
      },
    }));
}

function withoutSecrets(study: Study): unknown {
  const platform: Record<string, unknown> = { ...study.platform };
  if ('completion' in platform) platform.completion = '(left out: see the study file)';
  if ('creditUrl' in platform) platform.creditUrl = '(left out: see the study file)';
  if ('redirect' in platform) platform.redirect = '(left out: see the study file)';
  return { ...study, platform };
}
