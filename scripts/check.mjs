#!/usr/bin/env node
// The checks, one command each (docs/TESTING.md says which to run after which change):
//
//   npm run check          type-check, the config check and every unit test (a few minutes)
//   npm run check:look     build, then the look suites: a11y and the three browsers (about 17 minutes)
//   npm run check:all      build, then every suite but the load test, and the replay of every game
//                          the suites played (about 35 minutes)
//   npm run smoke          build, start a fresh server from the build and smoke-test it with two
//                          scripted participants, then the same for a play site with one scripted
//                          game (about a minute)
//   npm run smoke -- --url https://your.domain [--study <id>] [--play]
//   npm run smoke -- --url https://play.your.domain --play-site [--solo]
//                          the smoke test of a server that is already running (docs/DEPLOY.md)
//
// Options, after `--`:
//   --out <dir>      where the logs, screenshots and data go (default: a new temporary folder)
//   --ports <first>  run every server on the ten ports from <first> (default: each suite's own:
//                    integrity tests 2641, flows 2620, play 2690, net 2630, browsers 2651 and their
//                    play sites 2694, a11y 2660 and its play site 2697, smoke any free)
//   --only <a,b>     run only these steps of the suite; --skip <a,b> leaves steps out
//   --quiet          write the steps' output to their logs only
//   --list           print the steps of the suite and stop
//
// E2E_RESEARCH_ONLY=1 in the environment runs the a11y and browsers steps without their play sites
// and play tests, for checking the studies' screens alone (with --skip play under check:all).
//
// Each step's output goes to <out>/logs/<step>.log (and to the terminal unless --quiet). A step
// that fails does not stop the others, except that nothing needing the build runs after a failed
// build. The exit code is 1 when any step failed, 2 for a wrong command line.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Every step a suite can have, in the order they run. */
export const STEPS = {
  typecheck: { what: 'type-check every workspace', cmd: ['npm', 'run', 'typecheck'] },
  validate: { what: 'check the study, condition and map files in config/', cmd: ['npm', 'run', 'validate'] },
  unit: {
    what: 'unit and integration tests of the engine, shared, server (integrity included) and client',
    cmd: ['npx', 'vitest', 'run'],
    env: ({ ports }) => (ports === null ? {} : { INTEGRITY_PORT_BASE: String(ports) }),
  },
  'e2e-unit': { what: 'unit tests of the e2e, network and load tooling', cmd: ['npx', 'vitest', 'run', '--config', 'tests/e2e/vitest.config.ts'] },
  tools: {
    what: 'tests of the deploy and check scripts, and of the config examples in the docs',
    // tsx lets the docs test import the workspaces' TypeScript.
    cmd: () => ['node', '--import', 'tsx', '--test', ...testFiles(['deploy/test', 'scripts/test'])],
  },
  build: { what: 'build the client and the server bundle', cmd: ['npm', 'run', 'build'] },
  flows: {
    what: 'every participant path in Chromium, against the build',
    needsBuild: true,
    cmd: ['npx', 'playwright', 'test', '-c', 'tests/e2e/playwright.config.ts'],
    env: ({ out, ports }) => ({
      E2E_TMP_DIR: join(out, 'flows', 'tmp'),
      E2E_OUTPUT_DIR: join(out, 'flows', 'results'),
      // Keeps every test's data folder, for the replay step.
      E2E_KEEP: '1',
      ...(ports === null ? {} : { E2E_PORT_BASE: String(ports), E2E_PORT_COUNT: '10' }),
    }),
  },
  play: {
    what: 'the play site in Chromium, against the build: computer players, friends, its limits, and kept apart from the studies',
    needsBuild: true,
    cmd: ['npx', 'playwright', 'test', '-c', 'tests/e2e/play'],
    env: ({ out, ports }) => ({
      E2E_TMP_DIR: join(out, 'play', 'tmp'),
      E2E_OUTPUT_DIR: join(out, 'play', 'results'),
      // Keeps every test's data folder, for the replay step.
      E2E_KEEP: '1',
      ...(ports === null ? {} : { PLAY_PORT_BASE: String(ports), PLAY_PORT_COUNT: '10' }),
    }),
  },
  net: {
    what: 'network chaos through a proxy: delays, cuts and stalls',
    needsBuild: true,
    cmd: ['npx', 'playwright', 'test', '-c', 'tests/e2e/net'],
    env: ({ out, ports }) => ({
      NET_TMP: join(out, 'net'),
      NET_REPORT_DIR: join(out, 'net', 'report'),
      ...(ports === null ? {} : { NET_PORT_BASE: String(ports) }),
    }),
  },
  browsers: {
    what: 'the whole flow and the play site in Chromium, Firefox and WebKit, with screenshots side by side',
    needsBuild: true,
    cmd: ['npx', 'playwright', 'test', '-c', 'tests/e2e/browsers/playwright.config.ts'],
    env: ({ out, ports }) => ({
      XB_OUT: join(out, 'browsers'),
      XB_RUN_DIR: join(out, 'browsers', 'run'),
      ...(ports === null ? {} : { XB_PORT_BASE: String(ports) }),
    }),
    shows: ({ out }) => join(out, 'browsers', 'compare', 'index.html'),
  },
  a11y: {
    what: 'keyboard, contrast and every screen state of the studies and the play site at four sizes, light and dark',
    needsBuild: true,
    cmd: ['npx', 'playwright', 'test', '-c', 'tests/e2e/a11y'],
    env: ({ out, ports }) => ({ A11Y_OUT: join(out, 'a11y'), ...(ports === null ? {} : { A11Y_PORT: String(ports) }) }),
    shows: ({ out }) => join(out, 'a11y'),
  },
  smoke: { what: 'a fresh server and a fresh play site from the build, smoke-tested with scripted players', needsBuild: true, run: smokeLocal },
  replay: { what: 'replay every game the steps above played, from its database', run: replayAll },
};

