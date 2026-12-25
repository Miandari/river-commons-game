// Bundles the server for production into dist/ with esbuild. Run it with tsx (`npm run build`),
// so that it can import the engine source for engineVersionDefine(), which fixes the code version
// saved with every game (docs/ENGINE.md, "The code version").
//
// The workspace packages (@river/*) are bundled, because they ship TypeScript source. Every other
// package stays external and is loaded from node_modules at run time: better-sqlite3 is native,
// and Colyseus and the Google Cloud client load parts of themselves dynamically. yaml is external
// too, so the bundle needs no createRequire banner.
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { engineVersionDefine } from '@river/engine/node';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const entries = { index: 'src/index.ts', 'cli/validate': 'src/cli/validate.ts', 'cli/export': 'src/cli/export.ts' };
const entryPoints = Object.fromEntries(Object.entries(entries).filter(([, file]) => existsSync(join(root, file))));

/** Keeps every bare import external except the workspace packages. */
const externalPackages = {
  name: 'external-packages',
  setup(b) {
    b.onResolve({ filter: /^[^./]/ }, (args) => (args.path.startsWith('@river/') ? undefined : { path: args.path, external: true }));
  },
};

await build({
  absWorkingDir: root,
  entryPoints,
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  define: engineVersionDefine(),
  plugins: [externalPackages],
  logLevel: 'info',
});
