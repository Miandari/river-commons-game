import { rmSync } from 'node:fs';
import { firstStep, type ApiError, type DeviceProblem } from '@river/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SessionError } from '../../src/sessions/errors.js';
import { hashToken } from '../../src/sessions/tokens.js';
import { makeConfigDir } from '../helpers/config.js';
import { DESKTOP, freshId, NARROW, newTab, PHONE } from '../helpers/participants.js';
import { openRequest, openSession, seatInGame, serviceHarness, walkTo, type Harness } from '../helpers/sessions.js';

let configDir: string;
beforeAll(() => {
  configDir = makeConfigDir();
});
afterAll(() => rmSync(configDir, { recursive: true, force: true }));

const harness = (): Harness => serviceHarness({ configDir });

/** The ApiError a call fails with. */
function errorOf(call: () => unknown): ApiError {
  try {
    call();
  } catch (error) {
    if (error instanceof SessionError) return error.body;
    throw error;
  }
  throw new Error('expected the call to fail');
}

const LINKS = {
  't-prolific': (id: string) => `?PROLIFIC_PID=${id}&STUDY_ID=${freshId()}&SESSION_ID=${freshId()}`,
  't-sona': (id: string) => `?id=${id}`,
  't-generic': (id: string) => `?pid=${id}`,
  't-lab': (id: string) => `?participant=${id}`,
} as const;

describe.each(Object.entries(LINKS))('a %s link', (study, link) => {
  it('makes a session at the first step and resumes it when opened again', () => {
    const h = harness();
    const id = freshId();
    const first = openSession(h, study, { query: link(id) });
    expect(first.opened).toMatchObject({ resumed: false, deviceProblems: [], session: { step: 'consent' } });
    const record = h.sessions.get(first.sessionId)!;
    expect(record).toMatchObject({ studyId: study, participantId: id, step: 'consent', outcome: null, opens: 1 });
    expect(first.sessionId).not.toContain(id);

    walkTo(h, first, 'instructions');
    const again = openSession(h, study, { query: link(id), tab: newTab() });
    expect(again.sessionId).toBe(first.sessionId);
    expect(again.opened).toMatchObject({ resumed: true, session: { step: 'instructions' } });
    expect(h.sessions.get(first.sessionId)!.opens).toBe(2);
  });

  it('refuses a link without the id, saying what is wrong', () => {
    const h = harness();
    const error = errorOf(() => h.sessions.open(openRequest(h.catalog, study, { query: '' }), null));
    expect(error.error).toBe('bad_link');
    expect(error.idErrors![0]).toMatchObject({ problem: 'missing' });
    expect(error.platform).toMatchObject({ kind: h.catalog.requireStudy(study).study.platform.kind, idSource: study === 't-lab' ? 'typed' : 'link' });
    expect(h.db.sqlite.prepare('SELECT COUNT(*) FROM sessions').pluck().get()).toBe(0);
  });

  it('refuses a placeholder the platform never filled in', () => {
    const h = harness();
    const error = errorOf(() => h.sessions.open(openRequest(h.catalog, study, { query: link('%SURVEY_CODE%') }), null));
    expect(error).toMatchObject({ error: 'bad_link', idErrors: [{ problem: 'placeholder' }] });
  });

  it('refuses an id with characters an id cannot have', () => {
    const h = harness();
    const error = errorOf(() => h.sessions.open(openRequest(h.catalog, study, { query: link('bad id!') }), null));
    expect(error).toMatchObject({ error: 'bad_link', idErrors: [{ problem: 'malformed' }] });
  });
});

