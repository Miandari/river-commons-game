// Tests of deploy/compose.yaml, deploy/Caddyfile and deploy/.env.example: the research server and
// the play site stay apart, and the play site keeps the caps of docs/PLAY.md section 7. They read
// the files only; `docker compose config` in deploy/ checks them with Docker itself.
// Run with `node --import tsx --test deploy/test/*.test.mjs` from the repository root.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { GAME_TOKEN_HEADER } from '@river/shared';
import { loadPlay } from '@river/shared/node';
import { gameSeconds } from '../../apps/server/src/config/report.ts';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (file) => readFileSync(join(REPO, 'deploy', file), 'utf8');
const composeText = read('compose.yaml');
const compose = parse(composeText, { merge: true });
const caddyfile = read('Caddyfile');
const envExample = read('.env.example');
const { app, play, caddy } = compose.services;

/** A compose value with every ${NAME}, ${NAME:-default} and ${NAME:?message} filled from `env`. */
function interpolate(value, env = {}) {
  // ${NAME}, ${NAME:-default}, ${NAME:?error} and ${NAME:+replacement}, nested as Docker Compose allows.
  const text = String(value);
  let out = '';
  for (let i = 0; i < text.length; ) {
    if (text[i] !== '$' || text[i + 1] !== '{') {
      out += text[i++];
      continue;
    }
    let depth = 1;
    let j = i + 2;
    for (; j < text.length && depth > 0; j++) {
      if (text[j] === '{') depth++;
      else if (text[j] === '}') depth--;
    }
    const match = /^([A-Z0-9_]+)(?::([-?+])([\s\S]*))?$/.exec(text.slice(i + 2, j - 1));
    assert.ok(match, `cannot read ${text.slice(i, j)}`);
    const [, name, kind, rest = ''] = match;
    if (kind === '+') out += env[name] ? interpolate(rest, env) : '';
    else if (env[name]) out += env[name];
    else if (kind === '?') throw new Error(`${name} is required: ${rest}`);
    else out += kind === '-' ? interpolate(rest, env) : '';
    i = j;
  }
  return out;
}

/** The service's environment with the defaults, as Docker would give it with an empty .env. */
const envOf = (service, env) => Object.fromEntries(Object.entries(service.environment).map(([k, v]) => [k, interpolate(v, env)]));
const seconds = (duration) => {
  const match = /^(\d+)s$/.exec(duration);
  assert.ok(match, `${duration} is not a number of seconds such as 260s`);
  return Number(match[1]);
};
const mounts = (service) => service.volumes.map((v) => interpolate(v));

