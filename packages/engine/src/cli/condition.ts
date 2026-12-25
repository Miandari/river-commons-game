// The --condition and --set arguments: a condition file, changed setting by setting, validated
// with its map exactly as the server would.
import { existsSync, readFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { parse, parseDocument } from 'yaml';
import type { MapDef } from '../map/index.js';
import { defaultConfigDir, listConditions, loadMap } from '../node.js';
import { checkReferences } from '../references.js';
import { checkSettings, withSetting, type Settings } from '../settings/index.js';
import { listOr } from '../util/words.js';
import { UsageError } from './args.js';

export interface SimCondition {
  id: string;
  /** The file it came from. */
  file: string;
  settings: Settings;
  map: MapDef;
}

/**
 * Loads a condition by id (config/conditions/<id>.yaml) or from a YAML file, applies the
 * `path=value` overrides in order (values are read as YAML: 1, true, [1, 2], { mode: always }),
 * and validates the result with its map. Problems are thrown as one UsageError in plain words.
 */
export function loadSimCondition(
  ref: string,
  sets: readonly string[] = [],
  cwd = process.cwd(),
  configDir = defaultConfigDir(),
): SimCondition {
  const isFile = /\.ya?ml$/.test(ref) || ref.includes('/');
  const file = isFile ? resolve(cwd, ref) : join(configDir, 'conditions', `${ref}.yaml`);
  if (!existsSync(file)) {
    throw new UsageError(
      isFile
        ? `--condition: there is no file ${file}.`
        : `--condition: there is no condition "${ref}". Known conditions are ${listOr(listConditions(configDir))}.`,
    );
  }
  const shown = isFile ? file : `conditions/${ref}.yaml`;
  let raw = readConditionFile(file, shown);
  for (const set of sets) raw = applySet(raw, set);

  const subject = sets.length ? `${shown} with the --set changes` : shown;
  const checked = checkSettings(raw);
  if (!checked.ok) throw new UsageError(problemsText(subject, checked.problems));
  const settings = checked.value;
  const map = loadMap(settings.map, configDir);
  const mismatch = checkReferences(settings, map);
  if (mismatch.length) throw new UsageError(problemsText(subject, mismatch));
  return { id: settings.id, file, settings, map };
}

function readConditionFile(file: string, shown: string): Record<string, unknown> {
  const doc = parseDocument(readFileSync(file, 'utf8'));
  if (doc.errors.length) throw new UsageError(`${shown}: the file is not valid YAML: ${doc.errors[0]!.message.split('\n')[0]}`);
  const data: unknown = doc.toJS() ?? {};
  if (typeof data !== 'object' || Array.isArray(data)) throw new UsageError(`${shown}: the file must hold a group of settings (name: value lines).`);
  return { id: basename(file, extname(file)), ...(data as Record<string, unknown>) };
}

function applySet(raw: Record<string, unknown>, set: string): Record<string, unknown> {
  const eq = set.indexOf('=');
  const path = set.slice(0, eq).trim();
  if (eq < 0 || !path) throw new UsageError(`--set needs a setting and a value, such as --set trash.interval.min=1, but it is "${set}".`);
  const text = set.slice(eq + 1).trim();
  let value: unknown;
  try {
    value = parse(text);
  } catch {
    throw new UsageError(`--set ${path}: the value "${text}" is not valid YAML.`);
  }
  return withSetting(raw, path, value);
}

function problemsText(subject: string, problems: readonly string[]): string {
  return `${subject} is not valid:\n${problems.map((p) => `  - ${p}`).join('\n')}`;
}