describe('opening a link', () => {
  it('refuses a Prolific link whose placeholders were never filled in', () => {
    const h = harness();
    const query = '?PROLIFIC_PID={{%PROLIFIC_PID%}}&STUDY_ID={{%STUDY_ID%}}&SESSION_ID={{%SESSION_ID%}}';
    const error = errorOf(() => h.sessions.open(openRequest(h.catalog, 't-prolific', { query }), null));
    expect(error.error).toBe('bad_link');
    expect(error.idErrors!.map((e) => e.problem)).toEqual(['placeholder', 'placeholder', 'placeholder']);
    expect(error.idErrors![0]!.message).toBe('The link holds a placeholder instead of your Prolific ID. Please open the study again from Prolific.');
  });

  it('refuses a study that does not exist', () => {
    const h = harness();
    expect(errorOf(() => h.sessions.open({ study: 'nope', query: '?x=1', device: DESKTOP, tab: 't' }, null)).error).toBe('unknown_study');
  });

  it('keeps platform ids in the sessions table only', () => {
    const h = harness();
    const id = freshId();
    const p = openSession(h, 't-prolific', { query: LINKS['t-prolific'](id) });
    walkTo(h, p, 'waiting');
    const elsewhere = h.db.sqlite
      .prepare(`SELECT 'steps' AS t, data_json AS v FROM steps UNION ALL SELECT 'connections', detail_json FROM connections UNION ALL SELECT 'answers', value_json FROM answers`)
      .all() as { t: string; v: string | null }[];
    expect(elsewhere.filter((row) => row.v?.includes(id))).toEqual([]);
  });

  it('updates the other Prolific ids when the participant comes back with a new submission', () => {
    const h = harness();
    const id = freshId();
    const p = openSession(h, 't-prolific', { query: `?PROLIFIC_PID=${id}&STUDY_ID=${'a'.repeat(24)}&SESSION_ID=${'b'.repeat(24)}` });
    openSession(h, 't-prolific', { query: `?PROLIFIC_PID=${id}&STUDY_ID=${'a'.repeat(24)}&SESSION_ID=${'c'.repeat(24)}` });
    expect(h.sessions.get(p.sessionId)!.platformIds).toEqual({ STUDY_ID: 'a'.repeat(24), SESSION_ID: 'c'.repeat(24) });
  });

  it('starts at the waiting step when a study switches every optional step off', () => {
    const h = harness();
    const p = openSession(h, 't-quick');
    expect(p.opened.session.step).toBe('waiting');
    expect(h.sessions.get(p.sessionId)!.queueArrivedAt).toBe(h.clock.t);
  });
});

describe('tokens', () => {
  it('are stored as hashes only', () => {
    const h = harness();
    const p = openSession(h, 't-lab');
    const stored = h.db.sqlite.prepare('SELECT token_hash FROM session_tokens').pluck().all();
    expect(stored).toEqual([hashToken(p.token)]);
    expect(JSON.stringify(h.db.sqlite.prepare('SELECT * FROM sessions').all())).not.toContain(p.token);
  });

  it('stay the same for a browser that already holds one, and a new browser gets its own', () => {
    const h = harness();
    const query = LINKS['t-lab'](freshId());
    const p = openSession(h, 't-lab', { query });
    expect(openSession(h, 't-lab', { query, tab: p.tab, token: p.token }).token).toBe(p.token);
    const other = openSession(h, 't-lab', { query });
    expect(other.token).not.toBe(p.token);
    // Both belong to the session; the tab decides which browser may go on.
    expect(errorOf(() => h.sessions.view(p.token, p.tab)).error).toBe('taken_over');
    expect(h.sessions.view(other.token, other.tab).sessionId).toBe(p.sessionId);
  });

  it('that are unknown get no_session', () => {
    const h = harness();
    expect(errorOf(() => h.sessions.view('not-a-token', 't')).error).toBe('no_session');
    expect(errorOf(() => h.sessions.view(null, 't')).error).toBe('no_session');
  });

  it('need the tab id on every request', () => {
    const h = harness();
    const p = openSession(h, 't-lab');
    expect(errorOf(() => h.sessions.view(p.token, null))).toMatchObject({ error: 'invalid', message: 'The page did not say which tab it is open in. Please reload the page.' });
  });
});

describe('a second tab', () => {
  it('takes over: the older tab is told so, and the rooms hear about it', () => {
    const h = harness();
    const heard: unknown[] = [];
    h.sessions.events.on('takeover', (e) => heard.push(e));
    const query = LINKS['t-sona'](freshId());
    const first = openSession(h, 't-sona', { query });
    walkTo(h, first, 'pre');
    const second = openSession(h, 't-sona', { query, token: first.token });
    expect(heard).toEqual([{ sessionId: first.sessionId, tab: second.tab, previousTab: first.tab }]);

    expect(errorOf(() => h.sessions.view(first.token, first.tab))).toMatchObject({ error: 'taken_over', message: 'The study is now open in another tab or window. Please go on there.' });
    const consent = { step: 'consent' as const, agreed: true, timing: { shownAt: 1, doneAt: 2 } };
    expect(errorOf(() => h.sessions.submitStep(first.token, first.tab, consent)).error).toBe('taken_over');
    expect(h.sessions.view(second.token, second.tab).step).toBe('pre');
    expect(h.sessions.isCurrentTab(first.sessionId, first.tab)).toBe(false);
    expect(h.sessions.isCurrentTab(first.sessionId, second.tab)).toBe(true);

    // The first tab can take it back by opening the link again.
    openSession(h, 't-sona', { query, tab: first.tab, token: first.token });
    expect(h.sessions.view(first.token, first.tab).step).toBe('pre');
    expect(heard).toHaveLength(2);
    expect(h.db.connections.forSession(first.sessionId).filter((c) => c.kind === 'takeover')).toHaveLength(2);
  });

  it('in the same tab (a refresh) is no takeover', () => {
    const h = harness();
    const heard: unknown[] = [];
    h.sessions.events.on('takeover', (e) => heard.push(e));
    const query = LINKS['t-lab'](freshId());
    const p = openSession(h, 't-lab', { query });
    openSession(h, 't-lab', { query, tab: p.tab });
    expect(heard).toEqual([]);
  });
});

