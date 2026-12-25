// The session in a tab, driven by the server's StepView: start, resume, takeover, the quiz, problems
// with answers, pages that were out of date, lost tokens, typed ids, the device check and retries.
import { describe, expect, it, vi } from 'vitest';
import { apiError, ERROR_MESSAGES, type StepRequest } from '@river/shared';
import { MockServer } from '../../dev/screens-mock-server.js';
import { fixtureConfig } from '../../dev/screens-fixtures.js';
import { AWAY_NOTICE_MS, idMessages, NOTICES } from '../../src/session/controller.js';
import { loadDraft, loadToken, saveDraft } from '../../src/session/storage.js';
import { controllerFor, mockServer, where } from '../helpers.js';

const timing = { shownAt: 1, doneAt: 2 };
const consent: StepRequest = { step: 'consent', agreed: true, timing };
const pre: StepRequest = { step: 'pre', answers: { age: 30, gender: 'woman', gender_self: null }, timing };

describe('starting', () => {
  it('opens the session for the link and keeps the token for the study', async () => {
    const server = mockServer();
    const controller = controllerFor(server);
    expect(where(controller)).toBe('opening');
    await controller.start();
    expect(where(controller)).toBe('consent');
    expect(loadToken('pilot-prolific')).toBe('token-1');
    expect(server.calls[0]!.body).toMatchObject({ study: 'pilot-prolific', tab: 'tab-1', device: { width: 1280 } });
  });

  it('sends the kept token back when the link is opened again, and none the first time', async () => {
    const server = mockServer();
    const first = controllerFor(server);
    await first.start();
    expect(server.calls[0]!.auth).toBeNull();
    const again = controllerFor(server);
    await again.start();
    expect(server.calls[1]!).toMatchObject({ method: 'create', auth: { token: 'token-1', tab: 'tab-1' } });
  });

  it('resumes on the same step after a refresh and says so', async () => {
    const server = mockServer();
    const first = controllerFor(server);
    await first.start();
    await first.submit(consent);
    expect(where(first)).toBe('pre');

    const again = controllerFor(server);
    await again.start();
    expect(where(again)).toBe('pre');
    expect(again.getState().notice).toBe(NOTICES.resumed);
  });

  it('does not say so after a quick refresh, only after a minute away or in a new tab', async () => {
    const server = mockServer();
    const first = controllerFor(server);
    await first.start();
    await first.submit(consent);

    const quick = controllerFor(server, { lastShownAt: Date.now() - 5_000 });
    await quick.start();
    expect(where(quick)).toBe('pre');
    expect(quick.getState().notice).toBeNull();

    const later = controllerFor(server, { lastShownAt: Date.now() - AWAY_NOTICE_MS - 1_000 });
    await later.start();
    expect(later.getState().notice).toBe(NOTICES.resumed);

    const newTab = controllerFor(server, { lastShownAt: null, tab: 'tab-2' });
    await newTab.start();
    expect(newTab.getState().notice).toBe(NOTICES.resumed);
  });

  it('says nothing about coming back at the first step, or when the tab takes the session back', async () => {
    const server = mockServer();
    const first = controllerFor(server);
    await first.start();
    expect(first.getState().notice).toBeNull();
    await first.submit(consent);
    await controllerFor(server, { tab: 'tab-2' }).start();
    await first.submit(pre);
    expect(where(first)).toBe('taken_over');
    await first.takeBack();
    expect(where(first)).toBe('pre');
    expect(first.getState().notice).toBeNull();
  });

  it('shows a link without ids as not complete, with the reasons', async () => {
    const controller = controllerFor(mockServer('pilot-sona'), { query: '' });
    // The SONA fixture's platform reads ids from the link, so there is no field to type into.
    await controller.start();
    const { screen } = controller.getState();
    expect(screen.name).toBe('error');
    if (screen.name === 'error') {
      expect(screen.title).toBe('This study link is not complete');
      expect(screen.lines[0]).toContain('missing');
    }
  });
});

