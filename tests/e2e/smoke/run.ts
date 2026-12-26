// The smoke test of a running server (docs/DEPLOY.md, "Check that it works"):
//
//   npm run smoke -w @river/e2e -- --url https://game.example.org [--study <id>] [--play]
//                                  [--insecure] [--config <dir>]
//   npm run smoke -w @river/e2e -- --url https://play.example.org --play-site [--solo] [--insecure]
//   SMOKE_ADMIN_TOKEN=<token> npm run smoke -w @river/e2e -- --url ...
//
// Without --play it only reads, so it is safe while people play: the health route, the study page
// and that the server has the study (--study, default local-test), the security headers, caching
// and compression, for https the certificate and the redirect from http, and a WebSocket through
// the proxy. With SMOKE_ADMIN_TOKEN (an environment variable, so the token is not in the list of
// running programs; docs/DEPLOY.md sets it with `read -rs`) also the studies, the bucket's uploads
// and the backups.
//
// --play also sends two scripted participants through the local-test study (play.ts) and, with the
// admin token, checks that their game was saved, archived and uploaded. Only for a test deployment
// or before a study starts: it adds two sessions and a game to local-test. The quiz answers come
// from --config (default: this checkout's config/), which must match the server's.
//
// --play-site checks a play site (SITE=play, docs/PLAY.md) instead (play-site.ts): health, the play
// pages, a visit, the headers (the Content-Security-Policy names the play site's address), assets,
// HTTPS and the WebSocket, and with the admin token the Play site card. Read-only, like the
// default. --solo adds one scripted game with computer players, left after a few seconds, and with
// the admin token checks that the play database saved it.
//
// --insecure skips certificate checks, for Caddy on localhost with its own certificate.
// Exits 1 when a check fails (warnings do not fail), 2 for a wrong command line.
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { CONFIG_SOURCE } from '../support/paths.js';
import { savedGame, serverChecks, type Result, type Target } from './checks.js';
import { play, PLAY_STUDY } from './play.js';
import { playSiteChecks, playSolo } from './play-site.js';

const USAGE =
  'Usage: npm run smoke -w @river/e2e -- --url <https://your.domain> [--study <id>] [--play] [--insecure] [--config <dir>]\n' +
  '       npm run smoke -w @river/e2e -- --url <https://play.your.domain> --play-site [--solo] [--insecure]';

function parse(): { target: Target; play: boolean; playSite: boolean; solo: boolean; configDir: string } | null {
  let values;
  try {
    ({ values } = parseArgs({
      options: {
        url: { type: 'string' },
        study: { type: 'string', default: PLAY_STUDY },
        play: { type: 'boolean', default: false },
        'play-site': { type: 'boolean', default: false },
        solo: { type: 'boolean', default: false },
        insecure: { type: 'boolean', default: false },
        config: { type: 'string' },
      },
    }));
  } catch (error) {
    console.error(`${(error as Error).message}\n${USAGE}`);
    return null;
  }
  let base: URL;
  try {
    base = new URL(values.url ?? '');
  } catch {
    console.error(`${values.url ? `${values.url} is not a web address.` : 'Give the server with --url.'}\n${USAGE}`);
    return null;
  }
  if (base.protocol !== 'https:' && base.protocol !== 'http:') {
    console.error(`--url must start with https:// or http://\n${USAGE}`);
    return null;
  }
  if (values['play-site'] && values.play) {
    console.error(`--play plays a study, which a play site has none of; use --play-site --solo for a game there.\n${USAGE}`);
    return null;
  }
  if (values.solo && !values['play-site']) {
    console.error(`--solo is for a play site: add --play-site.\n${USAGE}`);
    return null;
  }
  // npm runs this in tests/e2e; a relative --config is taken from where npm was started.
  const cwd = process.env.INIT_CWD ?? process.cwd();
  return {
    target: { base: new URL(base.origin), study: values.study, insecure: values.insecure, adminToken: process.env.SMOKE_ADMIN_TOKEN || null },
    play: values.play,
    playSite: values['play-site'],
    solo: values.solo,
    configDir: values.config ? resolve(cwd, values.config) : CONFIG_SOURCE,
  };
}

function print(results: readonly Result[]): void {
  const width = Math.max(...results.map((r) => r.name.length));
  for (const r of results) console.log(`  ${r.level.padEnd(5)} ${r.name.padEnd(width)}  ${r.detail}`);
}

async function main(): Promise<number> {
  const options = parse();
  if (!options) return 2;
  const { target } = options;
  const what = options.playSite ? `the play site${options.solo ? ', with one scripted game' : ''}` : `study ${target.study}${options.play ? ', with two scripted participants' : ''}`;
  console.log(`Smoke test of ${target.base.origin} (${what})`);
  if (!target.adminToken) console.log(options.playSite ? '  (set SMOKE_ADMIN_TOKEN to check the Play site card too)' : '  (set SMOKE_ADMIN_TOKEN to check the bucket and the backups too)');

  const results = options.playSite ? await playSiteChecks(target) : await serverChecks(target);
  print(results);
  if (options.solo) {
    console.log('Playing a game with computer players for a few seconds...');
    const played = await playSolo(target);
    print(played);
    results.push(...played);
  }
  if (options.play) {
    console.log(`Playing ${PLAY_STUDY} with two participants (about a minute)...`);
    const played = await play(target, options.configDir);
    if (target.adminToken && played.every((r) => r.level !== 'fail')) played.push(...(await savedGame({ ...target, study: PLAY_STUDY })));
    print(played);
    results.push(...played);
  }

  const failed = results.filter((r) => r.level === 'fail').length;
  const warned = results.filter((r) => r.level === 'warn').length;
  const warnings = warned ? `, ${warned} warning${warned === 1 ? '' : 's'}` : '';
  console.log(failed ? `${failed} of ${results.length} checks failed${warnings}.` : `All ${results.length} checks passed${warnings}.`);
  return failed ? 1 : 0;
}

process.exitCode = await main();