describe('the device check', () => {
  const deviceRows = (h: Harness, sessionId: string) => h.db.connections.forSession(sessionId).filter((c) => c.kind === 'device');

  it('reports a window that is too narrow without ending the session', () => {
    const h = harness();
    const p = openSession(h, 't-prolific', { device: NARROW });
    expect(p.opened.session.step).toBe('consent');
    expect(p.opened.deviceProblems).toEqual([expect.objectContaining({ kind: 'narrow', canFix: true })]);
    expect(h.sessions.get(p.sessionId)!.deviceProblems).toHaveLength(1);
    expect(deviceRows(h, p.sessionId)).toEqual([
      expect.objectContaining({ place: 'http', detail: { problems: ['narrow'], canFix: true, tab: p.tab, device: NARROW } }),
    ]);
  });

  it('never ends a new session on a phone: it stays at its first step, and the refusal is logged', () => {
    const h = harness();
    const ended: unknown[] = [];
    h.sessions.events.on('ended', (e) => ended.push(e));
    const p = openSession(h, 't-prolific', { device: PHONE });
    expect(p.opened.session.step).toBe(firstStep(h.catalog.requireStudy('t-prolific').study.steps));
    expect(p.opened.deviceProblems.map((d: DeviceProblem) => d.kind)).toEqual(['mobile', 'narrow']);
    expect(h.sessions.get(p.sessionId)).toMatchObject({ step: 'consent', outcome: null, endedAt: null });
    expect(ended).toEqual([]);
    expect(deviceRows(h, p.sessionId)).toEqual([
      expect.objectContaining({ place: 'http', gameId: null, detail: { problems: ['mobile', 'narrow'], canFix: false, tab: p.tab, device: PHONE } }),
    ]);
  });

  it('lets a participant who opened the link on a phone go on from the same link on a computer', () => {
    const h = harness();
    const query = LINKS['t-prolific'](freshId());
    const phone = openSession(h, 't-prolific', { device: PHONE, query });
    const computer = openSession(h, 't-prolific', { device: DESKTOP, query });
    expect(computer.sessionId).toBe(phone.sessionId);
    expect(computer.opened).toMatchObject({ resumed: true, deviceProblems: [], session: { step: 'consent' } });
    walkTo(h, computer, 'quiz');
    // Back on the phone: told again, logged again, and still where it was.
    const again = openSession(h, 't-prolific', { device: PHONE, query });
    expect(again.opened.session.step).toBe('quiz');
    expect(deviceRows(h, phone.sessionId)).toHaveLength(2);
    // Only the device the link was first opened on is kept with the session.
    expect(h.sessions.get(phone.sessionId)).toMatchObject({ device: PHONE, outcome: null });
  });

  it('never ends a session that is already under way', () => {
    const h = harness();
    const query = LINKS['t-lab'](freshId());
    const p = openSession(h, 't-lab', { query });
    walkTo(h, p, 'quiz');
    const again = openSession(h, 't-lab', { query, device: PHONE });
    expect(again.opened.session.step).toBe('quiz');
    expect(again.opened.deviceProblems.map((d: DeviceProblem) => d.kind)).toEqual(['mobile', 'narrow']);
  });

  it('never lets a phone take the session from the computer at a step that needs one: waiting, playing, or before', () => {
    const h = harness();
    const heard: unknown[] = [];
    h.sessions.events.on('takeover', (e) => heard.push(e));
    const query = LINKS['t-prolific'](freshId());
    const computer = openSession(h, 't-prolific', { query });
    walkTo(h, computer, 'quiz');
    const atQuiz = openSession(h, 't-prolific', { query, device: PHONE });
    expect(atQuiz.opened.session.step).toBe('quiz');
    walkTo(h, computer, 'waiting');
    openSession(h, 't-prolific', { query, device: PHONE });
    seatInGame(h, [computer]);
    const inGame = openSession(h, 't-prolific', { query, device: PHONE });
    expect(inGame.opened).toMatchObject({ resumed: true, session: { step: 'game' }, deviceProblems: [expect.objectContaining({ kind: 'mobile' }), expect.anything()] });

    // The computer's tab keeps the session: no takeover, its requests and room joins go on.
    expect(heard).toEqual([]);
    expect(h.sessions.isCurrentTab(computer.sessionId, computer.tab)).toBe(true);
    expect(h.sessions.forGame(computer.token, computer.tab).seat).toBe(1);
    expect(errorOf(() => h.sessions.view(inGame.token, inGame.tab)).error).toBe('taken_over');
    const rows = h.db.connections.forSession(computer.sessionId);
    expect(rows.filter((c) => c.kind === 'takeover')).toEqual([]);
    // Each open is still counted and logged, with the device's problems.
    expect(h.sessions.get(computer.sessionId)).toMatchObject({ opens: 4, tab: computer.tab });
    expect(deviceRows(h, computer.sessionId)).toHaveLength(3);
    expect(rows.filter((c) => c.kind === 'open').map((c) => c.detail?.keptTab ?? false)).toEqual([false, true, true, true]);
  });

  it('lets a phone take over for the questions after the game, and a narrow window on a computer take over at any step', () => {
    const h = harness();
    const heard: Array<{ tab: string }> = [];
    h.sessions.events.on('takeover', (e) => heard.push(e));
    const query = LINKS['t-prolific'](freshId());
    const computer = openSession(h, 't-prolific', { query });
    walkTo(h, computer, 'quiz');
    const narrow = openSession(h, 't-prolific', { query, device: NARROW, token: computer.token });
    expect(heard.map((e) => e.tab)).toEqual([narrow.tab]);
    walkTo(h, narrow, 'waiting');
    seatInGame(h, [narrow]);
    expect(h.sessions.gameEnded(narrow.sessionId, 'completed')).toBe('post');
    const phone = openSession(h, 't-prolific', { query, device: PHONE });
    expect(heard.map((e) => e.tab)).toEqual([narrow.tab, phone.tab]);
    expect(h.sessions.view(phone.token, phone.tab).step).toBe('post');
  });

  it('logs nothing for a device that is fine', () => {
    const h = harness();
    const p = openSession(h, 't-prolific', { device: DESKTOP });
    expect(deviceRows(h, p.sessionId)).toEqual([]);
  });
});