describe('a lab study', () => {
  it('keeps its drafts with the tab, and removes what the person before left', async () => {
    saveDraft('s-earlier', 'post', { strategy: 'the last person' });
    localStorage.setItem('river:drafts-of', 's-earlier');
    const controller = controllerFor(mockServer('lab'), { studyId: 'lab', query: '?participant=P013' });
    await controller.start();
    const { screen } = controller.getState();
    const sessionId = screen.name === 'step' ? screen.session.sessionId : '';
    expect(loadDraft('s-earlier', 'post')).toBeNull();
    saveDraft(sessionId, 'pre', { age: '30' });
    expect(sessionStorage.getItem(`river:draft:${sessionId}:pre`)).not.toBeNull();
    expect(localStorage.getItem(`river:draft:${sessionId}:pre`)).toBeNull();
  });

  it('asks for the typed id, starts with it and puts it in the address for a refresh', async () => {
    const replaceQuery = vi.fn();
    const controller = controllerFor(mockServer('lab'), { studyId: 'lab', query: '', replaceQuery });
    await controller.start();
    const { screen } = controller.getState();
    expect(screen.name).toBe('typed_id');
    if (screen.name !== 'typed_id') return;
    expect(screen.field).toEqual({ param: 'participant', label: 'Participant ID' });
    expect(screen.error).toBeNull();

    await controller.startWithTypedId(screen.field, '  P012 ');
    expect(where(controller)).toBe('consent');
    expect(replaceQuery).toHaveBeenCalledWith('?participant=P012');
  });

  it('tells the researcher, not the participant, when a typed id is not right', async () => {
    const server = mockServer('lab');
    const controller = controllerFor(server, { studyId: 'lab', query: '' });
    await controller.start();
    const first = controller.getState().screen;
    if (first.name !== 'typed_id') throw new Error('expected the typed id screen');
    const { platform } = fixtureConfig('lab');
    const idError = { problem: 'malformed' as const, param: 'participant', message: 'The participant id does not look right. Please ask the researcher to type it again.', detail: '' };
    server.failNext({ ok: false, kind: 'api', status: 400, error: apiError('bad_link', { idErrors: [idError], platform }) });
    await controller.startWithTypedId(first.field, 'P 12');
    const { screen } = controller.getState();
    expect(screen.name === 'typed_id' && screen.error).toBe(
      'This ID does not look right. It may use letters, digits, hyphens and underscores. Please check it and type it again.',
    );
  });
});

describe('what is wrong with the link', () => {
  it('says once what to do when every id needs the same', () => {
    const missing = (param: string, label: string) => ({ problem: 'missing' as const, param, detail: '', message: `The ${label} is missing. Please open the study again from Prolific.` });
    expect(idMessages([missing('PROLIFIC_PID', 'Prolific ID'), missing('STUDY_ID', 'Prolific study ID')], 'fallback')).toEqual([
      'The Prolific ID is missing.',
      'The Prolific study ID is missing.',
      'Please open the study again from Prolific.',
    ]);
  });

  it('keeps a single message whole, and messages with different endings as they are', () => {
    const one = { problem: 'missing' as const, param: 'id', detail: '', message: 'The SONA ID is missing. Please open the study again from SONA.' };
    expect(idMessages([one], 'fallback')).toEqual([one.message]);
    expect(idMessages([one, { ...one, param: 'x', message: 'The link holds more than one ID.' }], 'fallback')).toEqual([one.message, 'The link holds more than one ID.']);
    expect(idMessages([], 'fallback')).toEqual(['fallback']);
  });
});

describe('another tab', () => {
  it('shows the takeover screen when another tab has the session, and can take it back', async () => {
    const server = mockServer();
    const first = controllerFor(server, { tab: 'tab-1' });
    await first.start();
    const second = controllerFor(server, { tab: 'tab-2' });
    await second.start();

    const result = await first.submit(consent);
    expect(result).toEqual({ ok: true });
    expect(where(first)).toBe('taken_over');

    await first.takeBack();
    expect(where(first)).toBe('consent');
    await second.refresh();
    expect(where(second)).toBe('taken_over');
  });
});

