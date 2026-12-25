// Unit tests of this workspace: checks of the e2e setup itself (test/), of the load test's parts
// (load/, which keeps its own config) and of the network tests' metrics (net/*.test.ts; the
// Playwright specs there are *.spec.ts). From the repository root:
// `npx vitest run --config tests/e2e/vitest.config.ts`, or `npm test -w @river/e2e`.
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    root: dirname(fileURLToPath(import.meta.url)),
    projects: ['load', { test: { name: 'setup', include: ['test/*.test.ts'] } }, { test: { name: 'net', include: ['net/*.test.ts'] } }],
  },
});
