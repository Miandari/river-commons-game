// The production dependencies of the server image (the Dockerfile's deps stage): only the packages
// the server bundle loads at run time, at exactly the versions in the repository's lockfile.
//
// esbuild bundles the workspace packages (@river/*) and leaves every other import to node_modules
// (apps/server/scripts/build.mjs). This script reads the bundle's imports, checks that
// apps/server/package.json lists each of them, and writes a package.json and package-lock.json that
// hold those packages and everything they need in turn, copied from the repository's lockfile.
// `npm ci --omit=dev` then installs them with the lockfile's integrity checks, and fails if anything
// is missing. (`npm ci --omit=dev -w @river/server` would also install the colyseus meta-package,
// which the bundle never imports, and with it uWebSockets.js, Vite and TypeScript: about 180 MB.)
//
//   node deploy/runtime-deps.mjs <repository> <out folder>
import { mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Where the server's own dependencies are looked up from, as Node does from apps/server/dist. */
const SERVER_DIR = 'apps/server';

// The external imports esbuild writes into an ESM bundle: static imports and re-exports at the
// start of a line, and dynamic import() calls anywhere.
const STATIC_IMPORT = /^(?:import|export)\s(?:[^'"]*?\sfrom\s)?["']([^"']+)["'];?\s*$/gm;
const DYNAMIC_IMPORT = /\bimport\(\s*["']([^"']+)["']\s*\)/g;

/** The package names a bundle imports (`@scope/name` or `name`), without Node's own modules. */
export function bundleImports(source) {
  const names = new Set();
  for (const pattern of [STATIC_IMPORT, DYNAMIC_IMPORT]) {
    for (const [, specifier] of source.matchAll(pattern)) {
      if (specifier.startsWith('.') || specifier.startsWith('/') || isBuiltin(specifier)) continue;
      const parts = specifier.split('/');
      names.add(specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]);
    }
  }
  return names;
}

function isBuiltin(specifier) {
  return specifier.startsWith('node:') || builtinModules.includes(specifier.split('/')[0]);
}

/** The lockfile path Node would load `name` from, looking up from the package at `from`. */
function resolveIn(packages, from, name) {
  for (let dir = from; ; ) {
    const candidate = `${dir ? `${dir}/` : ''}node_modules/${name}`;
    if (packages[candidate]) return candidate;
    if (!dir) return null;
    const parent = dir.lastIndexOf('/node_modules/');
    dir = parent === -1 ? '' : dir.slice(0, parent);
  }
}

/**
 * The runtime package.json and package-lock.json for the packages `imported` by the bundle.
 * Throws an Error in plain words when the lockfile or apps/server/package.json do not add up.
 */
export function runtimeManifest(lock, serverPackage, imported) {
  if (lock.lockfileVersion !== 3 && lock.lockfileVersion !== 2) {
    throw new Error(`package-lock.json has lockfileVersion ${lock.lockfileVersion}; this script reads versions 2 and 3`);
  }
  const declared = serverPackage.dependencies ?? {};
  const dependencies = {};
  for (const name of [...imported].sort()) {
    if (!declared[name]) throw new Error(`the server bundle imports ${name}, which apps/server/package.json does not list in dependencies`);
    dependencies[name] = declared[name];
  }

  const packages = lock.packages;
  const kept = new Set();
  /** Keeps the package `from` loads as `name`, and what it needs. A missing optional one is skipped. */
  const visit = (from, name, optional) => {
    const path = resolveIn(packages, from, name);
    if (!path) {
      if (optional) return;
      const who = from === SERVER_DIR ? 'the server' : from.replace(/^.*node_modules\//, '');
      throw new Error(`${who} needs ${name}, which package-lock.json does not have; run npm install and commit the lockfile`);
    }
    if (kept.has(path)) return;
    const entry = packages[path];
    if (entry.link) throw new Error(`${name} is a workspace package (${entry.resolved}); the bundle should include it, not import it`);
    if (path.startsWith(`${SERVER_DIR}/`)) {
      throw new Error(`${name} is installed under ${SERVER_DIR}/node_modules, which this script does not support; the image puts every package in /app/node_modules`);
    }
    kept.add(path);
    for (const dep of Object.keys(entry.dependencies ?? {})) visit(path, dep, false);
    // Optional dependencies are mostly builds for other systems; npm ci skips those that do not fit.
    for (const dep of Object.keys(entry.optionalDependencies ?? {})) visit(path, dep, true);
    // npm installs peer dependencies too, but not optional ones (unless something else needs them).
    for (const dep of Object.keys(entry.peerDependencies ?? {})) {
      if (entry.peerDependenciesMeta?.[dep]?.optional !== true) visit(path, dep, false);
    }
  };
  for (const name of Object.keys(dependencies)) visit(SERVER_DIR, name, false);

  const root = { name: 'river-server-runtime', version: serverPackage.version ?? '0.0.0', private: true, dependencies };
  const lockfile = {
    name: root.name,
    version: root.version,
    lockfileVersion: 3,
    requires: true,
    packages: {
      '': { name: root.name, version: root.version, dependencies },
      ...Object.fromEntries([...kept].sort().map((path) => [path, packages[path]])),
    },
  };
  const unused = Object.keys(declared).filter((name) => !name.startsWith('@river/') && !dependencies[name]);
  return { packageJson: root, lockfile, unused };
}

function bundleFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return bundleFiles(path);
    return /\.m?js$/.test(entry.name) ? [path] : [];
  });
}

function main([repo, out]) {
  if (!repo || !out) {
    console.error('Usage: node deploy/runtime-deps.mjs <repository> <out folder>');
    return 2;
  }
  const readJson = (file) => JSON.parse(readFileSync(join(repo, file), 'utf8'));
  const imported = new Set();
  for (const file of bundleFiles(join(repo, SERVER_DIR, 'dist'))) for (const name of bundleImports(readFileSync(file, 'utf8'))) imported.add(name);
  if (imported.size === 0) {
    console.error(`No imports found in ${join(repo, SERVER_DIR, 'dist')}; run npm run build first.`);
    return 1;
  }
  let manifest;
  try {
    manifest = runtimeManifest(readJson('package-lock.json'), readJson(`${SERVER_DIR}/package.json`), imported);
  } catch (error) {
    console.error(`Cannot list the server's runtime dependencies: ${error.message}.`);
    return 1;
  }
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'package.json'), `${JSON.stringify(manifest.packageJson, null, 2)}\n`);
  writeFileSync(join(out, 'package-lock.json'), `${JSON.stringify(manifest.lockfile, null, 2)}\n`);
  const count = Object.keys(manifest.lockfile.packages).length - 1;
  console.log(`Runtime dependencies: ${Object.keys(manifest.packageJson.dependencies).join(', ')} (${count} packages in all).`);
  if (manifest.unused.length) console.log(`Listed in apps/server/package.json but not imported by the bundle: ${manifest.unused.join(', ')}.`);
  return 0;
}

// Run as a script (not when a test imports it).
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) process.exitCode = main(process.argv.slice(2));