describe('submitting steps', () => {
  it('moves to the step the server gives and clears that step’s draft', async () => {
    const server = mockServer();
    const controller = controllerFor(server);
    await controller.start();
    const sessionId = server.session('token-1')!.sessionId;
    saveDraft(sessionId, 'consent', { any: 1 });
    await controller.submit(consent);
    expect(where(controller)).toBe('pre');
    expect(loadDraft(sessionId, 'consent')).toBeNull();
  });

  it('gives back the server’s problems with the answers and stays on the step', async () => {
    const server = mockServer();
    const controller = controllerFor(server);
    await controller.start();
    await controller.submit(consent);
    const result = await controller.submit({ step: 'pre', answers: { age: 7, gender: 'woman', gender_self: null }, timing });
    expect(result).toEqual({ ok: false, problems: [{ id: 'age', message: 'Please enter a number from 18 to 100.' }] });
    expect(where(controller)).toBe('pre');
  });

  it('brings an out-of-date page up to date with the server’s words', async () => {
    const server = mockServer();
    const controller = controllerFor(server);
    await controller.start();
    await controller.submit(consent);
    const result = await controller.submit(consent);
    expect(result).toEqual({ ok: true });
    expect(where(controller)).toBe('pre');
    expect(controller.getState().notice).toBe('This page was out of date, so it has been brought up to date.');
  });

  it('opens the session again when the server no longer knows the token', async () => {
    const server = mockServer();
    const controller = controllerFor(server);
    await controller.start();
    server.sessions.clear();
    await controller.submit(consent);
    await vi.waitFor(() => expect(server.calls.filter((c) => c.method === 'create')).toHaveLength(2));
    await vi.waitFor(() => expect(where(controller)).toBe('consent'));
    expect(server.sessions.size).toBe(1);
    expect(loadToken('pilot-prolific')).toBe([...server.sessions.keys()][0]);
  });

  it('keeps the answers and says so when the server fails', async () => {
    const server = mockServer();
    const controller = controllerFor(server);
    await controller.start();
    server.failNext(MockServer.error('server'));
    const result = await controller.submit(consent);
    expect(result).toEqual({ ok: false, problems: [{ id: '', message: 'Something went wrong on our side. Please try again in a moment.' }] });
    expect(where(controller)).toBe('consent');
  });

  it('says what failed in plain words, without repeating itself, when the server has a problem', async () => {
    const server = mockServer();
    const controller = controllerFor(server);
    await controller.start();
    server.failNext(MockServer.error('server'));
    await controller.refresh();
    const { screen } = controller.getState();
    expect(screen).toMatchObject({
      name: 'error',
      title: 'The server had a problem',
      lines: ['Something went wrong on our side. Please try again in a moment.', 'Nothing you have done is lost.'],
      canRetry: true,
    });
  });

  it('ends on the done screen when consent is declined', async () => {
    const controller = controllerFor(mockServer());
    await controller.start();
    await controller.submit({ step: 'consent', agreed: false, timing });
    const { screen } = controller.getState();
    expect(screen.name === 'step' && screen.session.step === 'done' && screen.session.finish.outcome).toBe('declined');
  });
});

