// The researcher pages at /admin, as a researcher uses them.
import { expect, type Locator, type Page } from '@playwright/test';
import { ADMIN_TOKEN } from './paths.js';
import type { E2EServer } from './server.js';

/** Opens /admin and signs in with `token`; with the right token, waits for the overview. */
export async function signIn(page: Page, server: E2EServer, token = ADMIN_TOKEN): Promise<void> {
  if (!page.url().startsWith(`${server.url}/admin`)) await page.goto(`${server.url}/admin`);
  await expect(page.locator('h1')).toHaveText('Researcher pages');
  await page.getByLabel('Admin token').fill(token);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  if (token === ADMIN_TOKEN) await expect(page.locator('h1')).toHaveText('Overview', { timeout: 20_000 });
}

/** A study's card on the overview. */
export function studyCard(page: Page, studyId: string): Locator {
  return page.locator('li.admin-study').filter({ has: page.locator('h3', { hasText: new RegExp(`^${studyId}$`) }) });
}
