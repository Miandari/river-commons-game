// A study or condition file that is removed or renamed between runs while sessions use it: the
// server serves those sessions from the copy the database keeps (at consent, waiting and done),
// gives the condition to nobody new and lets nobody new in through a removed study's link.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@colyseus/sdk';
import Database from 'better-sqlite3';
import type { SessionView, StudyInput } from '@river/shared';
import { validateAll } from '@river/shared/node';
import { afterEach, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { goneFiles } from '../../src/cli/validate.js';
import { makeConfigDir, tempDir, TEST_STUDIES } from '../helpers/config.js';
import { DESKTOP, linkQuery, newTab, TIMING } from '../helpers/participants.js';
import { makeClientDir, startTestServer, type TestServer } from '../helpers/server.js';
import { ApiClient, httpParticipant } from '../helpers/sessions.js';

/** Consent and waiting only, with a short wait that ends in no_group. */
const STUDY: Omit<StudyInput, 'id'> = {
  ...TEST_STUDIES['t-lab'],
  platform: TEST_STUDIES['t-prolific'].platform,
  conditions: { assign: 'fixed', list: ['gone-short'] },
  steps: { consent: true, pre: false, instructions: false, quiz: false, practice: false, post: false },
  questions: { pre: [], post: [] },
  waiting: { maxWaitSeconds: 2, readySeconds: 2, onShortfall: 'release' },
};

let servers: TestServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
});

async function start(options: Parameters<typeof startTestServer>[0]): Promise<TestServer> {
  const server = await startTestServer(options);
  servers.push(server);
  return server;
}

/** Three sessions: at consent, waiting, and done (declined). */
async function threeSessions(server: TestServer, study: string) {
  const atConsent = await httpParticipant(server, study, 'consent');
  const waiting = await httpParticipant(server, study, 'waiting');
  const done = await httpParticipant(server, study, 'consent');
  const reply = await new ApiClient(server.url).step(done.token, done.tab, { step: 'consent', agreed: false, timing: TIMING });
  expect(reply.status).toBe(200);
  return { atConsent, waiting, done };
}

async function restartWith(first: TestServer, change: (configDir: string) => void): Promise<TestServer> {
  await first.stop({ keep: true });
  servers = servers.filter((s) => s !== first);
  change(first.dirs.config);
  return start({ dirs: first.dirs });
}

function writeCondition(configDir: string, id: string): void {
  const short = parse(readFileSync(join(configDir, 'conditions', 'test-short.yaml'), 'utf8')) as Record<string, unknown>;
  writeFileSync(join(configDir, 'conditions', `${id}.yaml`), stringify({ ...short, id }));
}

describe('a condition file removed while sessions use it', () => {
  it('still serves them at consent, waiting and done, and gives it to nobody new', async () => {
    const dirs = { config: makeConfigDir({ 'r-cond': STUDY }), data: tempDir('data'), client: makeClientDir() };
    writeCondition(dirs.config, 'gone-short');
    const running = await start({ dirs });
    const { atConsent, waiting, done } = await threeSessions(running, 'r-cond');
    const doneCode = (await new ApiClient(running.url).view(done.token, done.tab)).body as Extract<SessionView, { step: 'done' }>;

    // Between runs the condition is renamed: the study lists the new name, the old file is gone.
    const server = await restartWith(running, (config) => {
      writeCondition(config, 'short-2');
      rmSync(join(config, 'conditions', 'gone-short.yaml'));
      const file = join(config, 'studies', 'r-cond.yaml');
      const study = parse(readFileSync(file, 'utf8')) as Record<string, any>;
      study.conditions.list = ['short-2'];
      writeFileSync(file, stringify(study));
    });
    expect(server.log.some((l) => l.level === 'warn' && l.message.startsWith('conditions/gone-short.yaml is gone, and 3 session(s) of r-cond use it'))).toBe(true);
    const api = new ApiClient(server.url);

    // At consent: the page comes, and the step goes on.
    const consent = await api.view(atConsent.token, atConsent.tab);
    expect(consent.status).toBe(200);
    expect(consent.body).toMatchObject({ step: 'consent' });
    expect((await api.step(atConsent.token, atConsent.tab, { step: 'consent', agreed: true, timing: TIMING })).body).toMatchObject({ step: 'waiting' });

    // Waiting: the queue takes them, and the wait ends as it always does.
    expect((await api.view(waiting.token, waiting.tab)).body).toMatchObject({ step: 'waiting' });
    const room = await new Client(server.url).joinOrCreate('queue', { token: waiting.token, tab: waiting.tab });
    const released = await new Promise((resolve) => room.onMessage('released', resolve));
    expect(released).toEqual({ outcome: 'no_group' });

    // Done: the same done screen and code.
    expect((await api.view(done.token, done.tab)).body).toEqual(doneCode);

    // Somebody new gets the condition the study lists now.
    const fresh = await httpParticipant(server, 'r-cond', 'consent');
    expect(server.deps.sessions.get(fresh.sessionId)!.conditionId).toBe('short-2');
  }, 60_000);
});

describe('a study file removed while sessions use it', () => {
  it('still serves its sessions, and lets nobody new in through its link', async () => {
    const running = await start({ studies: { 'r-study': { ...STUDY, conditions: { assign: 'fixed', list: ['test-short'] } } } });
    const { atConsent, done } = await threeSessions(running, 'r-study');
    const doneView = (await new ApiClient(running.url).view(done.token, done.tab)).body;
    const query = linkQuery(running.deps.catalog.requireStudy('r-study').study);

    const server = await restartWith(running, (config) => rmSync(join(config, 'studies', 'r-study.yaml')));
    expect(server.log.some((l) => l.level === 'warn' && l.message.startsWith('studies/r-study.yaml is gone, and 3 session(s) use it'))).toBe(true);
    const api = new ApiClient(server.url);
    expect((await api.view(atConsent.token, atConsent.tab)).body).toMatchObject({ step: 'consent' });
    expect((await api.view(done.token, done.tab)).body).toEqual(doneView);
    // A new participant is turned away; the study is not in the config any more.
    const opened = await api.open({ study: 'r-study', query, tab: newTab(), device: DESKTOP });
    expect(opened.status).toBe(404);
    expect(opened.body).toMatchObject({ error: 'unknown_study' });
    expect(server.deps.catalog.studyIds()).not.toContain('r-study');

    // npm run validate --data names it before a restart.
    const sqlite = new Database(join(server.dirs.data, 'river.sqlite'), { readonly: true });
    try {
      expect(goneFiles(sqlite, validateAll(server.dirs.config))).toEqual([
        'studies/r-study.yaml is gone, but 3 session(s) in the database use it; the server serves them from its copy, and takes nobody new',
      ]);
    } finally {
      sqlite.close();
    }
  }, 60_000);
});