describe('the quiz', () => {
  async function atQuiz(failingQuizTries: number, server = mockServer('pilot-prolific', { failingQuizTries })) {
    const controller = controllerFor(server);
    await controller.start();
    await controller.submit(consent);
    await controller.submit(pre);
    await controller.submit({ step: 'instructions', pages: [{ id: 'field', seconds: 3 }], timing });
    expect(where(controller)).toBe('quiz');
    return controller;
  }
  const quiz: StepRequest = { step: 'quiz', answers: { rule_moving: 'one_square' }, timing };

  it('stays on the quiz with feedback after a wrong try, then goes on when it passes', async () => {
    const controller = await atQuiz(1);
    await controller.submit(quiz);
    const { screen } = controller.getState();
    expect(screen.name === 'step' && screen.session.step === 'quiz' && screen.session.quiz).toMatchObject({
      attemptsUsed: 1,
      attemptsLeft: 1,
      last: { passed: false },
    });
    await controller.submit(quiz);
    expect(where(controller)).toBe('practice');
  });

  it('keeps each try’s answers while the session is on the quiz, and forgets them once it moves on', async () => {
    const controller = await atQuiz(1);
    const { screen } = controller.getState();
    const sessionId = screen.name === 'step' ? screen.session.sessionId : '';
    saveDraft(sessionId, 'quiz:0', quiz.answers);
    await controller.submit(quiz);
    expect(where(controller)).toBe('quiz');
    expect(loadDraft(sessionId, 'quiz:0')).toEqual(quiz.answers);
    await controller.submit(quiz);
    expect(where(controller)).toBe('practice');
    expect(loadDraft(sessionId, 'quiz:0')).toBeNull();
  });

  it('moves to done with failed_quiz when the last try fails', async () => {
    const controller = await atQuiz(2);
    await controller.submit(quiz);
    await controller.submit(quiz);
    const { screen } = controller.getState();
    expect(screen.name === 'step' && screen.session.step === 'done' && screen.session.finish.outcome).toBe('failed_quiz');
  });

  it('does not use up a second try when the answer to the first is lost and it is sent again', async () => {
    vi.useFakeTimers();
    try {
      // Two tries, both of which fail: a second grading of the first would end the session.
      const server = mockServer('pilot-prolific', { failingQuizTries: 2 });
      const controller = await atQuiz(2, server);
      // The first try is graded, but its answer never arrives; the controller sends it again, with the same attempt.
      server.loseAnswers(1);
      const sent = controller.submit({ ...quiz, attempt: 1 });
      await vi.advanceTimersByTimeAsync(1_000);
      await sent;
      const submissions = server.calls.filter((c) => c.method === 'submit' && (c.body as StepRequest).step === 'quiz');
      expect(submissions.map((c) => (c.body as { attempt?: number }).attempt)).toEqual([1, 1]);
      const { screen } = controller.getState();
      // Still on the quiz with one try left, and the feedback of the try that was graded.
      expect(screen.name === 'step' && screen.session.step === 'quiz' && screen.session.quiz).toMatchObject({ attemptsUsed: 1, attemptsLeft: 1, last: { passed: false } });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('questions on several pages', () => {
  it('sends a finished page, tries again after a network error, and stays on the step', async () => {
    vi.useFakeTimers();
    try {
      const base = fixtureConfig('pilot-prolific');
      const paged = base.questions.pre.map((q, i) => ({ ...q, page: i === 0 ? 1 : 2 }));
      const server = mockServer('pilot-prolific', { config: { ...base, questions: { ...base.questions, pre: paged } } });
      const controller = controllerFor(server);
      await controller.start();
      await controller.submit(consent);
      const first = paged[0]!;
      const answer = pre.step === 'pre' ? pre.answers[first.id] : null;
      server.failNext(MockServer.network());
      const sent = controller.submit({ step: 'pre', answers: { [first.id]: answer ?? null }, page: 1, timing });
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(sent).resolves.toEqual({ ok: true });
      const pages = server.calls.filter((c) => c.method === 'submit' && (c.body as StepRequest).step === 'pre');
      expect(pages.map((c) => (c.body as { page?: number }).page)).toEqual([1, 1]);
      const { screen } = controller.getState();
      expect(screen.name === 'step' && screen.session.step).toBe('pre');
      expect(screen.name === 'step' && screen.session.step === 'pre' && screen.session.saved).toEqual({ [first.id]: answer });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('when the server cannot be reached', () => {
  it('tries again quietly with growing pauses, says so, and goes on once it answers', async () => {
    vi.useFakeTimers();
    const server = mockServer();
    server.failNext(MockServer.network(), MockServer.network());
    const controller = controllerFor(server);
    const started = controller.start();

    await vi.advanceTimersByTimeAsync(0);
    expect(controller.getState().reconnecting).toMatchObject({ attempt: 1 });
    expect(where(controller)).toBe('opening');
    await vi.advanceTimersByTimeAsync(1000);
    expect(controller.getState().reconnecting).toMatchObject({ attempt: 2 });
    await vi.advanceTimersByTimeAsync(1999);
    expect(server.calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    await started;
    expect(server.calls).toHaveLength(3);
    expect(controller.getState().reconnecting).toBeNull();
    expect(where(controller)).toBe('consent');
  });

  it('tries at once when asked to', async () => {
    vi.useFakeTimers();
    const server = mockServer();
    server.failNext(MockServer.network());
    const controller = controllerFor(server);
    const started = controller.start();
    await vi.advanceTimersByTimeAsync(0);
    controller.retryNow();
    await started;
    expect(where(controller)).toBe('consent');
  });

  it('retries a step submission without losing it', async () => {
    vi.useFakeTimers();
    const server = mockServer();
    const controller = controllerFor(server);
    await controller.start();
    server.failNext(MockServer.network());
    const sent = controller.submit(consent);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(sent).resolves.toEqual({ ok: true });
    expect(where(controller)).toBe('pre');
    expect(server.calls.filter((c) => c.method === 'submit')).toHaveLength(2);
  });

  it('shows the paused screen for a paused study', async () => {
    const server = mockServer();
    server.failNext(MockServer.error('study_paused', 503));
    const controller = controllerFor(server);
    await controller.start();
    expect(controller.getState().screen).toEqual({ name: 'paused', message: ERROR_MESSAGES.study_paused, why: null, platform: null });
    await controller.retry();
    expect(where(controller)).toBe('consent');
  });

  it('passes on why the study is not open and its platform, for the words on the paused screen', async () => {
    const server = mockServer();
    const { platform } = fixtureConfig('pilot-prolific');
    server.failNext({ ok: false, kind: 'api', status: 503, error: apiError('study_paused', { why: 'paused', platform }) });
    const controller = controllerFor(server);
    await controller.start();
    expect(controller.getState().screen).toEqual({ name: 'paused', message: ERROR_MESSAGES.study_paused, why: 'paused', platform });
  });
});

const PHONE = { width: 390, height: 800, mobile: true, pointer: 'coarse' } as const;

describe('the device check', () => {
  it('stops a phone with what to do, from the server’s answer, and the session stays where it is', async () => {
    const server = mockServer();
    const controller = controllerFor(server, { device: () => ({ ...PHONE }) });
    await controller.start();
    const { screen } = controller.getState();
    expect(screen.name).toBe('device');
    // Only what cannot be fixed on the phone: making its window wider is no help.
    if (screen.name === 'device') {
      expect(screen.problems.map((p) => p.kind)).toEqual(['mobile']);
      expect(screen.session.step).toBe('consent');
    }
    expect(server.session('token-1')).toMatchObject({ step: 'consent', outcome: null });
  });

  it('takes the device problems from the server’s answer to the link', async () => {
    const server = mockServer();
    const create = server.create.bind(server);
    // The server's word wins over what this browser would work out for itself.
    server.create = async (request) => {
      const result = await create(request);
      if (result.ok) result.value.deviceProblems = [{ kind: 'mobile', canFix: false, message: 'Please open this link on a computer.' }];
      return result;
    };
    const controller = controllerFor(server);
    await controller.start();
    expect(where(controller)).toBe('device');
  });

  it('lets the same link go on from a computer after a phone, at the same step', async () => {
    const server = mockServer();
    const desktop = controllerFor(server);
    await desktop.start();
    await desktop.submit(consent);
    const phone = controllerFor(server, { device: () => ({ ...PHONE }), tab: 'tab-2' });
    await phone.start();
    const { screen } = phone.getState();
    expect(screen.name === 'device' && screen.session.step).toBe('pre');

    const computer = controllerFor(server, { tab: 'tab-3' });
    await computer.start();
    expect(where(computer)).toBe('pre');
  });

  it('stops a phone in the game too, but not for the questions after it or the done screen', async () => {
    const steps = ['game', 'post', 'done'] as const;
    const server = mockServer('pilot-prolific', { config: { ...fixtureConfig('pilot-prolific'), steps: ['waiting', ...steps] } });
    const desktop = controllerFor(server);
    await desktop.start();
    server.seat('token-1');
    const inGame = controllerFor(server, { device: () => ({ ...PHONE }) });
    await inGame.start();
    expect(where(inGame)).toBe('device');
    server.endGame('token-1');
    const after = controllerFor(server, { device: () => ({ ...PHONE }) });
    await after.start();
    expect(where(after)).toBe('post');
  });

  it('waits for a narrow window to be made wider at the first step, then goes on by itself', async () => {
    let width = 700;
    const controller = controllerFor(mockServer(), { device: () => ({ width, height: 800, mobile: false, pointer: 'fine' }) });
    await controller.start();
    expect(where(controller)).toBe('device_check');
    controller.recheckDevice();
    expect(where(controller)).toBe('device_check');
    width = 1000;
    controller.recheckDevice();
    expect(where(controller)).toBe('consent');
  });

  it('does not hold back a narrow window after the first step', async () => {
    const server = mockServer();
    await controllerFor(server).start().then(() => undefined);
    const first = controllerFor(server);
    await first.start();
    await first.submit(consent);
    const narrow = controllerFor(server, { device: () => ({ width: 700, height: 800, mobile: false, pointer: 'fine' }) });
    await narrow.start();
    expect(where(narrow)).toBe('pre');
  });
});

describe('the queue and the game', () => {
  it('enters the game from the seated ticket and refreshes when it ends', async () => {
    const server = mockServer('pilot-prolific', { config: { ...fixtureConfig('pilot-prolific'), steps: ['waiting', 'game', 'post', 'done'] } });
    const controller = controllerFor(server);
    await controller.start();
    expect(where(controller)).toBe('waiting');
    const ticket = server.seat('token-1');
    controller.enterGame(ticket);
    const { screen } = controller.getState();
    expect(screen.name === 'step' && screen.session.step === 'game' && screen.session.game).toEqual(ticket);
    server.endGame('token-1');
    await controller.refresh();
    expect(where(controller)).toBe('post');
  });

  it('leaves the game screen as it is while the session is still at the game, and follows it once it moves on', async () => {
    const server = mockServer('pilot-prolific', { config: { ...fixtureConfig('pilot-prolific'), steps: ['waiting', 'game', 'post', 'done'] } });
    const controller = controllerFor(server);
    await controller.start();
    controller.enterGame(server.seat('token-1'));
    const inGame = controller.getState().screen;
    const heard = vi.fn();
    controller.subscribe(heard);
    // Asked while the results are being saved: the same game, so the same screen (the game does not join again).
    await controller.afterRefusedGame();
    await controller.afterRefusedGame();
    expect(controller.getState().screen).toBe(inGame);
    expect(heard).not.toHaveBeenCalled();
    // The server has saved the end and moved the session on: the questions after the game, saying the game is over.
    server.endGame('token-1');
    await controller.afterRefusedGame();
    expect(where(controller)).toBe('post');
    expect(controller.getState().notice).toBe(NOTICES.gameOver);
  });
});

describe('a takeover seen without a press', () => {
  it('says so when the old tab asks quietly, and changes nothing otherwise', async () => {
    const server = mockServer();
    const first = controllerFor(server);
    await first.start();
    await first.checkTakeover();
    expect(where(first)).toBe('consent');
    const second = controllerFor(server, { tab: 'tab-2' });
    await second.start();
    expect(where(first)).toBe('consent');
    await first.checkTakeover();
    expect(where(first)).toBe('taken_over');
    expect(where(second)).toBe('consent');
  });

  it('leaves the waiting room, the game and the done screen to their own news', async () => {
    const server = mockServer();
    const first = controllerFor(server);
    await first.start();
    const calls = server.calls.length;
    first.enterGame({ roomId: 'r1', gameId: 'g1', seat: 1 });
    await first.checkTakeover();
    expect(server.calls.length).toBe(calls);
  });

  it('is told when another tab of this browser opens the study', async () => {
    const { markOpened, onOpenedElsewhere } = await import('../../src/session/storage.js');
    const heard = vi.fn();
    const stop = onOpenedElsewhere('pilot-prolific', heard);
    markOpened('pilot-prolific', 'tab-2', 1);
    // This tab's own write is not an event; another tab's is.
    expect(heard).not.toHaveBeenCalled();
    window.dispatchEvent(new StorageEvent('storage', { key: 'river:opened:pilot-prolific', newValue: 'tab-2 1' }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'river:opened:other-study', newValue: 'tab-2 1' }));
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
  });
});
