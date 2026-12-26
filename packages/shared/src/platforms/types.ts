// The platform adapter interface. A platform is where participants come from (Prolific, SONA, a
// lab) and where they go at the end. Adding one means one adapter file and one entry in index.ts.
import type { DeepReadonly } from '@river/engine';
import { z } from 'zod';
import type { CodeOutcome } from '../steps.js';

/** The ids a participant brings. */
export interface ParticipantIds {
  /** The platform's id for this person. With the platform kind, it keys the session. */
  participantId: string;
  /** Any other ids the platform sent, by link parameter (Prolific: STUDY_ID, SESSION_ID). */
  extra: Record<string, string>;
}

export type IdProblem = 'missing' | 'malformed' | 'placeholder' | 'repeated';

export interface IdError {
  problem: IdProblem;
  /** The link parameter that is wrong. */
  param: string;
  /** For the participant: what is wrong and what to do, in plain words. */
  message: string;
  /** For logs and researchers. */
  detail: string;
}

/** Where a participant's ids come from: the study link, a researcher typing them, or nowhere (the play site). */
export type IdSource = 'link' | 'typed' | 'none';

export type IdsResult = { ok: true; ids: ParticipantIds } | { ok: false; errors: IdError[] };

/** Where a participant goes at the end. */
export interface Destination {
  /** The completion code to show, if the platform uses codes. */
  code: string | null;
  /** The address to send the participant to, or null to stay on the done screen. */
  redirect: string | null;
}

/** What the done screen says about the platform: the next thing to do. */
export interface PlatformWords {
  lines: string[];
  /** The label of the button that follows `redirect`, or null for no button. */
  button: string | null;
}

export interface PlatformAdapter<C extends { readonly kind: string } = { readonly kind: string }> {
  readonly kind: C['kind'];
  /** The `platform:` block of a study file for this platform. */
  readonly schema: z.ZodType;
  /** Whether ids come in the study link, are typed by a researcher on the start screen, or there are none (play). */
  readonly idSource: IdSource;
  /** The name participants know the platform by, or null when it has none. */
  displayName(config: C): string | null;
  /** The link parameters ids are read from, the participant id first. */
  idParams(config: C): string[];
  readIds(config: C, params: URLSearchParams): IdsResult;
  destination(config: C, outcome: CodeOutcome, ids: ParticipantIds): Destination;
  words(config: C, outcome: CodeOutcome, destination: Destination): PlatformWords;
}

/** Declares an adapter with its config type taken from its schema. */
export function defineAdapter<S extends z.ZodType<{ kind: string }>>(adapter: PlatformAdapter<DeepReadonly<z.output<S>>> & { schema: S }) {
  return adapter;
}

// ---------------------------------------------------------------- schema pieces

/** A link parameter name, such as PROLIFIC_PID or id. */
export const paramName = () =>
  z.string().regex(/^[A-Za-z0-9_.-]{1,40}$/, 'must be a link parameter name: letters, digits, _, . or -');

/** A regular expression an id must match in full. */
export const idPattern = (fallback: string) =>
  z
    .string()
    .min(1)
    .refine((source) => compiles(source), 'must be a valid regular expression')
    .default(fallback);

function compiles(source: string): boolean {
  try {
    new RegExp(source);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- reading ids

/** Platform placeholders left in a link that was not opened from the platform. */
const PLACEHOLDER = /\{\{%.*%\}\}|%[A-Z_]+%|\{\{.*\}\}/;

export interface IdRule {
  param: string;
  pattern: string;
  /** How the id is called to participants: "Prolific ID". */
  label: string;
  /** What a participant should do when the id is wrong. */
  remedy: string;
}

/** Reads one id from the link, or says plainly why it cannot. Never falls back to a default. */
export function readId(params: URLSearchParams, rule: IdRule): { ok: true; value: string } | { ok: false; error: IdError } {
  const fail = (problem: IdProblem, message: string, detail: string) =>
    ({ ok: false, error: { problem, param: rule.param, message: `${message} ${rule.remedy}`, detail } }) as const;
  const values = [...new Set(params.getAll(rule.param).map((v) => v.trim()))].filter((v) => v !== '');
  if (values.length === 0) return fail('missing', `The ${rule.label} is missing.`, `${rule.param} is missing from the link`);
  if (values.length > 1) {
    return fail('repeated', `The link holds more than one ${rule.label}.`, `${rule.param} appears with ${values.length} different values`);
  }
  const value = values[0]!;
  if (PLACEHOLDER.test(value)) {
    return fail('placeholder', `The link holds a placeholder instead of your ${rule.label}.`, `${rule.param} is the unfilled placeholder "${value}"`);
  }
  if (!new RegExp(`^(?:${rule.pattern})$`).test(value)) {
    return fail('malformed', `The ${rule.label} does not look right.`, `${rule.param} "${value}" does not match ${rule.pattern}`);
  }
  return { ok: true, value };
}

/** Reads several ids; the first is the participant id. Reports every problem at once. */
export function readIdSet(params: URLSearchParams, rules: readonly IdRule[]): IdsResult {
  const errors: IdError[] = [];
  const values: string[] = [];
  for (const rule of rules) {
    const read = readId(params, rule);
    if (read.ok) values.push(read.value);
    else errors.push(read.error);
  }
  if (errors.length) return { ok: false, errors };
  const extra = Object.fromEntries(rules.slice(1).map((rule, i) => [rule.param, values[i + 1]!]));
  return { ok: true, ids: { participantId: values[0]!, extra } };
}
