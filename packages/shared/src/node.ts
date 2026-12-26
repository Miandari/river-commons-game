// Node-only: loading and validating study files (config/studies/*.yaml) with their conditions and
// content. Everything else in @river/shared is browser-safe; keep node: imports in this file.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { checkReferences, checkSettings } from '@river/engine';
import { ConfigError, defaultConfigDir, loadCondition, loadMap, validateConfig, type LoadedCondition } from '@river/engine/node';
import { parseDocument } from 'yaml';
import { checkPlay } from './play/check.js';
import { parsePlayFile, type PlayFile } from './play/schema.js';
import { PLAY_STUDY_ID } from './play/study.js';
import { checkStudyConditions } from './study/conditions.js';
import { exampleValueWarnings } from './study/examples.js';
import { checkStudy, type Study } from './study/schema.js';

export { ConfigError, defaultConfigDir };

/** Which site's files to check: the research server's, the play site's, or (unset) both. */
export type Site = 'research' | 'play';

/** The play site's folder in the config directory: play.yaml and conditions/. */
export const PLAY_FOLDER = 'play';
export const PLAY_FILE = `${PLAY_FOLDER}/play.yaml`;

export interface LoadedStudy {
  id: string;
  file: string;
  study: Study;
  /** Every condition the study lists, loaded and validated, with its map. */
  conditions: Map<string, LoadedCondition>;
  /** The consent text, or null when the study names none. */
  consent: string | null;
  /** Worth a look, but the study can run (a placeholder consent text, a demo that could not be made). */
  warnings: string[];
}

/** A Markdown file whose text holds this marker is a stand-in, not text a study may run with. */
export const PLACEHOLDER_MARKER = 'PLACEHOLDER';

export function listStudies(configDir = defaultConfigDir()): string[] {
  const dir = join(configDir, 'studies');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.yaml'))
    .map((f) => basename(f, '.yaml'))
    .sort();
}

/** Loads one study by id with its conditions and consent text. Throws a ConfigError in plain words. */
export function loadStudy(id: string, configDir = defaultConfigDir()): LoadedStudy {
  const result = readStudy(configDir, id);
  if (!result.ok) throw new ConfigError(result.problems);
  return result.value;
}

/** Loads every study. Throws one ConfigError listing every problem found. */
export function loadAllStudies(configDir = defaultConfigDir()): Map<string, LoadedStudy> {
  const results = listStudies(configDir).map((id) => [id, readStudy(configDir, id)] as const);
  const problems = unique(results.flatMap(([, r]) => (r.ok ? [] : r.problems)));
  if (problems.length) throw new ConfigError(problems);
  return new Map(results.map(([id, r]) => [id, (r as { ok: true; value: LoadedStudy }).value]));
}

export interface FullReport {
  /** The site whose files were checked; both when no site was named. */
  site: Site | 'both';
  studies: string[];
  conditions: string[];
  maps: string[];
  /**
   * The play site's file, when it was checked: its rules, its groups and its conditions (in
   * play/conditions/). Null when there is no config/play/play.yaml, or the research site's files
   * alone were checked.
   */
  play: { rules: number; groups: number; conditions: string[] } | null;
  /** The server must not start while there are any. */
  problems: string[];
  warnings: string[];
}

/**
 * Validates the config files of a site (both when `site` is not given): the research server's
 * maps, conditions and studies, and the play site's play/play.yaml with its conditions and the
 * maps they use. A research server never reads play/, so a mistake there never stops research.
 * Never throws.
 */
export function validateAll(dir?: string, site?: Site): FullReport {
  const empty: FullReport = { site: site ?? 'both', studies: [], conditions: [], maps: [], play: null, problems: [], warnings: [] };
  let configDir: string;
  try {
    configDir = dir ?? defaultConfigDir();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { ...empty, problems: [...error.problems] };
  }
  const report: FullReport = { ...empty };
  if (site !== 'play') {
    const engine = validateConfig(configDir);
    const studies = listStudies(configDir);
    report.problems.push(...engine.problems);
    for (const id of studies) {
      const result = readStudy(configDir, id);
      if (result.ok) report.warnings.push(...result.value.warnings);
      else report.problems.push(...result.problems);
    }
    Object.assign(report, { studies, conditions: engine.conditions, maps: engine.maps });
  }
  if (site !== 'research') {
    const played = readPlay(configDir);
    if (played.ok) {
      const { play, conditions, warnings } = played.value;
      report.play = { rules: play.rules.length, groups: play.solo.presets.length, conditions: [...conditions.keys()] };
      report.warnings.push(...warnings);
    } else if (!played.missing || site === 'play') {
      report.problems.push(...played.problems);
    }
  }
  report.problems = unique(report.problems);
  return report;
}

