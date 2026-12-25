// Node-only: loading and validating study files (config/studies/*.yaml) with their conditions and
// content. Everything else in @river/shared is browser-safe; keep node: imports in this file.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { ConfigError, defaultConfigDir, loadCondition, validateConfig, type LoadedCondition } from '@river/engine/node';
import { parseDocument } from 'yaml';
import { checkStudyConditions } from './study/conditions.js';
import { exampleValueWarnings } from './study/examples.js';
import { checkStudy, type Study } from './study/schema.js';

export { ConfigError, defaultConfigDir };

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
  studies: string[];
  conditions: string[];
  maps: string[];
  /** The server must not start while there are any. */
  problems: string[];
  warnings: string[];
}

/** Validates every map, condition and study file. Never throws. */
export function validateAll(dir?: string): FullReport {
  let configDir: string;
  try {
    configDir = dir ?? defaultConfigDir();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { studies: [], conditions: [], maps: [], problems: [...error.problems], warnings: [] };
  }
  const engine = validateConfig(configDir);
  const studies = listStudies(configDir);
  const problems = [...engine.problems];
  const warnings: string[] = [];
  for (const id of studies) {
    const result = readStudy(configDir, id);
    if (result.ok) warnings.push(...result.value.warnings);
    else problems.push(...result.problems);
  }
  return { studies, conditions: engine.conditions, maps: engine.maps, problems: unique(problems), warnings };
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
