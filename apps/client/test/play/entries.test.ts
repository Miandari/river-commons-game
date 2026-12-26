// The two pages are built apart (vite.config.ts): the studies' page must never reach the play
// site's code, so a study's first screens stay as they were. Walks the static and dynamic imports
// from each entry through the client's own files.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The tests run from the repo or from apps/client (import.meta.url is not a file address under jsdom).
const SRC = [resolve(process.cwd(), 'src'), resolve(process.cwd(), 'apps/client/src')].find((dir) => existsSync(join(dir, 'play/main.tsx')))!;
const IMPORT = /(?:import|export)\s[^'"]*?from\s*['"](\.[^'"]+)['"]|import\(\s*['"](\.[^'"]+)['"]\s*\)|import\s+['"](\.[^'"]+)['"]/g;

function resolveFile(from: string, spec: string): string | null {
  const base = resolve(dirname(from), spec).replace(/\.js$/, '');
  for (const candidate of [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')]) if (existsSync(candidate)) return candidate;
  return null;
}

/** Every client file an entry reaches. */
function reached(entry: string): Set<string> {
  const seen = new Set<string>();
  const queue = [resolve(SRC, entry)];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const match of readFileSync(file, 'utf8').matchAll(IMPORT)) {
      const spec = match[1] ?? match[2] ?? match[3];
      if (!spec || spec.endsWith('.css')) continue;
      const next = resolveFile(file, spec);
      if (next) queue.push(next);
    }
  }
  return new Set([...seen].map((f) => relative(SRC, f)));
}

describe('the two pages', () => {
  it('keep the play site out of the studies page', () => {
    const studies = reached('main.tsx');
    expect([...studies].filter((f) => f.startsWith('play/'))).toEqual([]);
    expect(studies.has('net/lobby.ts')).toBe(false);
    expect(studies.has('app/Flow.tsx')).toBe(true);
  });

  it('give the play page its own entry, with the shared field and screens', () => {
    const play = reached('play/main.tsx');
    expect(play.has('play/PlayFlow.tsx')).toBe(true);
    expect(play.has('field/index.tsx')).toBe(true);
    expect(play.has('screens/InstructionPages.tsx')).toBe(true);
    expect(play.has('app/Flow.tsx')).toBe(false);
  });
});
