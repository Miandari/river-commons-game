import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@river/server',
    include: ['test/**/*.test.ts'],
    // Tests start real servers (HTTP, WebSocket, SQLite) on free ports. They wait for what they
    // expect rather than for fixed times, with limits generous enough for a busy machine (a wait
    // in the room tests gives up after 30 s, so a test has room to say what it was waiting for).
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
