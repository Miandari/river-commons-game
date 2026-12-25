// `npm run typecheck -w @river/e2e` must check every TypeScript file in this workspace. Its script
// runs `tsc -p` on several tsconfig files (the browser suites need the DOM library, the rest must
// not have it), so a folder can drop out of all of them without tsc saying a word.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const e2eDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Folders that hold none of our source: installed packages and Playwright's default output.
const notSource = new Set(['node_modules', 'test-results']);

/** The tsconfig files the workspace's typecheck script hands to `tsc -p`, as absolute paths. */
function typecheckProjects(): string[] {
  const pkg = JSON.parse(readFileSync(join(e2eDir, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  return [...(pkg.scripts.typecheck ?? '').matchAll(/\btsc -p (\S+)/g)].map(([, arg]) => {
    const path = resolve(e2eDir, arg!);
    return path.endsWith('.json') ? path : join(path, 'tsconfig.json');
  });
}

/** The files a tsconfig selects with its include and exclude lists, and any problems reading it. */
function projectFiles(configPath: string): { files: string[]; errors: string[] } {
  const errors: string[] = [];
  const report = (d: ts.Diagnostic) => errors.push(ts.flattenDiagnosticMessageText(d.messageText, '\n'));
  const parsed = ts.getParsedCommandLineOfConfigFile(configPath, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: report });
  parsed?.errors.forEach(report);
  return { files: (parsed?.fileNames ?? []).map((f) => resolve(f)), errors };
}

function typeScriptFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name.startsWith('.') || notSource.has(entry.name) ? [] : typeScriptFiles(path);
    return /\.[cm]?tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe('the e2e workspace type-check', () => {
  it('runs tsc on tsconfig files that exist and select files', () => {
    const projects = typecheckProjects();
    expect(projects.length).toBeGreaterThan(0);
    for (const project of projects) expect(projectFiles(project).errors, relative(e2eDir, project)).toEqual([]);
  });

  it('covers every TypeScript file in the workspace', () => {
    const checked = new Set(typecheckProjects().flatMap((project) => projectFiles(project).files));
    const unchecked = typeScriptFiles(e2eDir).filter((file) => !checked.has(file));
    expect(unchecked.map((file) => relative(e2eDir, file))).toEqual([]);
  });
});
