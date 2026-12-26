// Tests of scripts/check.mjs: the command line, what each suite runs, and where its output goes.
// Run with `node --test scripts/test/*.test.mjs` (part of `npm run check`).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { commandFor, findDataFolders, readCommandLine, STEPS, SUITES } from '../check.mjs';

test('every suite names only known steps, and the build comes before every step that needs it', () => {
  for (const [suite, steps] of Object.entries(SUITES)) {
    for (const name of steps) assert.ok(STEPS[name], `${suite} names an unknown step ${name}`);
    const build = steps.indexOf('build');
    for (const [i, name] of steps.entries()) {
      if (STEPS[name].needsBuild) assert.ok(build >= 0 && build < i, `${suite}: ${name} needs the build first`);
    }
  }
});

test('check:all runs every suite but the load test, and replays what they played last', () => {
  const all = SUITES.all;
  for (const name of ['typecheck', 'validate', 'unit', 'flows', 'net', 'browsers', 'a11y', 'smoke']) assert.ok(all.includes(name), name);
  assert.equal(all.at(-1), 'replay');
  assert.ok(!all.includes('load'));
});

test('a wrong command line says what is wrong', () => {
  assert.match(readCommandLine([]).error, /Name a suite/);
  assert.match(readCommandLine(['everything']).error, /Name a suite/);
  assert.match(readCommandLine(['check', '--ports', '80']).error, /--ports/);
  assert.match(readCommandLine(['check', '--only', 'flows']).error, /has no step "flows"/);
  assert.match(readCommandLine(['check', '--colour']).error, /Unknown option: --colour/);
});

test('--only and --skip choose steps of the suite, in the suite order', () => {
  assert.deepEqual(readCommandLine(['all', '--only', 'net,flows']).steps, ['flows', 'net']);
  assert.deepEqual(readCommandLine(['look', '--skip', 'browsers']).steps, ['build', 'a11y']);
});

test('the smoke test of a running server passes every option on', () => {
  assert.deepEqual(readCommandLine(['smoke', '--url', 'https://game.example.org', '--play']).passThrough, ['--url', 'https://game.example.org', '--play']);
  assert.equal(readCommandLine(['smoke']).passThrough, undefined);
});

test('the smoke test of a running server takes --study and --config with their values', () => {
  const argv = ['smoke', '--url', 'https://game.example.org', '--study', 'pilot-prolific', '--config', '/srv/config', '--play'];
  const read = readCommandLine(argv);
  assert.equal(read.error, undefined);
  assert.deepEqual(read.passThrough, ['--url', 'https://game.example.org', '--study', 'pilot-prolific', '--config', '/srv/config', '--play']);
  assert.deepEqual(readCommandLine(['smoke', '--url', 'https://play.example.org', '--play-site', '--solo', '--insecure']).passThrough, ['--url', 'https://play.example.org', '--play-site', '--solo', '--insecure']);
  // Without --url they belong to no suite.
  assert.match(readCommandLine(['smoke', '--study', 'pilot-prolific']).error, /Unknown option: --study/);
});

test('the suites write into the output folder, and --ports moves every server', () => {
  const out = '/tmp/river-check-test';
  const plain = { out, ports: null, quiet: true };
  assert.equal(commandFor('flows', plain).env.E2E_TMP_DIR, join(out, 'flows', 'tmp'));
  assert.equal(commandFor('flows', plain).env.E2E_KEEP, '1');
  assert.equal(commandFor('flows', plain).env.E2E_PORT_BASE, undefined);
  assert.equal(commandFor('a11y', plain).env.A11Y_OUT, join(out, 'a11y'));
  assert.equal(commandFor('browsers', plain).env.XB_OUT, join(out, 'browsers'));
  assert.equal(commandFor('net', plain).env.NET_TMP, join(out, 'net'));
  const moved = { out, ports: 2780, quiet: true };
  assert.equal(commandFor('unit', moved).env.INTEGRITY_PORT_BASE, '2780');
  assert.equal(commandFor('flows', moved).env.E2E_PORT_BASE, '2780');
  assert.equal(commandFor('net', moved).env.NET_PORT_BASE, '2780');
  assert.equal(commandFor('browsers', moved).env.XB_PORT_BASE, '2780');
  assert.equal(commandFor('a11y', moved).env.A11Y_PORT, '2780');
  assert.deepEqual(commandFor('unit', plain).env, {});
});

test('the tools step runs the test files of the deploy and check scripts', () => {
  const { cmd } = commandFor('tools', { out: '/tmp/x', ports: null, quiet: true });
  assert.equal(cmd[0], 'node');
  assert.ok(cmd.includes(join('scripts', 'test', 'check.test.mjs')));
});

test('the replay step finds every data folder, but not inside archives or backups', () => {
  const root = mkdtempSync(join(tmpdir(), 'river-check-find-'));
  try {
    for (const dir of ['flows/tmp/river-e2e-data-a', 'net/river-net-data-b', 'smoke/data', 'smoke/data/backups/x']) {
      mkdirSync(join(root, dir), { recursive: true });
      writeFileSync(join(root, dir, 'river.sqlite'), '');
    }
    mkdirSync(join(root, 'flows/tmp/river-e2e-config-c'), { recursive: true });
    assert.deepEqual(
      findDataFolders(root).map((dir) => dir.slice(root.length + 1)),
      ['flows/tmp/river-e2e-data-a', 'net/river-net-data-b', 'smoke/data'],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