describe('a paused study', () => {
  it('takes no new participants, while those already in go on', () => {
    const h = harness();
    const query = LINKS['t-generic'](freshId());
    const before = openSession(h, 't-generic', { query });
    expect(h.sessions.pauseStudy('t-generic')).toBe(true);
    expect(h.sessions.isPaused('t-generic')).toBe(true);

    expect(errorOf(() => openSession(h, 't-generic'))).toMatchObject({
      error: 'study_paused',
      message: 'The study is paused for now.',
      why: 'paused',
      platform: { kind: 'generic', name: 'Example panel' },
    });
    expect(openSession(h, 't-generic', { query, tab: before.tab }).sessionId).toBe(before.sessionId);
    expect(walkTo(h, before, 'waiting').step).toBe('waiting');
    // Other studies are not paused.
    expect(openSession(h, 't-lab').opened.resumed).toBe(false);

    expect(h.sessions.resumeStudy('t-generic')).toBe(true);
    expect(openSession(h, 't-generic').opened.resumed).toBe(false);
    expect(h.sessions.pauseStudy('no-such-study')).toBe(false);
  });

  it('is what everyone new sees once the server stops taking participants', () => {
    const h = harness();
    const query = LINKS['t-lab'](freshId());
    openSession(h, 't-lab', { query });
    h.sessions.stopAccepting();
    expect(h.sessions.isAccepting).toBe(false);
    expect(errorOf(() => openSession(h, 't-lab'))).toMatchObject({ error: 'study_paused', why: 'restarting', platform: { kind: 'lab' } });
    expect(openSession(h, 't-lab', { query }).opened.resumed).toBe(true);
    // A study the researcher paused says so, also while the server restarts.
    h.sessions.pauseStudy('t-lab');
    expect(errorOf(() => openSession(h, 't-lab')).why).toBe('paused');
  });
});
