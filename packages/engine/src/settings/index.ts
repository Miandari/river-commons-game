import { canonicalJson, deepFreeze, type DeepReadonly } from '../util/canonical.js';
import { sha256Hex } from '../util/sha256.js';
import { describeIssues, ValidationError } from './problems.js';
import { SettingsSchema, type MutableSettings, type SettingsInput } from './schema.js';

/** The fully expanded, validated and frozen settings of one condition. */
export type Settings = DeepReadonly<MutableSettings>;
export type { SettingsInput, BotSeatSettings, GrowthRule } from './schema.js';
export { SettingsSchema, BotSeatSchema, BotParamsSchema, BOT_WAIT_STYLES, type BotWaitStyle } from './schema.js';

export type Checked<T> = { ok: true; value: T } | { ok: false; problems: string[] };

/** Validates a partial condition and fills in every default. Never throws. */
export function checkSettings(partial: unknown): Checked<Settings> {
  const result = SettingsSchema.safeParse(partial ?? {}, { reportInput: true });
  if (!result.success) return { ok: false, problems: describeIssues(result.error.issues, SettingsSchema) };
  return { ok: true, value: deepFreeze(result.data) };
}

/**
 * Validates a partial condition (what a condition file lists) and returns the full settings,
 * deep-merged over the defaults and frozen. Throws a ValidationError in plain words.
 */
export function expandSettings(partial: DeepReadonly<SettingsInput> = {}): Settings {
  const checked = checkSettings(partial);
  if (!checked.ok) {
    const id = (partial as { id?: unknown } | null)?.id;
    throw new ValidationError(typeof id === 'string' ? `Condition "${id}"` : 'The settings', checked.problems);
  }
  return checked.value;
}

/** The default settings: the 2023 game plus the 2024 starvation rule. */
export const DEFAULT_SETTINGS: Settings = expandSettings({});

/** A stable hash of the expanded settings (SHA-256 over canonical JSON, hex). */
export function settingsHash(settings: Settings): string {
  return sha256Hex(canonicalJson(settings));
}

/**
 * Returns a copy of a partial condition with one setting changed, by dotted path
 * (for command-line overrides such as trash.interval.min=1). Validate the result with expandSettings.
 */
export function withSetting(partial: Record<string, unknown>, path: string, value: unknown): Record<string, unknown> {
  const keys = path.split('.');
  const copy = structuredClone(partial);
  let node: Record<string, unknown> = copy;
  keys.slice(0, -1).forEach((key) => {
    const next = node[key];
    if (next === null || typeof next !== 'object' || Array.isArray(next)) node[key] = {};
    node = node[key] as Record<string, unknown>;
  });
  node[keys[keys.length - 1]!] = value;
  return copy;
}