// ---------------------------------------------------------------- the play site

export interface LoadedPlay {
  file: string;
  play: PlayFile;
  /** The rules' conditions (play/conditions/), with their maps, by id. */
  conditions: Map<string, LoadedCondition>;
  /** Worth a look, but the play site can run. */
  warnings: string[];
}

export type PlayRead = { ok: true; value: LoadedPlay } | { ok: false; problems: string[]; missing: boolean };

/**
 * Reads and checks the play site's files: config/play/play.yaml, its rules' conditions in
 * config/play/conditions/, and the maps (config/maps/) they use. Never throws; `missing` says
 * there is no play.yaml at all.
 */
export function readPlay(configDir = defaultConfigDir()): PlayRead {
  const file = join(configDir, PLAY_FILE);
  const at = (problem: string) => `${PLAY_FILE}: ${problem}`;
  if (!existsSync(file)) return { ok: false, missing: true, problems: [at('there is no such file')] };
  const doc = parseDocument(readFileSync(file, 'utf8'));
  if (doc.errors.length) return { ok: false, missing: false, problems: doc.errors.map((e) => at(`the file is not valid YAML: ${e.message.split('\n')[0]}`)) };
  const data: unknown = doc.toJS() ?? {};
  if (typeof data !== 'object' || Array.isArray(data)) return { ok: false, missing: false, problems: [at('the file must hold a group of fields (name: value lines)')] };
  const parsed = parsePlayFile(data);
  if (!parsed.ok) return { ok: false, missing: false, problems: parsed.problems.map(at) };
  const play = parsed.value;

  const problems: string[] = [];
  const conditions = new Map<string, LoadedCondition>();
  play.rules.forEach((rule, i) => {
    if (conditions.has(rule.condition)) return;
    const read = readPlayCondition(configDir, rule.condition);
    if (read.ok) conditions.set(rule.condition, read.value);
    else problems.push(at(`rules[${i + 1}].condition: the condition "${rule.condition}" cannot be used:`), ...read.problems);
  });
  if (problems.length) return { ok: false, missing: false, problems };
  const report = checkPlay(play, conditions);
  if (report.problems.length) return { ok: false, missing: false, problems: report.problems.map(at) };
  return { ok: true, value: { file, play, conditions, warnings: report.warnings.map(at) } };
}

/** Loads the play site's files. Throws a ConfigError in plain words. */
export function loadPlay(configDir = defaultConfigDir()): LoadedPlay {
  const read = readPlay(configDir);
  if (!read.ok) throw new ConfigError(read.problems);
  return read.value;
}

/** A condition of the play site (config/play/conditions/<id>.yaml) with its map from config/maps/. */
function readPlayCondition(configDir: string, id: string): Read<LoadedCondition> {
  const shown = `${PLAY_FOLDER}/conditions/${id}.yaml`;
  const file = join(configDir, PLAY_FOLDER, 'conditions', `${id}.yaml`);
  if (!existsSync(file)) return { ok: false, problems: [`${shown}: there is no such file`] };
  const doc = parseDocument(readFileSync(file, 'utf8'));
  if (doc.errors.length) return { ok: false, problems: doc.errors.map((e) => `${shown}: the file is not valid YAML: ${e.message.split('\n')[0]}`) };
  const data: unknown = doc.toJS() ?? {};
  if (typeof data !== 'object' || Array.isArray(data)) return { ok: false, problems: [`${shown}: the file must hold a group of settings (name: value lines)`] };
  const named = data as Record<string, unknown>;
  if (named.id !== undefined && named.id !== id) return { ok: false, problems: [`${shown}: id is "${String(named.id)}" but the file is called ${id}.yaml; they must match`] };
  const checked = checkSettings({ ...named, id });
  if (!checked.ok) return { ok: false, problems: checked.problems.map((p) => `${shown}: ${p}`) };
  const settings = checked.value;
  if (!existsSync(join(configDir, 'maps', `${settings.map}.yaml`))) {
    return { ok: false, problems: [`${shown}: map: there is no map "${settings.map}" (looked for maps/${settings.map}.yaml)`] };
  }
  let map;
  try {
    map = loadMap(settings.map, configDir);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { ok: false, problems: [...error.problems] };
  }
  const mismatch = checkReferences(settings, map);
  if (mismatch.length) return { ok: false, problems: mismatch.map((p) => `${shown}: ${p}`) };
  return { ok: true, value: { id, file, settings, map } };
}

