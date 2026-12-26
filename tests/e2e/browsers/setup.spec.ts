// Before the browsers run: the client build is there and each browser's server answers, and its
// play site unless E2E_RESEARCH_ONLY=1 leaves the play sites out. Its teardown is the compare
// project, which runs after every browser project has finished.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { researchOnly } from '../support/play-site.js';
import { baseUrl, BROWSERS, playBaseUrl, REPO } from './support/servers.js';

const withPlay = !researchOnly();

test(`the production build is there and every browser has its server${withPlay ? ' and its play site' : ''}`, async ({ request }) => {
  expect(existsSync(join(REPO, 'apps', 'client', 'dist', 'index.html')), 'run `npm run build` first').toBe(true);
  if (withPlay) expect(existsSync(join(REPO, 'apps', 'client', 'dist', 'play.html')), 'run `npm run build` first').toBe(true);
  for (const browser of BROWSERS) {
    const health = await request.get(`${baseUrl(browser)}/api/health`);
    expect(health.ok(), `${browser}'s server`).toBe(true);
    if (!withPlay) continue;
    const play = await request.get(`${playBaseUrl(browser)}/api/health`);
    expect(play.ok(), `${browser}'s play site`).toBe(true);
  }
});