/** The steps of each suite. */
export const SUITES = {
  check: ['typecheck', 'validate', 'unit', 'e2e-unit', 'tools'],
  look: ['build', 'a11y', 'browsers'],
  all: ['typecheck', 'validate', 'unit', 'e2e-unit', 'tools', 'build', 'flows', 'play', 'net', 'browsers', 'a11y', 'smoke', 'replay'],
  smoke: ['build', 'smoke', 'replay'],
};

const USAGE = 'Usage: node scripts/check.mjs <check|look|all|smoke> [--out <dir>] [--ports <first>] [--only <steps>] [--skip <steps>] [--quiet] [--list]';

/** Reads the command line. Returns { error } for a wrong one. */
export function readCommandLine(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        out: { type: 'string' },
        ports: { type: 'string' },
        only: { type: 'string' },
        skip: { type: 'string' },
        quiet: { type: 'boolean', default: false },
        list: { type: 'boolean', default: false },
        // The smoke test of a running server takes these too (tests/e2e/smoke/run.ts): named here so
        // that their values are read as values, not as a second suite.
        url: { type: 'string' },
        study: { type: 'string' },
        config: { type: 'string' },
      },
      strict: false,
    });
  } catch (error) {
    return { error: error.message };
  }
  const { values, positionals } = parsed;
  const suite = positionals[0];
  if (!suite || !(suite in SUITES)) return { error: `Name a suite: ${Object.keys(SUITES).join(', ')}.` };
  if (positionals.length > 1) return { error: `Only one suite at a time, not ${positionals.join(' ')}.` };
  // A smoke test of a running server goes straight to the e2e smoke test, with every option.
  if (suite === 'smoke' && values.url !== undefined) {
    const at = argv.indexOf(suite);
    return { suite, passThrough: [...argv.slice(0, at), ...argv.slice(at + 1)] };
  }
  const known = new Set(['out', 'ports', 'only', 'skip', 'quiet', 'list']);
  const unknown = Object.keys(values).filter((name) => !known.has(name));
  if (unknown.length) return { error: `Unknown option: --${unknown[0]}.` };
  let ports = null;
  if (values.ports !== undefined) {
    ports = Number(values.ports);
    if (!Number.isInteger(ports) || ports < 1024 || ports > 65525) return { error: '--ports must be a port number from 1024 to 65525 (ten ports are used from there).' };
  }
  const steps = SUITES[suite];
  const pick = (option) => (values[option] === undefined ? null : values[option].split(',').map((s) => s.trim()).filter(Boolean));
  const only = pick('only');
  const skip = pick('skip') ?? [];
  for (const name of [...(only ?? []), ...skip]) {
    if (!steps.includes(name)) return { error: `The ${suite} suite has no step "${name}". Its steps: ${steps.join(', ')}.` };
  }
  return {
    suite,
    steps: steps.filter((name) => (only === null || only.includes(name)) && !skip.includes(name)),
    out: values.out === undefined ? null : resolve(process.env.INIT_CWD ?? process.cwd(), values.out),
    ports,
    quiet: values.quiet,
    list: values.list,
  };
}

/** The command and the extra environment of a step that runs one command. */
export function commandFor(name, context) {
  const step = STEPS[name];
  const cmd = typeof step.cmd === 'function' ? step.cmd(context) : step.cmd;
  return { cmd, env: step.env ? step.env(context) : {} };
}

/** The test files in these folders of the repository (node --test takes files, not folders). */
function testFiles(folders) {
  return folders.flatMap((folder) => {
    const dir = join(REPO, folder);
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((file) => file.endsWith('.test.mjs'))
      .sort()
      .map((file) => join(folder, file));
  });
}