/** Reads a file in config/content/ by the path a study file gives (content/<name>.md). */
export function readContent(path: string, configDir = defaultConfigDir()): string {
  return readFileSync(join(configDir, path), 'utf8');
}

// ---------------------------------------------------------------- internals

type Read<T> = { ok: true; value: T } | { ok: false; problems: string[] };

function readStudy(configDir: string, id: string): Read<LoadedStudy> {
  const shown = `studies/${id}.yaml`;
  const at = (problem: string) => `${shown}: ${problem}`;
  const file = join(configDir, 'studies', `${id}.yaml`);
  if (!existsSync(file)) return { ok: false, problems: [at('there is no such file')] };

  const doc = parseDocument(readFileSync(file, 'utf8'));
  if (doc.errors.length) return { ok: false, problems: doc.errors.map((e) => at(`the file is not valid YAML: ${e.message.split('\n')[0]}`)) };
  const data: unknown = doc.toJS() ?? {};
  if (typeof data !== 'object' || Array.isArray(data)) return { ok: false, problems: [at('the file must hold a group of fields (name: value lines)')] };
  const named = data as Record<string, unknown>;
  if (named.id !== undefined && named.id !== id) {
    return { ok: false, problems: [at(`id is "${String(named.id)}" but the file is called ${id}.yaml; they must match`)] };
  }
  if (id === PLAY_STUDY_ID) return { ok: false, problems: [at(`id: ${PLAY_STUDY_ID} is the play site's own name; give the study another id`)] };
  const platform = named.platform as { kind?: unknown } | undefined;
  if (platform && typeof platform === 'object' && platform.kind === 'play') {
    return { ok: false, problems: [at("platform.kind: play is the play site's own; a study file uses prolific, sona, generic or lab")] };
  }
  const checked = checkStudy({ ...named, id });
  if (!checked.ok) return { ok: false, problems: checked.problems.map(at) };
  const study = checked.value;

  const problems: string[] = [];
  const warnings: string[] = [];
  const conditions = new Map<string, LoadedCondition>();
  study.conditions.list.forEach((conditionId, i) => {
    if (!existsSync(join(configDir, 'conditions', `${conditionId}.yaml`))) {
      problems.push(at(`conditions.list[${i + 1}]: there is no condition "${conditionId}" (looked for conditions/${conditionId}.yaml)`));
      return;
    }
    try {
      conditions.set(conditionId, loadCondition(conditionId, configDir));
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      problems.push(at(`conditions.list[${i + 1}]: the condition "${conditionId}" is not valid:`), ...error.problems);
    }
  });

  let consent: string | null = null;
  if (study.consent !== null) {
    const path = join(configDir, study.consent);
    if (!existsSync(path)) problems.push(at(`consent: there is no file ${study.consent}`));
    else {
      consent = readContent(study.consent, configDir);
      if (!consent.trim()) problems.push(at(`consent: ${study.consent} is empty`));
      else if (consent.includes(PLACEHOLDER_MARKER)) {
        warnings.push(at(`consent: ${study.consent} is a placeholder; replace it with the ethics-approved text before the study runs`));
      }
    }
  }

  warnings.push(...exampleValueWarnings(study).map(at));
  if (problems.length === 0) {
    const report = checkStudyConditions(study, conditions);
    problems.push(...report.problems.map(at));
    warnings.push(...report.warnings.map(at));
  }
  if (problems.length) return { ok: false, problems };
  return { ok: true, value: { id, file, study, conditions, consent, warnings } };
}

function unique(lines: readonly string[]): string[] {
  return [...new Set(lines)];
}
