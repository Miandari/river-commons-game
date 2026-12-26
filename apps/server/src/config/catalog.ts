// Every study, condition and map the server runs with, loaded and validated once at start.
// The browser's copy of a study (publicStudyConfig) is built once per study and condition.
//
// A study or condition whose file was removed or renamed while sessions still use it is
// retired: syncCatalog adds it back from the copy the database keeps, so those sessions go on
// (their pages, their queue, their done screen), but nobody new is assigned to it or let in
// through its link.
import type { LoadedCondition } from '@river/engine/node';
import { ConfigError, loadAllConditions } from '@river/engine/node';
import { PLAY_STUDY_ID, playStudy, publicStudyConfig, type ConditionRules, type PublicStudyConfig } from '@river/shared';
import { loadAllStudies, validateAll, type FullReport, type LoadedPlay, type LoadedStudy } from '@river/shared/node';
import { consentHash, studyConfigHash, studyVersionHash } from '../db/repos/studies.js';

export type CatalogLoad = { ok: true; catalog: Catalog; report: FullReport } | { ok: false; report: FullReport };

export class Catalog {
  private readonly configs = new Map<string, PublicStudyConfig>();
  private readonly versions = new Map<string, string>();
  private readonly retiredStudies = new Map<string, LoadedStudy>();
  private readonly retiredConditions = new Map<string, LoadedCondition>();

  private constructor(
    readonly configDir: string,
    private readonly studyMap: ReadonlyMap<string, LoadedStudy>,
    private readonly conditionMap: ReadonlyMap<string, LoadedCondition>,
    /** Worth a look, but the server can run (a placeholder consent text, for example). */
    readonly warnings: readonly string[],
  ) {}

  /**
   * Validates the research server's files in the config folder (never play/) and loads them.
   * Never throws on bad files.
   */
  static load(configDir: string): CatalogLoad {
    const report = validateAll(configDir, 'research');
    if (report.problems.length) return { ok: false, report };
    try {
      const catalog = new Catalog(configDir, loadAllStudies(configDir), loadAllConditions(configDir), report.warnings);
      catalog.warmUp();
      return { ok: true, catalog, report };
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      return { ok: false, report: { ...report, problems: [...error.problems] } };
    }
  }

  /**
   * The play site's catalog: the built-in study `play` (playStudy) and the conditions of its
   * rules (config/play/conditions/). No study file is read.
   */
  static forPlay(configDir: string, loaded: LoadedPlay): Catalog {
    const study: LoadedStudy = { id: PLAY_STUDY_ID, file: '', study: playStudy(loaded.play), conditions: loaded.conditions, consent: null, warnings: [] };
    const catalog = new Catalog(configDir, new Map([[PLAY_STUDY_ID, study]]), loaded.conditions, loaded.warnings);
    catalog.warmUp();
    return catalog;
  }

  studyIds(): string[] {
    return [...this.studyMap.keys()];
  }

  /** A study by id, a retired one too (see isRetired). */
  study(id: string): LoadedStudy | undefined {
    return this.studyMap.get(id) ?? this.retiredStudies.get(id);
  }

  /** Whether the study's file is gone: it serves its sessions but takes no new participants. */
  isRetired(studyId: string): boolean {
    return !this.studyMap.has(studyId) && this.retiredStudies.has(studyId);
  }

  /** Adds a study whose file is gone, from the database's copy, for the sessions that use it. */
  retireStudy(loaded: LoadedStudy): void {
    if (!this.studyMap.has(loaded.id)) this.retiredStudies.set(loaded.id, loaded);
  }

  /** Adds a condition whose file is gone, from the database's copy, for the sessions that use it. */
  retireCondition(condition: LoadedCondition): void {
    if (!this.conditionMap.has(condition.id)) this.retiredConditions.set(condition.id, condition);
  }

  /** The current version of a study (its file and consent text), as sessions.study_hash keeps it. */
  versionHash(studyId: string): string {
    let hash = this.versions.get(studyId);
    if (!hash) {
      const loaded = this.requireStudy(studyId);
      hash = studyVersionHash(studyConfigHash(loaded.study), consentHash(loaded.consent));
      this.versions.set(studyId, hash);
    }
    return hash;
  }

  /** Every condition in the config folder, whether or not a study lists it. */
  conditions(): LoadedCondition[] {
    return [...this.conditionMap.values()];
  }

  /** A condition by id, a retired one too. */
  condition(id: string): LoadedCondition | undefined {
    return this.conditionMap.get(id) ?? this.retiredConditions.get(id);
  }

  /** The study's rules for one condition (settings and map). Throws if either is unknown. */
  rules(studyId: string, conditionId: string): ConditionRules {
    this.requireStudy(studyId);
    const condition = this.condition(conditionId);
    if (!condition) throw new Error(`There is no condition "${conditionId}" in ${this.configDir}.`);
    return { settings: condition.settings, map: condition.map };
  }

  /** The browser's copy of a study for one condition, built once and then kept. */
  publicConfig(studyId: string, conditionId: string): PublicStudyConfig {
    const key = `${studyId}\u0000${conditionId}`;
    let config = this.configs.get(key);
    if (!config) {
      const loaded = this.requireStudy(studyId);
      config = publicStudyConfig({ study: loaded.study, condition: this.rules(studyId, conditionId), consent: loaded.consent });
      this.configs.set(key, config);
    }
    return config;
  }

  requireStudy(id: string): LoadedStudy {
    const loaded = this.study(id);
    if (!loaded) throw new Error(`There is no study "${id}" in ${this.configDir}.`);
    return loaded;
  }

  /** Builds every study's browser copy now, so the first participant does not wait for it. */
  private warmUp(): void {
    for (const loaded of this.studyMap.values()) {
      for (const conditionId of loaded.study.conditions.list) this.publicConfig(loaded.id, conditionId);
    }
  }
}
