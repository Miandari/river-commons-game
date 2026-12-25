// Unit tests of the load test's own parts (policy, histograms, analysis) and of the server's
// opt-in metrics: `npx vitest run --config tests/e2e/load/vitest.config.ts` from the repository
// root. The load run itself is `npm run load`.
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { root: dirname(fileURLToPath(import.meta.url)), include: ['test/*.test.ts'], testTimeout: 30_000 },
});