/** Folders under `root` that hold a server database (river.sqlite), at most `depth` levels down. */
export function findDataFolders(root, depth = 5) {
  const found = [];
  const walk = (dir, left) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (entries.some((e) => e.isFile() && e.name === 'river.sqlite')) found.push(dir);
    if (left === 0) return;
    for (const e of entries) {
      if (e.isDirectory() && e.name !== 'node_modules' && e.name !== 'archive' && e.name !== 'backups') walk(join(dir, e.name), left - 1);
    }
  };
  walk(root, depth);
  return found.sort();
}

// ---------------------------------------------------------------- running

/** Runs one command from the repository root; its output goes to the log (and the terminal). */
function runCommand(cmd, env, log, quiet, cwd = REPO) {
  return new Promise((done) => {
    log.write(`$ ${cmd.join(' ')}\n`);
    const child = spawn(cmd[0], cmd.slice(1), { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    running.add(child);
    const pass = (stream) => (chunk) => {
      log.write(chunk);
      if (!quiet) stream.write(chunk);
    };
    child.stdout.on('data', pass(process.stdout));
    child.stderr.on('data', pass(process.stderr));
    child.on('error', (error) => {
      log.write(`could not start ${cmd[0]}: ${error.message}\n`);
      running.delete(child);
      done(127);
    });
    child.on('close', (code, signal) => {
      running.delete(child);
      done(code ?? (signal ? 128 : 1));
    });
  });
}

/** Children still running, stopped if the runner is interrupted. */
const running = new Set();

/**
 * Starts the production server from the build with a fresh data folder and runs the smoke test with
 * two scripted participants against it; then a play site (SITE=play, the shipped config/play/) with
 * its own data folder and the play site's smoke test with one scripted game. Stops each after.
 */
async function smokeLocal(context, log) {
  const research = await smokeServer(context, log, { name: 'research', port: context.ports ?? 0, args: ['--play'] });
  // A play site needs its address before it starts (PUBLIC_URL, for its Content-Security-Policy).
  const playPort = context.ports === null ? await freePort() : context.ports + 1;
  const play = await smokeServer(context, log, {
    name: 'play',
    port: playPort,
    args: ['--play-site', '--solo'],
    env: { SITE: 'play', PUBLIC_URL: `http://localhost:${playPort}` },
  });
  return research === 0 && play === 0 ? 0 : 1;
}

/** One server from the build in <out>/smoke/<name>, smoke-tested with `args`, then stopped. Returns 0 when both went well. */
async function smokeServer(context, log, { name, port, args, env: extra = {} }) {
  const dir = join(context.out, 'smoke', name);
  const dataDir = join(dir, 'data');
  mkdirSync(dataDir, { recursive: true });
  const token = randomBytes(24).toString('hex');
  const env = {
    NODE_ENV: 'production',
    PORT: String(port),
    DATA_DIR: dataDir,
    CONFIG_DIR: join(REPO, 'config'),
    CLIENT_DIR: join(REPO, 'apps', 'client', 'dist'),
    ADMIN_TOKEN: token,
    BACKUP_MINUTES: '0',
    DRAIN_SECONDS: '5',
    ...extra,
  };
  const serverLog = createWriteStream(join(dir, 'server.log'));
  const server = spawn('node', ['--enable-source-maps', 'apps/server/dist/index.js'], { cwd: REPO, env: { ...process.env, ...env, GCS_BUCKET: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  running.add(server);
  const exited = new Promise((done) => server.on('close', (code) => done(code)));
  const listening = await new Promise((done) => {
    let seen = '';
    const timer = setTimeout(() => done(null), 60_000);
    const read = (chunk) => {
      serverLog.write(chunk);
      seen += chunk.toString();
      const match = /listening on port (\d+)/.exec(seen);
      if (match) {
        clearTimeout(timer);
        done(Number(match[1]));
      }
    };
    server.stdout.on('data', read);
    server.stderr.on('data', read);
    exited.then(() => {
      clearTimeout(timer);
      done(null);
    });
  });
  log.write(`${name} server log: ${join(dir, 'server.log')}\n`);
  if (listening === null) {
    log.write(`The ${name} server did not start within a minute; see its log.\n`);
    server.kill('SIGKILL');
    return 1;
  }
  log.write(`${name} server on port ${listening}, data in ${dataDir}\n`);
  const code = await runCommand(['npm', 'run', 'smoke', '-w', '@river/e2e', '--', '--url', `http://localhost:${listening}`, ...args], { SMOKE_ADMIN_TOKEN: token }, log, context.quiet);
  server.kill('SIGTERM');
  const timer = setTimeout(() => server.kill('SIGKILL'), 30_000);
  const stopped = await exited;
  clearTimeout(timer);
  running.delete(server);
  serverLog.end();
  log.write(`${name} server stopped with ${stopped}\n`);
  return code === 0 && stopped === 0 ? 0 : 1;
}

/** A port nothing listens on now (the system picks it). */
function freePort() {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });
}

/** Runs the replay checker on every data folder the earlier steps left in the output folder. */
async function replayAll(context, log) {
  const folders = findDataFolders(context.out);
  if (folders.length === 0) {
    log.write('No data folders with games were found in the output folder, so there is nothing to replay.\n');
    return 0;
  }
  const tsx = join(REPO, 'node_modules', '.bin', 'tsx');
  let failed = 0;
  for (const folder of folders) {
    log.write(`\n== ${relative(context.out, folder)}\n`);
    if (!context.quiet) process.stdout.write(`replay ${relative(context.out, folder)}\n`);
    const code = await runCommand([tsx, 'src/cli/replay.ts', '--data', folder], {}, log, true, join(REPO, 'apps', 'server'));
    if (code !== 0) {
      failed += 1;
      if (!context.quiet) process.stdout.write(`  problems: see ${join(context.out, 'logs', 'replay.log')}\n`);
    }
  }
  log.write(`\n${folders.length} data folder(s) replayed, ${failed} with problems.\n`);
  if (!context.quiet) process.stdout.write(`${folders.length} data folder(s) replayed, ${failed} with problems.\n`);
  return failed === 0 ? 0 : 1;
}

function duration(ms) {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
}

async function main(argv) {
  const options = readCommandLine(argv);
  if (options.error) {
    console.error(`${options.error}\n${USAGE}`);
    return 2;
  }
  if (options.passThrough) {
    const child = spawn('npm', ['run', 'smoke', '-w', '@river/e2e', '--', ...options.passThrough], { cwd: REPO, stdio: 'inherit' });
    return new Promise((done) => child.on('close', (code) => done(code ?? 1)));
  }
  if (options.list) {
    for (const name of options.steps) console.log(`${name.padEnd(10)} ${STEPS[name].what}`);
    return 0;
  }
  const out = options.out ?? mkdtempSync(join(tmpdir(), `river-${options.suite}-`));
  mkdirSync(join(out, 'logs'), { recursive: true });
  const context = { out, ports: options.ports, quiet: options.quiet };
  console.log(`Running ${options.steps.join(', ')}.`);
  console.log(`Output: ${out}`);

  const results = [];
  let buildFailed = false;
  for (const name of options.steps) {
    const step = STEPS[name];
    const logFile = join(out, 'logs', `${name}.log`);
    if (step.needsBuild && buildFailed) {
      results.push({ name, status: 'skipped', ms: 0, logFile: null, note: 'the build failed' });
      continue;
    }
    console.log(`\n== ${name}: ${step.what} (log: ${logFile})`);
    const log = createWriteStream(logFile);
    const started = Date.now();
    let code;
    if (step.run) {
      code = await step.run(context, log);
    } else {
      const { cmd, env } = commandFor(name, context);
      for (const value of Object.values(env)) if (value.startsWith(out)) mkdirSync(value, { recursive: true });
      code = await runCommand(cmd, env, log, options.quiet);
    }
    await new Promise((done) => log.end(done));
    const ms = Date.now() - started;
    if (name === 'build' && code !== 0) buildFailed = true;
    results.push({ name, status: code === 0 ? 'ok' : 'FAIL', ms, logFile, shows: step.shows ? step.shows(context) : null });
    console.log(`== ${name}: ${code === 0 ? 'ok' : 'FAIL'} after ${duration(ms)}`);
  }

  const width = Math.max(...results.map((r) => r.name.length));
  const lines = [
    `${options.suite}: ${results.filter((r) => r.status === 'ok').length} of ${results.length} steps passed, in ${duration(results.reduce((sum, r) => sum + r.ms, 0))}.`,
    ...results.map((r) => `  ${r.status.padEnd(7)} ${r.name.padEnd(width)}  ${r.status === 'skipped' ? r.note : `${duration(r.ms).padEnd(12)} ${r.logFile}`}`),
    ...results.filter((r) => r.shows).map((r) => `Screenshots of ${r.name}: ${r.shows}`),
    `Output: ${out}`,
  ];
  writeFileSync(join(out, 'summary.txt'), `${lines.join('\n')}\n`);
  console.log(`\n${lines.join('\n')}`);
  return results.every((r) => r.status === 'ok') ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const stop = () => {
    for (const child of running) child.kill('SIGTERM');
    process.exit(130);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  process.exitCode = await main(process.argv.slice(2));
}
