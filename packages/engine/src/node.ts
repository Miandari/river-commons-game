// Node-only: loading and validating condition and map files from the config directory, and the
// engine's code version. Everything else in the engine is browser-safe; keep node: imports here.
//
// Nothing here may trust where this file sits at run time: in the production bundle (esbuild)
// import.meta.url is the bundle's folder, not the engine source. So the config directory comes
// from CONFIG_DIR (or an argument), and a bundle gets the version fixed at build time.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDocument } from 'yaml';
import { checkMap, type MapDef } from './map/index.js';
import { checkReferences } from './references.js';
import { checkSettings, type Settings } from './settings/index.js';

export interface EngineVersion {
  /** The engine package version. */
  version: string;
  /** The first 16 hex digits of a SHA-256 over the engine's source files. */
  sourceHash: string;
}

/** Set by engineVersionDefine() in a bundle, which has no engine source to hash at run time. */
declare const __RIVER_ENGINE_VERSION__: EngineVersion | undefined;

/** The engine's src/ folder when this file runs from the source (tsx, Vitest), else null (a bundle). */
const SOURCE_DIR: string | null = (() => {
  const here = dirname(fileURLToPath(import.meta.url));
  const pkg = join(here, '..', 'package.json');
  if (!existsSync(join(here, 'node.ts')) || !existsSync(pkg)) return null;
  return (JSON.parse(readFileSync(pkg, 'utf8')) as { name?: string }).name === '@river/engine' ? here : null;
})();

/**
 * Where the config files are: the CONFIG_DIR environment variable, or else, when running from the
 * source, the repository's config/ folder. Throws a ConfigError when neither applies (a bundle
 * started without CONFIG_DIR), rather than guessing a folder.
 */
export function defaultConfigDir(): string {
  const fromEnv = process.env.CONFIG_DIR;
  if (fromEnv) return resolve(fromEnv);
  if (SOURCE_DIR) return join(SOURCE_DIR, '..', '..', '..', 'config');
  throw new ConfigError([
    'there is no config directory: set CONFIG_DIR to the folder that holds conditions/, maps/ and studies/',
  ]);
}

export interface LoadedCondition {
  id: string;
  file: string;
  settings: Settings;
  map: MapDef;
}

