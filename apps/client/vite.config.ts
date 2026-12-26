/// <reference types="vitest/config" />
// Vite config for the browser client (and its Vitest project).
//
// Two pages, built one after the other into the same dist/ (`npm run build`): index.html (the
// studies and the admin pages) and, with `--mode play`, play.html (the play site's pages, served
// only by a play site). Built apart, they share no chunk, so a study's first screens never load
// play code and stay as they were; the two sites never share a browser cache anyway.
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const page = (file: string) => fileURLToPath(new URL(file, import.meta.url));

const server = process.env.VITE_SERVER_URL ?? 'http://localhost:2567';

export default defineConfig(({ mode }) => {
  const play = mode === 'play';
  return {
    plugins: [react()],
    server: {
      port: 5173,
      // HTTP API through the proxy (same-origin); Colyseus connects straight to the server (src/net/client.ts).
      proxy: { '/api': { target: server, changeOrigin: true } },
    },
    build: {
      outDir: 'dist',
      // The play page is added to the research build's output.
      emptyOutDir: !play,
      sourcemap: true,
      target: 'es2022',
      // The field's chunk (PixiJS and the game, about 580 kB, 165 kB gzipped) is fetched in the
      // background while the first screens are read; the entry chunk stays well under this.
      chunkSizeWarningLimit: 600,
      rolldownOptions: { input: (play ? { play: page('play.html') } : { index: page('index.html') }) as Record<string, string> },
    },
    test: {
      // jsdom 26 from this package; see the file for why not the built-in 'jsdom'.
      environment: './test/jsdom-environment.ts',
      include: ['src/**/*.test.{ts,tsx}', 'test/**/*.test.{ts,tsx}'],
      setupFiles: ['test/setup.ts'],
    },
  };
});
