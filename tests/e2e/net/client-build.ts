// The browser tests need a client build with the debug hook (apps/client/src/game/debug.ts, on with
// ?debug=1): NET_CLIENT_DIR if given, apps/client/dist if it has the hook, or else a new build
// into a temporary folder (apps/client/dist is never written here).
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO, tempDir } from './server.js';

let built: string | null = null;

export function debugClientDir(): string {
  const given = process.env.NET_CLIENT_DIR;
  if (given) return given;
  const dist = join(REPO, 'apps', 'client', 'dist');
  if (hasDebugHook(dist)) return dist;
  if (built) return built;
  const out = tempDir('client');
  execFileSync('npx', ['vite', 'build', '--outDir', out, '--emptyOutDir'], { cwd: join(REPO, 'apps', 'client'), stdio: 'ignore' });
  built = out;
  return out;
}

export function hasDebugHook(dir: string): boolean {
  const assets = join(dir, 'assets');
  if (!existsSync(assets)) return false;
  return readdirSync(assets).some((f) => f.endsWith('.js') && readFileSync(join(assets, f), 'utf8').includes('__rcDebug'));
}
