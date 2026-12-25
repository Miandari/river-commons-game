// The studies and conditions tables: what the config files said when the server last started,
// and study_versions: every version of each study file (with its consent text) the server ran,
// so that each session's pay, codes, questions and consent can be read as that session saw them.
import { createHash } from 'node:crypto';
import { canonicalJson, settingsHash, type MapDef, type Settings } from '@river/engine';
import type { Study } from '@river/shared';
import type { Sqlite } from '../sqlite.js';

export interface StudyRecord {
  id: string;
  title: string;
  platform: string;
  configHash: string;
  paused: boolean;
  firstLoadedAt: number;
  loadedAt: number;
}

interface StudyRow {
  id: string;
  title: string;
  platform: string;
  config_hash: string;
  paused: number;
  first_loaded_at: number;
  loaded_at: number;
}

/** A study file's hash: of its validated, canonical JSON (studies.config_hash). */
export function studyConfigHash(study: Study): string {
  return createHash('sha256').update(canonicalJson(study)).digest('hex');
}

/** A consent text's hash; 'none' for a study without a consent step. */
export function consentHash(consent: string | null): string {
  return consent === null ? 'none' : createHash('sha256').update(consent).digest('hex');
}

/**
 * One version of a study: the study file and the consent text together (sessions.study_hash).
 * `consent` null means the consent text is not known (sessions saved before versions were kept).
 */
export function studyVersionHash(configHash: string, consent: string | null): string {
  return createHash('sha256').update(`${configHash}\n${consent ?? 'unknown'}`).digest('hex').slice(0, 16);
}

export interface StudyVersion {
  studyId: string;
  hash: string;
  study: Study;
  configHash: string;
  /** null when not known (the version made for sessions saved before versions were kept). */
  consentHash: string | null;
  consent: string | null;
  firstSeenAt: number;
}

interface StudyVersionRow {
  study_id: string;
  hash: string;
  config_json: string;
  config_hash: string;
  consent_hash: string | null;
  consent_text: string | null;
  first_seen_at: number;
}

export class StudyRepo {
  private readonly upsertStmt;
  private readonly versionStmt;
  private readonly getVersionStmt;
  private readonly versionsStmt;
  private readonly configStmt;
  private readonly getStmt;
  private readonly listStmt;
  private readonly pauseStmt;

  constructor(db: Sqlite) {
    // A study that is loaded again keeps its paused flag and when it was first seen.
    this.upsertStmt = db.prepare(`
      INSERT INTO studies (id, title, platform, config_json, config_hash, paused, first_loaded_at, loaded_at)
      VALUES (@id, @title, @platform, @config_json, @config_hash, 0, @at, @at)
      ON CONFLICT (id) DO UPDATE SET title = excluded.title, platform = excluded.platform,
        config_json = excluded.config_json, config_hash = excluded.config_hash, loaded_at = excluded.loaded_at`);
    this.getStmt = db.prepare<[string], StudyRow>('SELECT * FROM studies WHERE id = ?');
    this.listStmt = db.prepare<[], StudyRow>('SELECT * FROM studies ORDER BY id');
    this.pauseStmt = db.prepare<[number, string]>('UPDATE studies SET paused = ? WHERE id = ?');
    this.versionStmt = db.prepare(`
      INSERT INTO study_versions (study_id, hash, config_json, config_hash, consent_hash, consent_text, first_seen_at)
      VALUES (@study_id, @hash, @config_json, @config_hash, @consent_hash, @consent_text, @at)
      ON CONFLICT (study_id, hash) DO NOTHING`);
    this.getVersionStmt = db.prepare<[string, string], StudyVersionRow>('SELECT * FROM study_versions WHERE study_id = ? AND hash = ?');
    this.versionsStmt = db.prepare<[string], StudyVersionRow>('SELECT * FROM study_versions WHERE study_id = ? ORDER BY first_seen_at, hash');
    this.configStmt = db.prepare<[string], string>('SELECT config_json FROM studies WHERE id = ?').pluck();
  }

