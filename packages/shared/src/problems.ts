// Study-file problems in plain words, written by the engine's formatter: the same style as
// condition errors, with "field" for one entry of a study file.
import { describeIssues as describe } from '@river/engine';
import type { z } from 'zod';

export function describeIssues(issues: readonly z.core.$ZodIssue[], schema: z.ZodType): string[] {
  return describe(issues, schema, { noun: 'field' });
}
