// The play suite's fixtures, like support/fixtures.ts but with two ports per worker, so a test can
// run the play site and a research server side by side:
//   site:   play(change) starts a SITE=play server from the build on the worker's play port, with a
//           test play file (support/play-site.ts); research() starts a research server, as the
//           flows suite does, on the worker's other port. Every server still running at the end is
//           stopped, and its log is attached to the test.
//   people: visitors, each in a browser context of their own; closed at the end, with their
//           console lines and page errors attached.
// Ports: worker i has PLAY_PORT_BASE + 2i (play) and PLAY_PORT_BASE + 2i + 1 (research).
import { writeFileSync } from 'node:fs';
import { test as base, expect } from '@playwright/test';
import { Person, type PersonOptions } from '../support/person.js';
import { assemblePlayConfig, playSiteEnv, type PlayChange } from '../support/play-site.js';
import { E2EServer, type ServerOptions } from '../support/server.js';

export const PLAY_PORT_BASE = Number(process.env.PLAY_PORT_BASE ?? 2690);
export const PLAY_PORT_COUNT = Number(process.env.PLAY_PORT_COUNT ?? 4);

export interface Site {
  readonly playPort: number;
  readonly researchPort: number;
  /** A play site with the test play file (and `change`), or on the folders given (a restart). */
  play(change?: PlayChange, options?: Omit<ServerOptions, 'port'>): Promise<E2EServer>;
  /** A research server: config/ plus the e2e fixture studies. */
  research(options?: Omit<ServerOptions, 'port'>): Promise<E2EServer>;
}

export interface Visitors {
  add(name: string, options?: PersonOptions): Promise<Person>;
  readonly all: readonly Person[];
}

export const test = base.extend<{ site: Site; people: Visitors }>({
  site: async ({}, use, testInfo) => {
    if (2 * testInfo.parallelIndex + 1 >= PLAY_PORT_COUNT) throw new Error(`Worker ${testInfo.parallelIndex} has no ports: use at most ${Math.floor(PLAY_PORT_COUNT / 2)} workers`);
    const playPort = PLAY_PORT_BASE + 2 * testInfo.parallelIndex;
    const researchPort = playPort + 1;
    const started: E2EServer[] = [];
    const start = async (options: ServerOptions) => {
      const server = await E2EServer.start({ name: `server ${started.length + 1}`, ...options });
      started.push(server);
      return server;
    };
    await use({
      playPort,
      researchPort,
      play: (change = {}, options = {}) =>
        start({
          ...options,
          port: playPort,
          name: options.name ?? 'play',
          configDir: options.configDir ?? assemblePlayConfig(change),
          env: { ...playSiteEnv(playPort), ...options.env },
        }),
      research: (options = {}) => start({ ...options, port: researchPort, name: options.name ?? 'research' }),
    });
    for (const server of started) {
      if (!server.running) continue;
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

/** No page threw an uncaught error, and no page asked another host for anything. */
export function expectCleanPages(people: readonly Person[]): void {
  expect(people.flatMap((p) => p.pageErrors), 'uncaught errors in the pages').toEqual([]);
  expect(people.flatMap((p) => p.external), 'requests to other hosts').toEqual([]);
}
