// The waiting screen's states as the queue room drives them: waiting, the ready check (chime, tab
// title, Start), confirmed, back in the queue, missed, leaving, released, seated, a lost connection.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueueStatus } from '@river/shared';
import { MockQueue } from '../../dev/screens-mock-server.js';
import { fixtureConfig } from '../../dev/screens-fixtures.js';
import { initialWaiting, secondsLeft, waitedSeconds, waitingReducer } from '../../src/screens/waiting/state.js';
import { READY_TITLE, WaitingScreen } from '../../src/screens/waiting/WaitingScreen.js';
import { LOST_GRACE_MS, QUEUE_LOST, shortfallText, startCounts } from '../../src/screens/waiting/WaitingView.js';
import type { StepSession } from '../../src/screens/types.js';
import { sound } from '../stubs/sound.js';

vi.mock('../../src/field/index.js', () => import('../stubs/field.js'));
vi.mock('../../src/sound/index.js', () => import('../stubs/sound.js'));

const config = fixtureConfig('pilot-prolific');
const session = { sessionId: 's-1', config, step: 'waiting' } as StepSession<'waiting'>;
const join = { token: 't', tab: 'tab-1' };
const status = (change: Partial<QueueStatus> = {}): QueueStatus => ({
  here: 2,
  needed: 4,
  smallest: 3,
  waitedSeconds: 30,
  maxWaitSeconds: 480,
  state: 'waiting',
  ...change,
});

function waitingScreen() {
  const queue = new MockQueue();
  const onSeated = vi.fn();
  const onRefresh = vi.fn();
  const onTakenOver = vi.fn();
  render(<WaitingScreen session={session} join={join} connect={queue.connect} onSeated={onSeated} onRefresh={onRefresh} onTakenOver={onTakenOver} />);
  const send = <K extends keyof NonNullable<MockQueue['handlers']>>(key: K, ...args: Parameters<NonNullable<MockQueue['handlers']>[K]>) =>
    act(() => {
      (queue.handlers![key] as (...a: unknown[]) => void)(...args);
    });
  return { queue, onSeated, onRefresh, onTakenOver, send };
}

beforeEach(() => {
  vi.mocked(sound.play).mockClear();
  document.title = 'The orchard game';
});