/** Thrown when config files do not validate; `problems` holds one plain line per problem. */
export class ConfigError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`The config files are not valid:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'ConfigError';
  }
}

export function listConditions(configDir = defaultConfigDir()): string[] {
  return listYaml(join(configDir, 'conditions'));
}

export function listMaps(configDir = defaultConfigDir()): string[] {
  return listYaml(join(configDir, 'maps'));
}

/** Loads one map by id (config/maps/<id>.yaml). Throws a ConfigError in plain words. */
export function loadMap(id: string, configDir = defaultConfigDir()): MapDef {
  const result = readMap(configDir, id);
  if (!result.ok) throw new ConfigError(result.problems);
  return result.value;
}

/** Loads one condition by id with its map, both validated. Throws a ConfigError in plain words. */
export function loadCondition(id: string, configDir = defaultConfigDir()): LoadedCondition {
  const result = readCondition(configDir, id);
  if (!result.ok) throw new ConfigError(result.problems);
  return result.value;
}

/** Loads every condition (with its map). Throws one ConfigError listing every problem found. */
export function loadAllConditions(configDir = defaultConfigDir()): Map<string, LoadedCondition> {
  const report = validateConfig(configDir);
  if (report.problems.length) throw new ConfigError(report.problems);
  return new Map(listConditions(configDir).map((id) => [id, loadCondition(id, configDir)]));
}

export interface ConfigReport {
  conditions: string[];
  maps: string[];
  problems: string[];
}

/** Validates every map and condition file. Never throws. */
export function validateConfig(dir?: string): ConfigReport {
  let configDir: string;
  try {
    configDir = dir ?? defaultConfigDir();
  } catch (error) {
    if (error instanceof ConfigError) return { conditions: [], maps: [], problems: [...error.problems] };
    throw error;
  }
  const problems: string[] = [];
  if (!existsSync(configDir)) problems.push(`${configDir}: there is no config directory here`);
  const maps = listMaps(configDir);
  const conditions = listConditions(configDir);
  const results = [...maps.map((id) => readMap(configDir, id)), ...conditions.map((id) => readCondition(configDir, id))];
  for (const result of results) {
    // A broken map is reported once, even when several conditions use it.
    if (!result.ok) for (const p of result.problems) if (!problems.includes(p)) problems.push(p);
  }
  return { conditions, maps, problems };
}

let sourceVersion: EngineVersion | undefined;

/**
 * The engine's code version, saved with every game (SPEC 12): the package version plus a hash of
 * the engine source. From the source it is computed (once per process); a bundle carries the value
 * engineVersionDefine() gave at build time, and throws if it was built without it.
 */
export function engineVersion(): EngineVersion {
  if (typeof __RIVER_ENGINE_VERSION__ !== 'undefined') return __RIVER_ENGINE_VERSION__;
  if (!SOURCE_DIR) {
    throw new Error(
      'The engine version is unknown: this bundle was built without engineVersionDefine(). ' +
        'Pass `define: engineVersionDefine()` to esbuild (see docs/ENGINE.md).',
    );
  }
  sourceVersion ??= hashSource(SOURCE_DIR);
  return sourceVersion;
}

/**
 * For esbuild's `define` option when bundling the server: fixes engineVersion() to the version of
 * the source being bundled. Call it from the build script, which runs from the source.
 */
export function engineVersionDefine(): Record<string, string> {
  return { __RIVER_ENGINE_VERSION__: JSON.stringify(engineVersion()) };
}

function hashSource(srcDir: string): EngineVersion {
  const pkg = JSON.parse(readFileSync(join(srcDir, '..', 'package.json'), 'utf8')) as { version: string };
  const hash = createHash('sha256');
  for (const file of sourceFiles(srcDir)) {
    hash.update(relative(srcDir, file));
    hash.update(readFileSync(file));
  }
  return { version: pkg.version, sourceHash: hash.digest('hex').slice(0, 16) };
}

// ---------------------------------------------------------------- internals

type Read<T> = { ok: true; value: T } | { ok: false; problems: string[] };

function listYaml(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.yaml'))
    .map((f) => basename(f, '.yaml'))
    .sort();
}

function readYaml(configDir: string, folder: string, id: string): Read<Record<string, unknown>> {
  const file = join(configDir, folder, `${id}.yaml`);
  const shown = `${folder}/${id}.yaml`;
  if (!existsSync(file)) return { ok: false, problems: [`${shown}: there is no such file`] };
  const doc = parseDocument(readFileSync(file, 'utf8'));
  if (doc.errors.length) {
    return { ok: false, problems: doc.errors.map((e) => `${shown}: the file is not valid YAML: ${e.message.split('\n')[0]}`) };
  }
  const data: unknown = doc.toJS() ?? {};
  if (typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, problems: [`${shown}: the file must hold a group of settings (name: value lines)`] };
  }
  const named = data as Record<string, unknown>;
  if (named.id !== undefined && named.id !== id) {
    return { ok: false, problems: [`${shown}: id is "${String(named.id)}" but the file is called ${id}.yaml; they must match`] };
  }
  return { ok: true, value: { ...named, id } };
}

function readMap(configDir: string, id: string): Read<MapDef> {
  const raw = readYaml(configDir, 'maps', id);
  if (!raw.ok) return raw;
  const checked = checkMap(raw.value);
  if (!checked.ok) return { ok: false, problems: checked.problems.map((p) => `maps/${id}.yaml: ${p}`) };
  return checked;
}

function readCondition(configDir: string, id: string): Read<LoadedCondition> {
  const shown = `conditions/${id}.yaml`;
  const raw = readYaml(configDir, 'conditions', id);
  if (!raw.ok) return raw;
  const checked = checkSettings(raw.value);
  if (!checked.ok) return { ok: false, problems: checked.problems.map((p) => `${shown}: ${p}`) };
  const settings = checked.value;
  const map = readMap(configDir, settings.map);
  if (!map.ok) {
    const missing = !existsSync(join(configDir, 'maps', `${settings.map}.yaml`));
    if (missing) return { ok: false, problems: [`${shown}: map: there is no map "${settings.map}" (looked for maps/${settings.map}.yaml)`] };
    return map;
  }
  const mismatch = checkReferences(settings, map.value);
  if (mismatch.length) return { ok: false, problems: mismatch.map((p) => `${shown}: ${p}`) };
  return { ok: true, value: { id, file: join(configDir, 'conditions', `${id}.yaml`), settings, map: map.value } };
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return sourceFiles(path);
      return name.endsWith('.ts') ? [path] : [];
    });
}
