// Before the browsers run: the client build is there and each browser's server answers. Its
// teardown is the compare project, which runs after every browser project has finished.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { baseUrl, BROWSERS, REPO } from './support/servers.js';

test('the production build is there and every browser has its server', async ({ request }) => {
  expect(existsSync(join(REPO, 'apps', 'client', 'dist', 'index.html')), 'run `npm run build` first').toBe(true);
  for (const browser of BROWSERS) {
    const health = await request.get(`${baseUrl(browser)}/api/health`);
    expect(health.ok(), `${browser}'s server`).toBe(true);
  }
});
