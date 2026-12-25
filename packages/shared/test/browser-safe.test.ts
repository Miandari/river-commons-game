import { readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');

/** Every source file reachable from an entry through static imports and re-exports. */
function importGraph(entry: string): Map<string, string> {
  const files = new Map<string, string>();
  const visit = (file: string) => {
    if (files.has(file)) return;
    const text = readFileSync(file, 'utf8');
    files.set(file, text);
    for (const [, spec] of text.matchAll(/(?:import|export)\s[^'"]*?from\s+'([^']+)'/g)) {
      if (spec!.startsWith('.')) visit(join(dirname(file), spec!.replace(/\.js$/, '.ts')));
      else files.set(`package:${spec}`, '');
    }
  };
  visit(join(src, entry));
  return files;
}

describe('the browser entry (src/index.ts)', () => {
  const graph = importGraph('index.ts');
  const sources = [...graph].filter(([file]) => !file.startsWith('package:'));

  it('imports no Node module and no package but zod and the engine', () => {
    const packages = [...graph.keys()].filter((f) => f.startsWith('package:')).map((f) => f.slice(8));
    expect([...new Set(packages)].sort()).toEqual(['@river/engine', 'zod']);
    expect(sources.map(([file]) => relative(src, file))).not.toContain('node.ts');
  });

  it('uses no clocks, timers, Math.random or Node globals', () => {
    const forbidden = /\bMath\.random\b|\bDate\b|\bperformance\b|\bsetTimeout\b|\bsetInterval\b|\bprocess\.|\bBuffer\b|\brequire\(/;
    for (const [file, text] of sources) {
      const code = text.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
      expect(forbidden.exec(code)?.[0], relative(src, file)).toBeUndefined();
    }
  });
});
