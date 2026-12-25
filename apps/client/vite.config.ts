/// <reference types="vitest/config" />
// Vite config for the browser client (and its Vitest project).
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const server = process.env.VITE_SERVER_URL ?? 'http://localhost:2567';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // HTTP API through the proxy (same-origin); Colyseus connects straight to the server (src/net/client.ts).
    proxy: { '/api': { target: server, changeOrigin: true } },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    target: 'es2022',
    // The field's chunk (PixiJS and the game, about 580 kB, 165 kB gzipped) is fetched in the
    // background while the first screens are read; the entry chunk stays well under this.
    chunkSizeWarningLimit: 600,
  },
  test: {
    // jsdom 26 from this package; see the file for why not the built-in 'jsdom'.
    environment: './test/jsdom-environment.ts',
    include: ['src/**/*.test.{ts,tsx}', 'test/**/*.test.{ts,tsx}'],
    setupFiles: ['test/setup.ts'],
  },
});