describe('compose.yaml', () => {
  it('runs each site from its own profile, as its own SITE', () => {
    assert.deepEqual(app.profiles, ['research']);
    assert.deepEqual(play.profiles, ['play']);
    assert.equal(envOf(app).SITE, 'research');
    assert.equal(envOf(play).SITE, 'play');
    assert.equal(caddy.profiles, undefined, 'Caddy runs for every site');
  });

  it('gives each site its own data volume, and the config read-only', () => {
    assert.ok(mounts(app).includes('data:/data'));
    assert.ok(mounts(play).includes('play_data:/data'));
    assert.ok(!mounts(play).some((m) => m.startsWith('data:')), 'the play site must never mount the research data');
    assert.ok(!mounts(app).some((m) => m.startsWith('play_data:')));
    for (const service of [app, play]) {
      const config = mounts(service).filter((m) => m.includes(':/app/config'));
      assert.deepEqual(config, ['../config:/app/config:ro']);
    }
    assert.ok('play_data' in compose.volumes && 'data' in compose.volumes);
  });

  it('keeps the play site to its share of the machine (docs/PLAY.md section 7)', () => {
    assert.equal(interpolate(play.cpus), '0.5');
    assert.equal(play.cpu_shares, 256);
    assert.equal(interpolate(play.mem_limit), '768m');
    const env = envOf(play);
    assert.equal(env.NODE_OPTIONS, '--max-old-space-size=576');
    assert.equal(env.BACKUP_MINUTES, '0');
    assert.ok(!('GCS_BUCKET' in env) && !('GCS_PREFIX' in env), 'the play site uploads nothing');
    for (const service of [app, play]) {
      assert.deepEqual(service.cap_drop, ['ALL']);
      assert.deepEqual(service.security_opt, ['no-new-privileges:true']);
      assert.equal(service.logging.options['max-size'], '10m');
      assert.equal(service.image, 'river-game');
      assert.ok(service.build, 'each site builds the image, so either can run alone');
      assert.equal(service.ports, undefined, 'only Caddy publishes a port');
    }
  });

  it('lets running games finish when a server stops, and waits for that', () => {
    const playDrain = Number(envOf(play).DRAIN_SECONDS);
    const { conditions } = loadPlay(join(REPO, 'config'));
    for (const [id, condition] of conditions) {
      assert.ok(gameSeconds(condition.settings.rounds) <= playDrain, `a game of play/conditions/${id}.yaml is longer than the play site's DRAIN_SECONDS`);
    }
    assert.ok(seconds(play.stop_grace_period) >= playDrain + 60);
    assert.ok(seconds(interpolate(app.stop_grace_period)) >= Number(envOf(app).DRAIN_SECONDS) + 60);
  });

  it('gets each site its own address and token', () => {
    const env = { DOMAIN: 'orchard.example.edu', ADMIN_TOKEN: 'research-token', PLAY_DOMAIN: '34-120-1-2.sslip.io', PLAY_ADMIN_TOKEN: 'play-token' };
    assert.equal(envOf(app, env).PUBLIC_URL, 'https://orchard.example.edu');
    assert.equal(envOf(app, env).ADMIN_TOKEN, 'research-token');
    assert.equal(envOf(play, env).PUBLIC_URL, 'https://34-120-1-2.sslip.io');
    assert.equal(envOf(play, env).ADMIN_TOKEN, 'play-token');
    // Without them each server refuses to start, which compose cannot do for one profile only.
    assert.equal(envOf(play).PUBLIC_URL, 'https://');
    assert.equal(envOf(play).ADMIN_TOKEN, '');
  });

  it('starts Caddy when the research server is healthy, and never waits on the play site', () => {
    assert.deepEqual(caddy.depends_on, {
      app: { condition: 'service_healthy', required: false },
      play: { condition: 'service_started', required: false },
    });
  });

  it('gives a site with no hostname an address nobody can reach', () => {
    const env = envOf(caddy);
    const ports = ['DOMAIN', 'PLAY_DOMAIN', 'PLAY_OLD_DOMAIN'].map((name) => {
      const match = /^http:\/\/localhost:(\d+)$/.exec(env[name]);
      assert.ok(match, `${name} by default is ${env[name]}, not plain HTTP on localhost`);
      return match[1];
    });
    assert.equal(new Set(ports).size, ports.length, 'each needs a port of its own');
    for (const port of ports) assert.ok(!caddy.ports.some((p) => p.split(':')[0] === port), `port ${port} must not be published`);
  });

  it('gives Caddy an email line only when ACME_EMAIL is set', () => {
    assert.equal(envOf(caddy).ACME_EMAIL_OPTION, '');
    assert.equal(envOf(caddy, { ACME_EMAIL: 'you@example.org' }).ACME_EMAIL_OPTION, 'email you@example.org');
    assert.match(caddyfile, /^\{\n(?:\t#[^\n]*\n)*\t\{\$ACME_EMAIL_OPTION\}\n/m, 'the line sits in the global options block');
  });
});

describe('.env.example', () => {
  const used = new Set([...composeText.matchAll(/\$\{([A-Z0-9_]+)/g)].map((m) => m[1]));
  const listed = new Set([...envExample.matchAll(/^([A-Z0-9_]+)=/gm)].map((m) => m[1]));

  it('lists every setting compose.yaml reads, and nothing it does not', () => {
    assert.deepEqual([...used].filter((name) => !listed.has(name)), []);
    // COMPOSE_PROFILES is read by Compose itself.
    assert.deepEqual([...listed].filter((name) => !used.has(name) && name !== 'COMPOSE_PROFILES'), []);
  });

  it('names only sites compose.yaml has, and keeps tokens out', () => {
    const profiles = /^COMPOSE_PROFILES=(.*)$/m.exec(envExample)[1].split(',');
    assert.ok(profiles.every((p) => ['research', 'play'].includes(p)));
    assert.match(envExample, /^ADMIN_TOKEN=$/m);
    assert.match(envExample, /^PLAY_ADMIN_TOKEN=$/m);
  });
});

describe('Caddyfile', () => {
  it('sends each site to its own server, with the same limits and headers', () => {
    assert.match(caddyfile, /^\{\$DOMAIN\} \{\n\timport site app:2567\n\}$/m);
    assert.match(caddyfile, /^\{\$PLAY_DOMAIN\} \{\n\timport site play:2567\n\}$/m);
    const snippet = /^\(site\) \{\n([\s\S]*?)\n\}$/m.exec(caddyfile)?.[1];
    assert.ok(snippet, 'the (site) snippet');
    for (const part of ['request_body /matchmake/* {\n\t\tmax_size 16KB', 'max_size 1MB', 'encode zstd gzip', 'Strict-Transport-Security "max-age=31536000"', 'reverse_proxy {args[0]} {']) {
      assert.ok(snippet.includes(part), `the snippet has ${part}`);
    }
    assert.match(caddyfile, /^\{\$PLAY_OLD_DOMAIN\} \{\n\tredir https:\/\/\{\$PLAY_DOMAIN\}\{uri\} permanent\n\}$/m);
  });

  it('logs no query string, invite code, referrer or game token', () => {
    const [, pattern, replacement] = /request>uri regexp "([^"]+)" "([^"]+)"/.exec(caddyfile);
    // Caddy uses Go's regexp; the same pattern in JavaScript, with (?i) as a flag and ${1} as $1.
    assert.ok(pattern.startsWith('(?i)'));
    const filter = (uri) => uri.replace(new RegExp(pattern.slice(4), 'gi'), replacement.replace(/\$\{(\d)\}/g, '$$$1'));
    assert.equal(filter('/j/K7RW3F9M'), '/j/(removed)');
    assert.equal(filter('/J/k7rw3f9m?from=chat'), '/J/(removed)?(removed)');
    assert.equal(filter('/s/pilot?PROLIFIC_PID=abc&STUDY_ID=def'), '/s/pilot?(removed)');
    assert.equal(filter('/api/play/visit'), '/api/play/visit');
    assert.equal(filter('/assets/j/x.js'), '/assets/j/x.js');
    const canonical = GAME_TOKEN_HEADER.replace(/(^|-)([a-z])/g, (_, dash, c) => dash + c.toUpperCase());
    assert.ok(caddyfile.includes(`request>headers>${canonical} delete`), `${canonical} is deleted`);
    assert.ok(caddyfile.includes('request>headers>Referer delete'));
  });
});