  /**
   * Saves the study as the config file says it now, and keeps this version (the file and its
   * consent text) in study_versions next to the earlier ones. Returns the version's hash.
   */
  upsert(study: Study, consent: string | null, at: number): string {
    const config_json = canonicalJson(study);
    const config_hash = studyConfigHash(study);
    this.upsertStmt.run({ id: study.id, title: study.title, platform: study.platform.kind, config_json, config_hash, at });
    const consent_hash = consentHash(consent);
    const hash = studyVersionHash(config_hash, consent_hash);
    this.versionStmt.run({ study_id: study.id, hash, config_json, config_hash, consent_hash, consent_text: consent, at });
    return hash;
  }

  /** The study as the database last saved it (the file of the run before this one, at start-up), or undefined. */
  savedConfig(id: string): Study | undefined {
    const json = this.configStmt.get(id);
    return json === undefined ? undefined : (JSON.parse(json) as Study);
  }

  version(studyId: string, hash: string): StudyVersion | undefined {
    const row = this.getVersionStmt.get(studyId, hash);
    return row && toVersion(row);
  }

  /** Every version of a study, oldest first. */
  versions(studyId: string): StudyVersion[] {
    return this.versionsStmt.all(studyId).map(toVersion);
  }

  get(id: string): StudyRecord | undefined {
    const row = this.getStmt.get(id);
    return row && toStudy(row);
  }

  list(): StudyRecord[] {
    return this.listStmt.all().map(toStudy);
  }

  /** Returns false when there is no such study. */
  setPaused(id: string, paused: boolean): boolean {
    return this.pauseStmt.run(paused ? 1 : 0, id).changes > 0;
  }

  isPaused(id: string): boolean {
    return this.getStmt.get(id)?.paused === 1;
  }
}

function toStudy(row: StudyRow): StudyRecord {
  return {
    id: row.id,
    title: row.title,
    platform: row.platform,
    configHash: row.config_hash,
    paused: row.paused === 1,
    firstLoadedAt: row.first_loaded_at,
    loadedAt: row.loaded_at,
  };
}

function toVersion(row: StudyVersionRow): StudyVersion {
  return {
    studyId: row.study_id,
    hash: row.hash,
    study: JSON.parse(row.config_json) as Study,
    configHash: row.config_hash,
    consentHash: row.consent_hash,
    consent: row.consent_text,
    firstSeenAt: row.first_seen_at,
  };
}

export interface ConditionRecord {
  id: string;
  label: string;
  mapId: string;
  settingsHash: string;
  settings: Settings;
  map: MapDef;
  loadedAt: number;
}

interface ConditionRow {
  id: string;
  label: string;
  map_id: string;
  settings_json: string;
  settings_hash: string;
  map_json: string;
  loaded_at: number;
}

export class ConditionRepo {
  private readonly upsertStmt;
  private readonly getStmt;

  constructor(db: Sqlite) {
    this.upsertStmt = db.prepare(`
      INSERT INTO conditions (id, label, map_id, settings_json, settings_hash, map_json, first_loaded_at, loaded_at)
      VALUES (@id, @label, @map_id, @settings_json, @settings_hash, @map_json, @at, @at)
      ON CONFLICT (id) DO UPDATE SET label = excluded.label, map_id = excluded.map_id, settings_json = excluded.settings_json,
        settings_hash = excluded.settings_hash, map_json = excluded.map_json, loaded_at = excluded.loaded_at`);
    this.getStmt = db.prepare<[string], ConditionRow>('SELECT * FROM conditions WHERE id = ?');
  }

  /** Saves a condition's fully expanded settings, their hash and its map. */
  upsert(id: string, settings: Settings, map: MapDef, at: number): void {
    this.upsertStmt.run({
      id,
      label: settings.label,
      map_id: map.id,
      settings_json: JSON.stringify(settings),
      settings_hash: settingsHash(settings),
      map_json: JSON.stringify(map),
      at,
    });
  }

  get(id: string): ConditionRecord | undefined {
    const row = this.getStmt.get(id);
    if (!row) return undefined;
    return {
      id: row.id,
      label: row.label,
      mapId: row.map_id,
      settingsHash: row.settings_hash,
      settings: JSON.parse(row.settings_json) as Settings,
      map: JSON.parse(row.map_json) as MapDef,
      loadedAt: row.loaded_at,
    };
  }
}
