// The whole participant flow through the real screens against the mock server: every step from
// consent to the code, a refresh that lands on the same screen with its draft, another tab taking
// over, and the banner while the server is out of reach.
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MockQueue, MockServer } from '../../dev/screens-mock-server.js';
import { Flow } from '../../src/app/Flow.js';
import type { SessionController } from '../../src/session/controller.js';
import { PRACTICE_SUMMARY } from '../stubs/field.js';
import { controllerFor, mockServer } from '../helpers.js';

vi.mock('../../src/field/index.js', () => import('../stubs/field.js'));
vi.mock('../../src/sound/index.js', () => import('../stubs/sound.js'));

async function open(server: MockServer, queue = new MockQueue(), tab = 'tab-1') {
  const controller = controllerFor(server, { tab });
  const view = render(<Flow controller={controller} connectQueue={queue.connect} />);
  await act(() => controller.start());
  return { controller, queue, view };
}

const click = (name: string | RegExp) => act(async () => fireEvent.click(screen.getByRole('button', { name })));
const heading = (name: string) => screen.findByRole('heading', { level: 1, name });

async function passConsentAndPre() {
  await heading('Consent to take part');
  await click('I agree');
  await heading('Before the game');
  fireEvent.change(screen.getByLabelText('How old are you?'), { target: { value: '29' } });
  fireEvent.click(screen.getByLabelText('Woman'));
  await click('Continue');
}

