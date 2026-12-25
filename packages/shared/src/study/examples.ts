// Values copied from the example study files that a real study must replace: links to example
// hosts (nobody can be sent there) and the example completion codes (Prolific would not know them).
import type { Study } from './schema.js';

/** The completion codes in the shipped example study files (config/studies/pilot-*.yaml). */
export const EXAMPLE_CODES: readonly string[] = ['C1RIVER', 'C2NOGRP', 'C3DROP', 'C4QUIZ', 'C5DECL'];

/** example.com, example.org, example.sona-systems.com, anything.example: hosts kept for examples. */
export function isExampleHost(url: string): boolean {
  let host: string;
  try {
    host = new URL(url.replace(/\{[a-z_]+\}/g, 'x')).hostname.toLowerCase();
  } catch {
    return false;
  }
  const labels = host.split('.');
  return labels.includes('example');
}

/** Warnings, without the file name, for the example values a study still holds. */
export function exampleValueWarnings(study: Study): string[] {
  const warnings: string[] = [];
  const links: Array<[string, string | null]> = [['after.redirect', study.after.redirect]];
  const platform = study.platform;
  if (platform.kind === 'sona') links.push(['platform.creditUrl', platform.creditUrl]);
  if (platform.kind === 'generic') links.push(['platform.redirect', platform.redirect]);
  for (const [field, url] of links) {
    if (url !== null && isExampleHost(url)) {
      warnings.push(`${field}: ${url} is an example address, so nobody can be sent there; put in the real link before the study runs`);
    }
  }
  if (platform.kind === 'prolific') {
    const codes = Object.values(platform.completion).map((c) => c.code);
    const copied = codes.filter((code) => EXAMPLE_CODES.includes(code));
    if (copied.length) {
      warnings.push(
        `platform.completion: ${copied.join(', ')} ${copied.length === 1 ? 'is a code' : 'are codes'} from the example study files. ` +
          'If this is a real study, use the codes from its Prolific study page',
      );
    }
  }
  return warnings;
}
