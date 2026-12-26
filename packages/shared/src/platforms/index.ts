// The platform registry. To add a platform, write an adapter (see types.ts) and list it here;
// its schema joins the study file's `platform:` block automatically.
import type { DeepReadonly } from '@river/engine';
import { z } from 'zod';
import type { CodeOutcome } from '../steps.js';
import { generic } from './generic.js';
import { lab } from './lab.js';
import { play } from './play.js';
import { prolific } from './prolific.js';
import { sona } from './sona.js';
import type { Destination, IdSource, IdsResult, ParticipantIds, PlatformAdapter, PlatformWords } from './types.js';

export type { Destination, IdError, IdProblem, IdSource, IdsResult, ParticipantIds, PlatformAdapter, PlatformWords } from './types.js';
export { PROLIFIC_COMPLETE_URL, PROLIFIC_PARAMS } from './prolific.js';

const ADAPTERS = [prolific, sona, generic, lab, play] as const;

/** A study file's `platform:` block. */
export const PlatformSchema = z.discriminatedUnion('kind', [prolific.schema, sona.schema, generic.schema, lab.schema]);
/** A study's platform: a study file's, or `play`, the play site's built-in study's own (playStudy), which no file may name. */
export type PlatformConfig = DeepReadonly<z.output<typeof PlatformSchema>> | DeepReadonly<z.output<typeof play.schema>>;
export type PlatformKind = PlatformConfig['kind'];
export const PLATFORM_KINDS: readonly PlatformKind[] = ADAPTERS.map((a) => a.kind);

/** The adapter for a platform block. Typed loosely on purpose: callers pass the matching config. */
export function adapterFor(platform: PlatformConfig): PlatformAdapter<PlatformConfig> {
  const adapter = ADAPTERS.find((a) => a.kind === platform.kind);
  if (!adapter) throw new Error(`There is no platform adapter for "${platform.kind}".`);
  return adapter as unknown as PlatformAdapter<PlatformConfig>;
}

/** Reads the participant's ids from the study link's query string (with or without the leading ?). */
export function readParticipantIds(platform: PlatformConfig, query: string | URLSearchParams): IdsResult {
  const params = typeof query === 'string' ? new URLSearchParams(query) : query;
  return adapterFor(platform).readIds(platform, params);
}

/** Where a participant goes for an outcome, and the code to show. */
export function platformDestination(platform: PlatformConfig, outcome: CodeOutcome, ids: ParticipantIds): Destination {
  return adapterFor(platform).destination(platform, outcome, ids);
}

export function platformWords(platform: PlatformConfig, outcome: CodeOutcome, destination: Destination): PlatformWords {
  return adapterFor(platform).words(platform, outcome, destination);
}

/** What the browser needs to know about the platform: no codes, no templates. */
export interface PublicPlatform {
  kind: PlatformKind;
  name: string | null;
  idSource: IdSource;
  /** The link parameters the start screen reads or, in a lab, fills in. The participant id first. */
  idParams: string[];
  /** The label of the typed id field (lab only). */
  idLabel: string | null;
}

export function publicPlatform(platform: PlatformConfig): PublicPlatform {
  const adapter = adapterFor(platform);
  return {
    kind: platform.kind,
    name: adapter.displayName(platform),
    idSource: adapter.idSource,
    idParams: adapter.idParams(platform),
    idLabel: platform.kind === 'lab' ? platform.idLabel : null,
  };
}
