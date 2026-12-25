// The Playwright test with the e2e fixtures:
//   servers: starts production servers on this worker's port (a fresh data folder each, or the same
//            one again for a restart); every server still running at the end is stopped, and its
//            log is attached to the test.
//   people:  participants, each in a browser context of their own; closed at the end, with their
//            console lines and page errors attached.
// Set E2E_KEEP=1 to keep the data and config folders (their paths are in the attached log).
import { writeFileSync } from 'node:fs';
import { test as base, expect } from '@playwright/test';
import { PORT_BASE, PORT_COUNT } from './paths.js';
import { Person, type PersonOptions } from './person.js';
import { E2EServer, type ServerOptions } from './server.js';

export interface Servers {
  /** This worker's port; every server of the test listens on it, one at a time. */
  readonly port: number;
  start(options?: Omit<ServerOptions, 'port'>): Promise<E2EServer>;
}

export interface People {
  add(name: string, options?: PersonOptions): Promise<Person>;
  readonly all: readonly Person[];
}

export const test = base.extend<{ servers: Servers; people: People }>({
  servers: async ({}, use, testInfo) => {
    if (testInfo.parallelIndex >= PORT_COUNT) throw new Error(`Worker ${testInfo.parallelIndex} has no port: use at most ${PORT_COUNT} workers`);
    const port = PORT_BASE + testInfo.parallelIndex;
    const started: E2EServer[] = [];
    await use({
      port,
      async start(options = {}) {
        const server = await E2EServer.start({ port, name: `server ${started.length + 1}`, ...options });
        started.push(server);
        return server;
      },
    });
    for (const server of started) {
      if (!server.running) continue;
      // A second signal stops at once, without the drain.
      await server.stop('SIGTERM', 15_000).catch(() => server.signal('SIGKILL'));
    }
    const logs = started.flatMap((s) => [`# ${s.name}: data ${s.dataDir}, config ${s.configDir}`, ...s.logs]);
    if (logs.length) {
      const file = testInfo.outputPath('server-log.txt');
      writeFileSync(file, logs.join('\n'));
      await testInfo.attach('server-log.txt', { path: file, contentType: 'text/plain' });
    }
    if (!process.env.E2E_KEEP) for (const server of started) server.removeFolders();
  },

  people: async ({ browser }, use, testInfo) => {
    const made: Person[] = [];
    await use({
      async add(name, options) {
        const person = await Person.create(browser, name, options);
        made.push(person);
        return person;
      },
      all: made,
    });
    const lines = made.flatMap((p) => [...p.pageErrors.map((e) => `pageerror ${e}`), ...p.console, ...p.external.map((u) => `${p.name} external: ${u}`)]);
    if (lines.length) {
      const file = testInfo.outputPath('browser-log.txt');
      writeFileSync(file, lines.join('\n'));
      await testInfo.attach('browser-log.txt', { path: file, contentType: 'text/plain' });
    }
    for (const person of made) await person.close();
  },
});

export { expect };

/** No page threw an uncaught error. */
export function expectNoPageErrors(people: readonly Person[]): void {
  expect(people.flatMap((p) => p.pageErrors)).toEqual([]);
}
