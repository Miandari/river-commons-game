// The API's per-address limit comes from API_RATE_PER_MINUTE (labs can share one public address).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestServer, type TestServer } from '../helpers/server.js';

let server: TestServer;
beforeAll(async () => {
  // Two at once, then one every 30 seconds: the third request comes long before a refill.
  server = await startTestServer({ env: { API_RATE_PER_MINUTE: '2' } });
});
afterAll(async () => {
  await server?.stop();
});

describe('API_RATE_PER_MINUTE', () => {
  it('sets how many API requests an address may make', async () => {
    expect(server.deps.env.apiRatePerMinute).toBe(2);
    const codes: number[] = [];
    for (let i = 0; i < 3; i++) codes.push((await fetch(`${server.url}/api/health`)).status);
    expect(codes).toEqual([200, 200, 429]);
  });
});
