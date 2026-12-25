// Link templates such as "https://example.org/done?pid={id}&outcome={outcome}".
import { listAnd } from './text.js';

const PLACEHOLDER = /\{([A-Za-z_]+)\}/g;

/** The placeholder names a template uses, in order of first use. */
export function placeholders(template: string): string[] {
  return [...new Set([...template.matchAll(PLACEHOLDER)].map((m) => m[1]!))];
}

/** Fills every {name} with its value, URL-encoded. Throws if the template names a value not given. */
export function fillTemplate(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(PLACEHOLDER, (_, name: string) => {
    const value = values[name];
    if (value === undefined) throw new Error(`The link template needs {${name}}, but no value was given for it.`);
    return encodeURIComponent(value);
  });
}

/**
 * Problems with a link template, in plain words: unknown placeholders, missing required ones, and
 * whether the filled link is a web address (https, or http on this computer for testing).
 */
export function templateProblems(template: string, allowed: readonly string[], required: readonly string[] = []): string[] {
  const used = placeholders(template);
  const problems: string[] = [];
  const unknown = used.filter((name) => !allowed.includes(name));
  if (unknown.length) {
    problems.push(`uses ${listAnd(unknown.map((n) => `{${n}}`))}, which ${unknown.length === 1 ? 'is' : 'are'} not known here; it may use ${listAnd(allowed.map((n) => `{${n}}`))}`);
  }
  const missing = required.filter((name) => !used.includes(name));
  if (missing.length) problems.push(`must include ${listAnd(missing.map((n) => `{${n}}`))}`);
  const sample = template.replace(PLACEHOLDER, 'x');
  if (!isWebAddress(sample)) problems.push('must be a full web address that starts with https://');
  if (/[{}]/.test(sample)) problems.push('has a { or } that is not part of a {name} placeholder');
  return problems;
}

function isWebAddress(text: string): boolean {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return false;
  }
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
}