describe('waiting', () => {
  it('joins the queue once and says how many are here, how long, and what happens without a group', async () => {
    const { queue, send } = waitingScreen();
    expect(queue.joins).toBe(1);
    expect(screen.getByText('Joining the waiting room')).toBeTruthy();
    await send('onConnection', 'open');
    await send('onStatus', status());
    expect(screen.getByText('2 of 4 players are here')).toBeTruthy();
    expect(screen.getByText('You have waited less than a minute.')).toBeTruthy();
    // Testing Library reads a no-break space as a space.
    expect(screen.getByText(shortfallText(config).replaceAll('\u00a0', ' '))).toBeTruthy();
    expect(screen.getByText('You are paid for the time you wait.')).toBeTruthy();
    expect(screen.getByTestId('orchard')).toBeTruthy();
    expect(queue.joins).toBe(1);
  });

  it('shows the waited time in whole minutes, not as a ticking clock', async () => {
    const { send } = waitingScreen();
    await send('onStatus', status({ waitedSeconds: 134 }));
    expect(screen.getByText('You have waited 2 minutes.')).toBeTruthy();
  });

  it('says plainly when the connection is lost, gives the last count and leaves out the time', async () => {
    vi.useFakeTimers();
    const { send } = waitingScreen();
    await send('onStatus', status());
    await send('onConnection', 'lost');
    await act(() => vi.advanceTimersByTimeAsync(LOST_GRACE_MS));
    expect(screen.getByText(QUEUE_LOST)).toBeTruthy();
    expect(screen.getByText('Last count: 2 of 4 players')).toBeTruthy();
    expect(screen.queryByText(/You have waited/)).toBeNull();
    await send('onConnection', 'open');
    expect(screen.queryByText(QUEUE_LOST)).toBeNull();
    expect(screen.getByText('2 of 4 players are here')).toBeTruthy();
  });

  it('says nothing about a drop the SDK gets back within a moment', async () => {
    vi.useFakeTimers();
    const { send } = waitingScreen();
    await send('onStatus', status());
    await send('onConnection', 'lost');
    // Not at once, and not at all when it is back within the grace (it flashed for about 0.6 s before).
    expect(screen.queryByText(QUEUE_LOST)).toBeNull();
    expect(screen.getByText('2 of 4 players are here')).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(600));
    await send('onConnection', 'open');
    await act(() => vi.advanceTimersByTimeAsync(LOST_GRACE_MS * 2));
    expect(screen.queryByText(QUEUE_LOST)).toBeNull();
    // A drop that lasts is said once the grace is over.
    await send('onConnection', 'lost');
    await act(() => vi.advanceTimersByTimeAsync(LOST_GRACE_MS - 100));
    expect(screen.queryByText(QUEUE_LOST)).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(screen.getByText(QUEUE_LOST)).toBeTruthy();
  });

  it('says at once that the waiting room cannot be reached when the link was found silent', async () => {
    vi.useFakeTimers();
    const { send } = waitingScreen();
    await send('onStatus', status());
    await send('onConnection', 'lost', 'silent');
    expect(screen.getByText(QUEUE_LOST)).toBeTruthy();
    // The SDK's own drop that follows keeps it said.
    await send('onConnection', 'lost');
    expect(screen.getByText(QUEUE_LOST)).toBeTruthy();
  });

  it('asks the server where the session is when a join fails', async () => {
    const { send, onRefresh } = waitingScreen();
    await send('onJoinFailed', new Error('offline'));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('asks the server at once when a join is refused, without saying the waiting room cannot be reached', async () => {
    const { send, onRefresh } = waitingScreen();
    await send('onStatus', status());
    await send('onRefused', Object.assign(new Error('The study is now open in another tab or window. Please go on there.'), { code: 525 }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(QUEUE_LOST)).toBeNull();
  });

  it('hands over at once when another tab takes the session', async () => {
    const { send, onTakenOver, onRefresh } = waitingScreen();
    await send('onTakenOver');
    expect(onTakenOver).toHaveBeenCalledTimes(1);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('closes the queue connection when the screen goes', () => {
    const queue = new MockQueue();
    const { unmount } = render(<WaitingScreen session={session} join={join} connect={queue.connect} onSeated={vi.fn()} onRefresh={vi.fn()} onTakenOver={vi.fn()} />);
    unmount();
    expect(queue.closed).toBe(true);
  });
});

describe('the ready check', () => {
  it('chimes, changes the tab title, and shows a large Start with the seconds left', async () => {
    const { queue, send } = waitingScreen();
    await send('onStatus', status({ here: 4, state: 'checking' }));
    await send('onReadyCheck', { secondsLeft: 15, players: 4, confirmed: 1, youConfirmed: false });
    expect(sound.play).toHaveBeenCalledWith('ready', { lateMs: session.config.waiting.readySeconds * 1000 });
    expect(document.title).toBe(READY_TITLE);
    expect(screen.getByRole('heading', { name: 'Your group is ready' })).toBeTruthy();
    expect(screen.getByText('15 seconds left')).toBeTruthy();
    expect(screen.getByText('1 of 4 players have pressed Start.')).toBeTruthy();
    // Start is the one thing to do, so a keyboard user can press it at once.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Start' }));

    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(queue.sent).toEqual(['ready']);
    expect(screen.getByRole('heading', { name: 'You are ready' })).toBeTruthy();
    // The tab names the screen again.
    expect(document.title).toBe('You are ready: The orchard game');
  });

  it('speaks to the one person in a check of one, and counts the others otherwise', async () => {
    expect(startCounts({ players: 1, confirmed: 0 })).toBe('You have not pressed Start yet.');
    expect(startCounts({ players: 1, confirmed: 1 })).toBe('You have pressed Start.');
    expect(startCounts({ players: 3, confirmed: 0 })).toBe('0 of 3 players have pressed Start.');
    const { send } = waitingScreen();
    await send('onStatus', status({ here: 1, needed: 1, state: 'checking' }));
    await send('onReadyCheck', { secondsLeft: 15, players: 1, confirmed: 0, youConfirmed: false });
    expect(screen.getByText('You have not pressed Start yet.')).toBeTruthy();
    expect(screen.queryByText(/of 1 players/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(screen.getByText('The game begins in a moment.')).toBeTruthy();
    expect(screen.queryByText('You have not pressed Start yet.')).toBeNull();
  });

  it('sends Start again when the server says it has no Start from this browser (the press was lost in a cut)', async () => {
    const { queue, send } = waitingScreen();
    await send('onReadyCheck', { secondsLeft: 15, players: 2, confirmed: 0, youConfirmed: false });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(queue.sent).toEqual(['ready']);
    // The connection drops and comes back; the server sends the check again, without this browser's Start.
    await send('onConnection', 'lost');
    await send('onConnection', 'open');
    await send('onReadyCheck', { secondsLeft: 12, players: 2, confirmed: 1, youConfirmed: false });
    expect(queue.sent).toEqual(['ready', 'ready']);
    expect(screen.getByRole('heading', { name: 'You are ready' })).toBeTruthy();
    // Once each later word that still lacks it, and no more once the server has it.
    await send('onReadyCheck', { secondsLeft: 11, players: 2, confirmed: 1, youConfirmed: false });
    expect(queue.sent).toEqual(['ready', 'ready', 'ready']);
    await send('onReadyCheck', { secondsLeft: 10, players: 2, confirmed: 2, youConfirmed: true });
    await send('onReadyCheck', { secondsLeft: 9, players: 2, confirmed: 2, youConfirmed: true });
    expect(queue.sent).toEqual(['ready', 'ready', 'ready']);
  });

  it('does not send Start for a participant who has not pressed it', async () => {
    const { queue, send } = waitingScreen();
    await send('onReadyCheck', { secondsLeft: 15, players: 2, confirmed: 0, youConfirmed: false });
    await send('onReadyCheck', { secondsLeft: 14, players: 2, confirmed: 1, youConfirmed: false });
    expect(queue.sent).toEqual([]);
  });

  it('counts the seconds down between messages', async () => {
    vi.useFakeTimers();
    const { send } = waitingScreen();
    await send('onReadyCheck', { secondsLeft: 15, players: 4, confirmed: 0, youConfirmed: false });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(screen.getByText('11 seconds left')).toBeTruthy();
  });

  it('goes to the game when seated', async () => {
    const { send, onSeated } = waitingScreen();
    const ticket = { roomId: 'r1', gameId: 'g1', seat: 2 };
    await send('onSeated', ticket);
    expect(onSeated).toHaveBeenCalledWith(ticket);
  });

  it('tells a participant who pressed Start that the check fell through and they are at the front', async () => {
    const { send } = waitingScreen();
    await send('onReadyCheck', { secondsLeft: 15, players: 4, confirmed: 1, youConfirmed: false });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await send('onStatus', status({ here: 3 }));
    expect(screen.getByText(/Not everyone pressed Start in time/)).toBeTruthy();
    expect(screen.getByText('3 of 4 players are here')).toBeTruthy();
  });

  it('asks to press again when Start could not be sent', async () => {
    const { queue, send } = waitingScreen();
    queue.connected = false;
    await send('onReadyCheck', { secondsLeft: 15, players: 4, confirmed: 0, youConfirmed: false });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(screen.getByText(/Start could not be sent/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Start' })).toBeTruthy();
  });
});

describe('a missed check', () => {
  it('asks "Are you still there?" with a way back and a way out', async () => {
    const { queue, send } = waitingScreen();
    await send('onMissed');
    expect(screen.getByRole('heading', { name: 'Are you still there?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'I am still here' }));
    expect(queue.sent).toEqual(['back']);
    expect(screen.getByRole('heading', { name: 'Waiting for other players' })).toBeTruthy();
  });

  it('leaves for good and asks the server for the done screen', async () => {
    vi.useFakeTimers();
    const { queue, send, onRefresh } = waitingScreen();
    await send('onMissed');
    fireEvent.click(screen.getByRole('button', { name: 'Leave the study' }));
    expect(queue.sent).toEqual(['leave']);
    expect(screen.getByRole('heading', { name: 'Leaving the study' })).toBeTruthy();
    await send('onReleased', 'no_group');
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('asks the server anyway when the queue does not answer a leave', async () => {
    vi.useFakeTimers();
    const { onRefresh, send } = waitingScreen();
    await send('onMissed');
    fireEvent.click(screen.getByRole('button', { name: 'Leave the study' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});

describe('leaving while waiting', () => {
  it('first says in place that leaving cannot be undone, and keeping on waiting is one press', async () => {
    const { queue, send } = waitingScreen();
    await send('onStatus', status());
    fireEvent.click(screen.getByRole('button', { name: 'Leave the study' }));
    expect(queue.sent).toEqual([]);
    const consequence = screen.getByText(/Leaving ends the study for you/);
    expect(document.activeElement).toBe(consequence);
    fireEvent.click(screen.getByRole('button', { name: 'Keep waiting' }));
    expect(queue.sent).toEqual([]);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Leave the study' }));
  });

  it('leaves on the second press; the server keeps why, so nothing is kept in the browser', async () => {
    const { queue, send } = waitingScreen();
    await send('onStatus', status());
    fireEvent.click(screen.getByRole('button', { name: 'Leave the study' }));
    fireEvent.click(screen.getByRole('button', { name: 'Leave now' }));
    expect(queue.sent).toEqual(['leave']);
    expect(screen.getByRole('heading', { name: 'Leaving the study' })).toBeTruthy();
    expect(Object.keys(localStorage).filter((key) => key.includes('left'))).toEqual([]);
  });

  it('says so when a leave could not be sent', async () => {
    const { queue, send } = waitingScreen();
    queue.connected = false;
    await send('onMissed');
    fireEvent.click(screen.getByRole('button', { name: 'Leave the study' }));
    expect(queue.sent).toEqual([]);
    expect(screen.getByText(/could not be sent/)).toBeTruthy();
  });
});

describe('the waiting state', () => {
  it('keeps time between messages', () => {
    const state = waitingReducer(initialWaiting, { type: 'status', status: status({ waitedSeconds: 30 }), at: 1000 });
    expect(waitedSeconds(state, 6500)).toBe(35);
    const check = waitingReducer(state, { type: 'ready_check', check: { secondsLeft: 10, players: 4, confirmed: 0, youConfirmed: false }, at: 2000 });
    expect(secondsLeft(check, 4500)).toBe(8);
    expect(secondsLeft(check, 20_000)).toBe(0);
  });

  it('knows a Start the server did not get only from a word that came after the press', () => {
    const check = { secondsLeft: 10, players: 2, confirmed: 0, youConfirmed: false };
    const checking = waitingReducer(initialWaiting, { type: 'ready_check', check, at: 0 });
    const pressed = waitingReducer(checking, { type: 'pressed', press: 'start', sent: true });
    expect(pressed.startLost).toBe(false);
    const lost = waitingReducer(pressed, { type: 'ready_check', check: { ...check, confirmed: 1 }, at: 1000 });
    expect(lost.startLost).toBe(true);
    expect(lost.pressedStart).toBe(true);
    const confirmed = waitingReducer(lost, { type: 'ready_check', check: { ...check, confirmed: 2, youConfirmed: true }, at: 2000 });
    expect(confirmed.startLost).toBe(false);
    expect(waitingReducer(lost, { type: 'missed' }).startLost).toBe(false);
  });

  it('stays leaving whatever the queue says next', () => {
    const leaving = waitingReducer(initialWaiting, { type: 'pressed', press: 'leave', sent: true });
    expect(waitingReducer(leaving, { type: 'status', status: status(), at: 0 }).phase).toBe('leaving');
    expect(waitingReducer(leaving, { type: 'missed' }).phase).toBe('leaving');
  });

  it('says the longest wait first, then what happens without a full group, for each shortfall rule', () => {
    const waiting = (onShortfall: 'start_smaller' | 'fill_bots' | 'release') => ({ ...config, waiting: { ...config.waiting, onShortfall } });
    // A number and its word are joined by a no-break space.
    const plain = (text: string) => text.replaceAll('\u00a0', ' ');
    expect(plain(shortfallText(waiting('start_smaller')))).toBe(
      'You wait at most 8 minutes. If fewer than 4 players are here by then, the game starts with those who are here, as long as there are at least 3. With fewer than 3, the study ends here for you.',
    );
    expect(plain(shortfallText(waiting('release')))).toBe('You wait at most 8 minutes. If no group forms by then, the study ends here for you.');
    expect(plain(shortfallText(waiting('fill_bots')))).toBe('You wait at most 8 minutes. If fewer than 4 players are here by then, computer players take the empty places.');
    expect(shortfallText(waiting('start_smaller'))).toContain('8\u00a0minutes');
  });
});
