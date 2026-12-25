// Tests of deploy/runtime-deps.mjs: `node --test deploy/test/*.test.mjs` from the repository root.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { bundleImports, runtimeManifest } from '../runtime-deps.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('bundleImports', () => {
  it('finds the packages an esbuild bundle imports, and nothing else', () => {
    const bundle = [
      'import { Server } from "@colyseus/core";',
      'import express from "express";',
      'import {',
      '  parse,',
      '  stringify',
      '} from "yaml";',
      'import * as z from "zod/v4";',
      'import "side-effect";',
      'export { thing } from "@scope/pkg/sub/path";',
      'import { readFile } from "node:fs/promises";',
      'import fs from "fs";',
      'import { local } from "./local.js";',
      '  const store = await import("@google-cloud/storage");',
      'const text = "this line has import x from \\"not-at-line-start\\" inside";',
      'export { main };',
    ].join('\n');
    assert.deepEqual([...bundleImports(bundle)].sort(), ['@colyseus/core', '@google-cloud/storage', '@scope/pkg', 'express', 'side-effect', 'yaml', 'zod']);
  });
});

/** A lockfile with the given packages (path to entry), as npm writes it. */
function lockWith(packages) {
  return { name: 'repo', lockfileVersion: 3, requires: true, packages: { '': { name: 'repo', workspaces: ['apps/server'] }, ...packages } };
}

const SERVER = { name: '@river/server', version: '1.2.3', dependencies: { a: '^1.0.0', b: '^2.0.0', unused: '^1.0.0', '@river/engine': '*' } };

describe('runtimeManifest', () => {
  it('keeps what the imported packages need, as Node and npm would resolve it', () => {
    const lock = lockWith({
      'apps/server': { name: '@river/server', version: '1.2.3' },
      'node_modules/@river/engine': { resolved: 'packages/engine', link: true },
      'node_modules/a': { version: '1.0.0', dependencies: { d: '^1', e: '^2' }, peerDependencies: { p: '*', q: '*' }, peerDependenciesMeta: { q: { optional: true } } },
      'node_modules/a/node_modules/e': { version: '2.0.0' },
      'node_modules/e': { version: '1.0.0' },
      'node_modules/b': { version: '2.0.0', optionalDependencies: { f: '*', g: '*' } },
      'node_modules/d': { version: '1.0.0', dependencies: { e: '^1' } },
      'node_modules/g': { version: '1.0.0', os: ['linux'] },
      'node_modules/p': { version: '1.0.0' },
      'node_modules/q': { version: '1.0.0' },
      'node_modules/unused': { version: '1.0.0' },
    });
    const { packageJson, lockfile, unused } = runtimeManifest(lock, SERVER, new Set(['b', 'a']));
    assert.deepEqual(packageJson, { name: 'river-server-runtime', version: '1.2.3', private: true, dependencies: { a: '^1.0.0', b: '^2.0.0' } });
    assert.deepEqual(lockfile.packages[''], { name: 'river-server-runtime', version: '1.2.3', dependencies: { a: '^1.0.0', b: '^2.0.0' } });
    // a's own e is the nested one; d's e is the hoisted one. f is optional and absent; q is an optional peer.
    assert.deepEqual(Object.keys(lockfile.packages).filter(Boolean), [
      'node_modules/a',
      'node_modules/a/node_modules/e',
      'node_modules/b',
      'node_modules/d',
      'node_modules/e',
      'node_modules/g',
      'node_modules/p',
    ]);
    assert.equal(lockfile.packages['node_modules/g'], lock.packages['node_modules/g'], 'entries are copied as they are');
    assert.deepEqual(unused, ['unused']);
  });

  it('says what is wrong in plain words', () => {
    const lock = lockWith({ 'node_modules/a': { version: '1.0.0', dependencies: { gone: '*' } }, 'node_modules/b': { version: '2.0.0' } });
    assert.throws(() => runtimeManifest(lock, SERVER, new Set(['undeclared'])), /imports undeclared, which apps\/server\/package\.json does not list/);
    assert.throws(() => runtimeManifest(lock, SERVER, new Set(['a'])), /a needs gone, which package-lock\.json does not have/);
    assert.throws(() => runtimeManifest(lock, { dependencies: { '@river/engine': '*' } }, new Set(['@river/engine'])), /the server needs @river\/engine/);
    const linked = lockWith({ 'node_modules/@river/engine': { resolved: 'packages/engine', link: true } });
    assert.throws(() => runtimeManifest(linked, { dependencies: { '@river/engine': '*' } }, new Set(['@river/engine'])), /workspace package/);
    assert.throws(() => runtimeManifest({ lockfileVersion: 1, packages: {} }, SERVER, new Set()), /lockfileVersion 1/);
  });

  it('gives a small closure for the repository: no colyseus meta-package and nothing it brings', () => {
    const lock = JSON.parse(readFileSync(join(REPO, 'package-lock.json'), 'utf8'));
    const server = JSON.parse(readFileSync(join(REPO, 'apps', 'server', 'package.json'), 'utf8'));
    // What the bundle imported when this was written (apps/server/dist at the time).
    const imported = new Set(['@colyseus/core', '@colyseus/ws-transport', '@google-cloud/storage', 'better-sqlite3', 'express', 'yaml', 'zod']);
    const { lockfile } = runtimeManifest(lock, server, imported);
    const names = Object.keys(lockfile.packages).map((path) => path.replace(/^.*node_modules\//, ''));
    for (const needed of ['@colyseus/core', '@colyseus/schema', 'ws', 'better-sqlite3', 'google-auth-library', 'msgpackr']) assert.ok(names.includes(needed), needed);
    for (const left of ['colyseus', 'uWebSockets.js', 'vite', 'typescript', '@pm2/io', '@colyseus/auth', 'react', 'pixi.js']) assert.ok(!names.includes(left), left);
    for (const entry of Object.values(lockfile.packages)) assert.notEqual(entry.dev, true, 'no dev-only package');
  });
});