describe('the participant flow', () => {
  it('goes from consent to the completion code', async () => {
    const server = mockServer('pilot-prolific', { failingQuizTries: 1 });
    const { queue, controller } = await open(server);
    await passConsentAndPre();

    // Instructions: every page, the demo playing, then on to the quiz.
    const config = server.options.config;
    await heading(config.instructions[0]!.title);
    for (let page = 1; page < config.instructions.length; page++) {
      await click('Next');
      await heading(config.instructions[page]!.title);
      if (config.instructions[page]!.demo) expect(screen.getByTestId('demo').dataset.playing).toBe('true');
    }
    await click('Go to the quiz');

    // The quiz: a wrong try shows the notes and the tries left, the second passes.
    await heading('Questions about the rules');
    const answerEvery = () => {
      for (const question of config.quiz.questions) {
        const group = screen.getByRole('group', { name: new RegExp(question.text.replace(/[?.()+]/g, '\\$&')) });
        const radios = within(group).getAllByRole('radio') as HTMLInputElement[];
        if (!radios.some((r) => r.checked)) fireEvent.click(radios[0]!);
      }
    };
    answerEvery();
    await click('Check my answers');
    expect(await screen.findByText(/answers were right\. The notes below explain the others\. You have one more try\./)).toBeTruthy();
    expect(screen.getAllByText('Not right on the last try.')).toHaveLength(2);
    answerEvery();
    await click('Check my answers');

    // Practice: the introduction, the round, and its summary sent.
    await heading('Practice round');
    expect(screen.getByText('You can try the game on your own for 1 minute.')).toBeTruthy();
    await click('Start the practice round');
    await click('Finish practice');
    await heading('Waiting for other players');
    const practice = server.session('token-1')!.submitted.find((r) => r.step === 'practice');
    expect(practice).toMatchObject({ summary: PRACTICE_SUMMARY });

    // Waiting: a ready check, Start, seated, the game.
    await act(async () => queue.handlers!.onStatus({ here: 4, needed: 4, smallest: 3, waitedSeconds: 12, maxWaitSeconds: 480, state: 'checking' }));
    await act(async () => queue.handlers!.onReadyCheck({ secondsLeft: 15, players: 4, confirmed: 3, youConfirmed: false }));
    await click('Start');
    expect(queue.sent).toEqual(['ready']);
    await act(async () => queue.handlers!.onSeated(server.seat('token-1')));
    expect(screen.getByTestId('game')).toBeTruthy();
    expect(queue.closed).toBe(true);

    // The game ends; the questions after it, in two pages; then done.
    server.endGame('token-1');
    await click('End the game');
    await heading('After the game');
    fireEvent.change(screen.getByLabelText('How did you decide what to do in the game?'), { target: { value: 'I ate and cleaned.' } });
    fireEvent.click(within(screen.getByRole('group', { name: /remove trash from the river/ })).getByRole('radio', { name: '4' }));
    fireEvent.click(within(screen.getByRole('group', { name: /rely on the other players/ })).getByRole('radio', { name: '5' }));
    fireEvent.keyDown(screen.getByRole('slider'), { key: 'End' });
    await click('Next');
    expect(await screen.findByText('Page 2 of 2')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Rarely'));
    await click('Continue');

    await heading('Thank you');
    expect(screen.getByText('C1RIVER', { selector: '.code' })).toBeTruthy();
    // The first page went to the server as it was done, then every answer with the last.
    const [firstPage, post] = server.session('token-1')!.submitted.filter((r) => r.step === 'post');
    expect(firstPage).toMatchObject({ page: 1, answers: { decided: 'I ate and cleaned.', others_cleaned: 4, others_rely: 5, own_cleaning: 100 } });
    expect(post).not.toHaveProperty('page');
    expect(post).toMatchObject({ answers: { decided: 'I ate and cleaned.', others_cleaned: 4, others_rely: 5, own_cleaning: 100, attention: 'rarely', comments: null } });
    for (const request of server.session('token-1')!.submitted) {
      expect(request.timing.doneAt).toBeGreaterThanOrEqual(request.timing.shownAt);
    }
    controller.dispose();
  });

  it('lands on the same screen with the typed answers after a refresh, and clears them once sent', async () => {
    const server = mockServer();
    const first = await open(server);
    await heading('Consent to take part');
    await click('I agree');
    await heading('Before the game');
    fireEvent.change(screen.getByLabelText('How old are you?'), { target: { value: '41' } });
    first.view.unmount();
    first.controller.dispose();

    const second = await open(server);
    await heading('Before the game');
    expect(screen.getByText('You are back where you left off.')).toBeTruthy();
    expect((screen.getByLabelText('How old are you?') as HTMLInputElement).value).toBe('41');
    fireEvent.click(screen.getByLabelText('Man'));
    await click('Continue');
    await heading(server.options.config.instructions[0]!.title);
    expect(localStorage.getItem('river:draft:s-1:pre')).toBeNull();
    second.controller.dispose();
  });

  it('says calmly that the study is open in another tab, and can go on here', async () => {
    const server = mockServer();
    const first = await open(server, new MockQueue(), 'tab-1');
    await heading('Consent to take part');
    const other = controllerFor(server, { tab: 'tab-2' });
    await other.start();
    await click('I agree');
    await heading('This study is open in another tab');
    await click('Go on in this tab');
    await heading('Consent to take part');
    first.controller.dispose();
  });

  it('shows the takeover screen when the game says another tab took over, and refreshes on interrupted', async () => {
    const server = mockServer();
    const { controller } = await open(server);
    server.session('token-1')!.step = 'waiting';
    await act(() => controller.refresh());
    const ticket = server.seat('token-1');
    await act(async () => controller.enterGame(ticket));
    await click('Take over');
    await heading('This study is open in another tab');

    await click('Go on in this tab');
    expect(screen.getByTestId('game')).toBeTruthy();
    server.release('token-1');
    await click('Interrupt');
    await heading('No group this time');
    controller.dispose();
  });

  it('goes straight to where the session is when the game room refuses this tab, and says the game is over', async () => {
    const server = mockServer();
    const { controller } = await open(server);
    server.session('token-1')!.step = 'waiting';
    await act(() => controller.refresh());
    await act(async () => controller.enterGame(server.seat('token-1')));
    // The game ended while this tab was away, so the room no longer takes it.
    server.endGame('token-1');
    await click('Refuse the join');
    await heading('After the game');
    expect(screen.getByText('The game is over.')).toBeTruthy();
    controller.dispose();
  });

  it('shows the takeover screen when the game room refuses an old tab', async () => {
    const server = mockServer();
    const { controller } = await open(server);
    server.session('token-1')!.step = 'waiting';
    await act(() => controller.refresh());
    await act(async () => controller.enterGame(server.seat('token-1')));
    await controllerFor(server, { tab: 'tab-2' }).start();
    await click('Refuse the join');
    await heading('This study is open in another tab');
    expect(screen.queryByText('The game is over.')).toBeNull();
    controller.dispose();
  });

  it('stops waiting and says so when another tab takes over the waiting room', async () => {
    const server = mockServer();
    const queue = new MockQueue();
    const { controller } = await open(server, queue);
    server.session('token-1')!.step = 'waiting';
    await act(() => controller.refresh());
    await heading('Waiting for other players');
    await act(async () => queue.handlers!.onTakenOver());
    await heading('This study is open in another tab');
    expect(queue.closed).toBe(true);
    controller.dispose();
  });

  it('says that the participant left the waiting room, in the server’s words', async () => {
    const server = mockServer();
    const queue = new MockQueue();
    const { controller } = await open(server, queue);
    server.session('token-1')!.step = 'waiting';
    await act(() => controller.refresh());
    await act(async () => queue.handlers!.onStatus({ here: 2, needed: 4, smallest: 3, waitedSeconds: 40, maxWaitSeconds: 480, state: 'waiting' }));
    await click('Leave the study');
    await click('Leave now');
    expect(queue.sent).toEqual(['leave']);
    server.release('token-1', 'left');
    await act(async () => queue.handlers!.onReleased('no_group'));
    await heading('You left the waiting room');
    expect(screen.getByText('You chose to leave the waiting room, so the study ends here.')).toBeTruthy();
    expect(screen.getByText('You are paid for the time you waited.')).toBeTruthy();
    controller.dispose();
  });

  it('says it is trying to reach the server again, and goes on once it can', async () => {
    vi.useFakeTimers();
    const server = mockServer();
    server.failNext(MockServer.network(), MockServer.network());
    const controller = controllerFor(server);
    render(<Flow controller={controller} connectQueue={new MockQueue().connect} />);
    void controller.start();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText('The server cannot be reached right now. Nothing you have done is lost.')).toBeTruthy();
    expect(screen.getByText('Trying again in 1 second.')).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(screen.getByText(/Trying again in 2 seconds\./)).toBeTruthy();
    await click('Try now');
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByRole('heading', { level: 1, name: 'Consent to take part' })).toBeTruthy();
    expect(screen.queryByText(/cannot be reached/)).toBeNull();
    controller.dispose();
  });
});
