// Where things are, for the end-to-end tests: the repository, the production build they run, and
// the fixture config folder that is added to a copy of config/.
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const E2E_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
export const REPO = join(E2E_DIR, '..', '..');
export const CONFIG_SOURCE = join(REPO, 'config');
export const FIXTURE_CONFIG = join(E2E_DIR, 'fixtures', 'config');
export const CLIENT_DIR = join(REPO, 'apps', 'client', 'dist');
export const SERVER_ENTRY = join(REPO, 'apps', 'server', 'dist', 'index.js');

/** The admin token every e2e server runs with. */
export const ADMIN_TOKEN = 'e2e-admin-token-0123456789';

/**
 * Each Playwright worker runs its own servers on its own port: E2E_PORT_BASE plus the worker's
 * index. The default range is 2620 to 2629, so at most 10 workers.
 */
export const PORT_BASE = Number(process.env.E2E_PORT_BASE ?? 2620);
export const PORT_COUNT = Number(process.env.E2E_PORT_COUNT ?? 10);

/** Temporary folders (config copies and data folders) go here: E2E_TMP_DIR, or the system's. */
export function tempRoot(): string {
  return process.env.E2E_TMP_DIR || tmpdir();
}
