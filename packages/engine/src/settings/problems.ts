// Turns zod issues into short lines in plain words that name the field and say what is allowed.
// Used for condition and map files here, and for study files in @river/shared.
import type { z } from 'zod';
import { closestMatch, describeValue, listOr } from '../util/words.js';

type Issue = z.core.$ZodIssue;

const EXPECTED: Record<string, string> = {
  number: 'a number',
  int: 'a whole number',
  boolean: 'true or false',
  string: 'text',
  array: 'a list',
  tuple: 'a list',
  null: 'empty',
};

/** The error thrown when a settings or map file does not validate. */
export class ValidationError extends Error {
  constructor(
    readonly subject: string,
    readonly problems: readonly string[],
  ) {
    super(`${subject} is not valid:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'ValidationError';
  }
}

export interface DescribeOptions {
  /** What one named entry is called in the file: 'setting' (conditions, maps) or 'field' (studies). */
  noun?: string;
}

/** 'bots.seats[1].policy' (list entries counted from 1, as a person would). */
export function formatPath(path: readonly PropertyKey[]): string {
  let out = '';
  for (const key of path) {
    if (typeof key === 'number') out += `[${key + 1}]`;
    else out += out ? `.${String(key)}` : String(key);
  }
  return out;
}

/** One plain line per problem. Parse with `{ reportInput: true }` so the lines can quote the value. */
export function describeIssues(issues: readonly Issue[], schema: z.ZodType, options: DescribeOptions = {}): string[] {
  const noun = options.noun ?? 'setting';
  return issues.flatMap((issue) => describeIssue(issue, schema, noun));
}

function describeIssue(issue: Issue, schema: z.ZodType, noun: string): string[] {
  const where = formatPath(issue.path);
  const at = (text: string) => (where ? `${where}: ${text}` : text);
  const butItIs = issue.input === undefined ? '' : `, but it is ${describeValue(issue.input, noun)}`;
  const expected = (type: string) => EXPECTED[type] ?? (type === 'object' || type === 'record' ? `a group of ${noun}s` : type);

  switch (issue.code) {
    case 'invalid_type':
      if (issue.input === undefined) return [at(`is missing; it must be ${expected(issue.expected)}`)];
      return [at(`must be ${expected(issue.expected)}${butItIs}`)];
    case 'too_small':
      return [at(`${tooSmall(issue)}${issue.origin === 'array' ? '' : butItIs}`)];
    case 'too_big':
      return [at(`${tooBig(issue)}${issue.origin === 'array' ? '' : butItIs}`)];
    case 'not_multiple_of':
      return [at(`must be a multiple of ${issue.divisor}${butItIs}`)];
    case 'invalid_value':
      return [at(`must be ${issue.values.length === 1 ? String(issue.values[0]) : `one of ${listOr(issue.values)}`}${butItIs}`)];
    case 'invalid_union': {
      // A discriminated union reports at the discriminator's own path, so `where` already names it.
      if ('options' in issue && issue.discriminator && issue.options) {
        const given = (issue.input as Record<string, unknown> | undefined)?.[issue.discriminator];
        const choices = `one of ${listOr(issue.options)}`;
        if (given === undefined) return [at(`is missing; say which one you mean: ${choices}`)];
        return [at(`must be ${choices}, but it is ${describeValue(given, noun)}`)];
      }
      return [at(`does not match any allowed form${butItIs}`)];
    }
    case 'unrecognized_keys': {
      const { known, otherModes } = keysAt(schema, issue.path, issue.input);
      return issue.keys.map((key) => {
        const name = where ? `${where}.${key}` : key;
        const mode = otherModes.get(key);
        if (mode) return `${name}: ${mode}`;
        const guess = closestMatch(key, known);
        const hint = guess ? ` Did you mean "${guess}"?` : known.length ? ` Known ${noun}s here: ${known.join(', ')}.` : '';
        return `${name}: is not a known ${noun}.${hint}`;
      });
    }
    case 'invalid_key':
      return [at(issue.message)];
    case 'invalid_format':
      return [at(`${issue.message}${butItIs}`)];
    default:
      return [at(issue.message)];
  }
}

function tooSmall(issue: z.core.$ZodIssueTooSmall): string {
  const min = Number(issue.minimum);
  if (issue.origin === 'array') return issue.exact ? `must list exactly ${min} entries` : `must list at least ${min} ${min === 1 ? 'entry' : 'entries'}`;
  if (issue.origin === 'string') return min === 1 ? 'must not be empty' : `must be at least ${min} characters long`;
  return issue.inclusive ? `must be ${min} or more` : `must be more than ${min}`;
}

function tooBig(issue: z.core.$ZodIssueTooBig): string {
  const max = Number(issue.maximum);
  if (issue.origin === 'array') return issue.exact ? `must list exactly ${max} entries` : `must list at most ${max} entries`;
  if (issue.origin === 'string') return `must be at most ${max} characters long`;
  return issue.inclusive ? `must be ${max} or less` : `must be less than ${max}`;
}

// ---------------------------------------------------------------- the schema's own names

interface SchemaNode {
  _zod: {
    def: {
      shape?: Record<string, SchemaNode>;
      innerType?: SchemaNode;
      in?: SchemaNode;
      out?: SchemaNode;
      options?: SchemaNode[];
      discriminator?: string;
      values?: unknown[];
      element?: SchemaNode;
      keyType?: SchemaNode;
      valueType?: SchemaNode;
      items?: SchemaNode[];
      /** An enum's values, by name. */
      entries?: Record<string, unknown>;
    };
  };
}

interface Keys {
  /** The names allowed here, for "did you mean" hints. */
  known: string[];
  /** Names that belong to another mode of a rule with modes, with the words that say so. */
  otherModes: Map<string, string>;
}

/**
 * The names a schema allows at a path for this input. Under a rule with modes (a discriminated
 * union), only the chosen mode's names count, and a name of another mode is pointed out as such.
 */
function keysAt(schema: z.ZodType, path: readonly PropertyKey[], input: unknown): Keys {
  let nodes: SchemaNode[] = [schema as unknown as SchemaNode];
  for (const key of path) nodes = nodes.flatMap((node) => children(node, key));
  const known = new Set<string>();
  const otherModes = new Map<string, string>();
  for (const node of nodes.flatMap(unwrapWrappers)) {
    const { options, discriminator } = node._zod.def;
    const given = discriminator ? (input as Record<string, unknown> | undefined)?.[discriminator] : undefined;
    if (!options || !discriminator || given === undefined) {
      unwrap(node).flatMap(fieldNames).forEach((name) => known.add(name));
      continue;
    }
    for (const option of options.flatMap(unwrapWrappers)) {
      const tags = option._zod.def.shape?.[discriminator]?._zod.def.values ?? [];
      const names = fieldNames(option);
      if (tags.includes(given)) names.forEach((name) => known.add(name));
      else for (const name of names) if (!otherModes.has(name)) otherModes.set(name, `belongs to ${discriminator} ${String(tags[0])}, but ${discriminator} is ${String(given)}`);
    }
  }
  for (const name of known) otherModes.delete(name);
  return { known: [...known], otherModes };
}

/** An object's fields, or the keys a record keyed by an enum allows. */
function fieldNames(node: SchemaNode): string[] {
  const def = node._zod.def;
  if (def.shape) return Object.keys(def.shape);
  return def.keyType ? unwrap(def.keyType).flatMap((k) => Object.keys(k._zod.def.entries ?? {})) : [];
}

/** Through defaults, optionals and pipes (preprocess, transform), but not into union options. */
function unwrapWrappers(node: SchemaNode): SchemaNode[] {
  const def = node._zod.def;
  if (def.innerType) return unwrapWrappers(def.innerType);
  if (def.in && def.out) return [...unwrapWrappers(def.in), ...unwrapWrappers(def.out)];
  return [node];
}

/** Through wrappers and into every union option. */
function unwrap(node: SchemaNode): SchemaNode[] {
  return unwrapWrappers(node).flatMap((n) => (n._zod.def.options ? n._zod.def.options.flatMap(unwrap) : [n]));
}

function children(node: SchemaNode, key: PropertyKey): SchemaNode[] {
  return unwrap(node).flatMap((n) => {
    const def = n._zod.def;
    if (typeof key === 'number') return def.element ? [def.element] : def.items?.[key] ? [def.items[key]] : [];
    if (def.valueType) return [def.valueType];
    const child = def.shape?.[String(key)];
    return child ? [child] : [];
  });
}
