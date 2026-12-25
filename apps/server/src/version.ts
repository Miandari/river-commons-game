// The code version saved with every game (SPEC 12): the engine's package version and a hash of
// its source, fixed at build time in the production bundle (see scripts/build.mjs).
import { engineVersion } from '@river/engine/node';

/** For example "0.1.0+3f9a0c1d2e4b5a69". */
export function codeVersion(): string {
  const { version, sourceHash } = engineVersion();
  return `${version}+${sourceHash}`;
}
