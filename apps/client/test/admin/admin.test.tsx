// The researcher pages against the mock admin server: signing in, the overview, pausing a study,
// the export, the lists with their filters, and watching a live game.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { GameSnapshot } from '@river/shared';
import { httpAdminApi } from '../../src/admin/api.js';
import { loadToken } from '../../src/admin/token.js';
import { drawnWith } from './field-stub.js';
import { openAdmin } from './helpers.js';

vi.mock('../../src/field/index.js', () => import('./field-stub.js'));

const click = (element: HTMLElement) => act(async () => fireEvent.click(element));
const heading = (name: string | RegExp) => screen.findByRole('heading', { level: 1, name });
const studyCard = (id: string) => screen.getByRole('heading', { level: 3, name: id }).closest('li')!;

describe('signing in', () => {
  it('checks the token with the server and keeps it in this tab only', async () => {
    const { server } = await openAdmin({ signedIn: false });
    await heading('Researcher pages');
    const field = screen.getByLabelText('Admin token');

    await click(screen.getByRole('button', { name: 'Sign in' }));
    expect(screen.getByRole('alert').textContent).toBe('Please enter the admin token.');

    fireEvent.change(field, { target: { value: 'not-the-token' } });
    await click(screen.getByRole('button', { name: 'Sign in' }));
    expect(screen.getByRole('alert').textContent).toBe('The server did not accept this token. Please check it and try again.');
    expect(loadToken(sessionStorage)).toBeNull();

    fireEvent.change(field, { target: { value: ` ${server.token} ` } });
    await click(screen.getByRole('button', { name: 'Sign in' }));
    await heading('Overview');
    expect(loadToken(sessionStorage)).toBe(server.token);
    expect(localStorage.length).toBe(0);
  });

  it('says plainly when the server cannot be reached', async () => {
    const { server } = await openAdmin({ signedIn: false });
    server.down = true;
    fireEvent.change(screen.getByLabelText('Admin token'), { target: { value: server.token } });
    await click(screen.getByRole('button', { name: 'Sign in' }));
    expect(screen.getByRole('alert').textContent).toMatch(/^The server cannot be reached\./);
  });

  it('goes back to the sign-in, saying why, when the server stops accepting the token', async () => {
    const { server } = await openAdmin();
    await heading('Overview');
    server.token = 'made-at-restart';
    await click(screen.getByRole('link', { name: 'Sessions' }));
    await heading('Researcher pages');
    expect(screen.getByRole('alert').textContent).toBe('The admin token is missing or not right. Please sign in again.');
    expect(loadToken(sessionStorage)).toBeNull();
  });

  it('signs out', async () => {
    await openAdmin();
    await heading('Overview');
    await click(screen.getByRole('button', { name: 'Sign out' }));
    await heading('Researcher pages');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(loadToken(sessionStorage)).toBeNull();
  });
});

describe('the overview', () => {
  it('shows what needs a look, the live games, the queues and every study', async () => {
    await openAdmin();
    await screen.findByRole('heading', { name: '2 games running' });
    expect(screen.getByText('In game pilot-prolific-0011, B is away.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: '7 people waiting' })).toBeTruthy();
    expect(screen.getByText(/^Ready check on, \d+ s left\. 3 of 4 confirmed\.$/)).toBeTruthy();
    expect(within(studyCard('pilot-sona')).getByText('Paused: new participants are turned away.')).toBeTruthy();
    expect(within(studyCard('pilot-prolific')).getByText('Taking participants.')).toBeTruthy();
    expect(within(studyCard('pilot-prolific')).getByRole('link', { name: 'Completed 36' })).toBeTruthy();
    expect(within(studyCard('lab-autumn')).getByText(/no longer in the config folder/)).toBeTruthy();
  });

  it('shows each live game’s tick, what happens when a wait runs out, and when each wait runs out', async () => {
    await openAdmin();
    await screen.findByRole('heading', { name: '2 games running' });
    expect(screen.getByText(/^pilot-prolific, starvation-2024\. Started [\d:]+\. Tick [\d,]+\.$/)).toBeTruthy();
    expect(screen.getAllByText('After 8 min of waiting, a smaller group starts if enough are here.')).toHaveLength(2);
    expect(screen.getAllByRole('columnheader', { name: 'Wait runs out' })).toHaveLength(2);
    // The longest wait in the fixtures is 301 s of 480: it runs out in about 3 minutes.
    expect(screen.getByText(/^in 2 min 5\d s$/)).toBeTruthy();
  });

  it('pauses and resumes a study with one press each', async () => {
    const { server } = await openAdmin();
    await screen.findByRole('heading', { level: 3, name: 'pilot-prolific' });
    await click(within(studyCard('pilot-prolific')).getByRole('button', { name: 'Pause' }));
    expect(server.requests).toContain('POST /api/admin/studies/pilot-prolific/pause');
    expect(within(studyCard('pilot-prolific')).getByText('Paused: new participants are turned away.')).toBeTruthy();
    expect(screen.getByText('River commons (pilot-prolific) is paused. New participants are turned away.')).toBeTruthy();

    await click(within(studyCard('pilot-prolific')).getByRole('button', { name: 'Resume' }));
    expect(server.requests).toContain('POST /api/admin/studies/pilot-prolific/resume');
    expect(within(studyCard('pilot-prolific')).getByText('Taking participants.')).toBeTruthy();
  });

  it('downloads the export, with or without the private files', async () => {
    const { server, saved } = await openAdmin();
    await screen.findByRole('heading', { level: 3, name: 'pilot-prolific' });
    const card = within(studyCard('pilot-prolific'));

    await click(card.getByRole('button', { name: 'Download data' }));
    await waitFor(() => expect(saved).toEqual([{ name: 'river-pilot-prolific-20261223-1402.tar.gz', size: 1_200_000 }]));
    expect(card.getByText('Saved river-pilot-prolific-20261223-1402.tar.gz (1.2 MB) to your downloads.')).toBeTruthy();

    await click(card.getByRole('button', { name: 'Download with private files' }));
    await waitFor(() => expect(saved).toHaveLength(2));
    expect(server.requests).toContain('GET /api/admin/studies/pilot-prolific/export?private=true');
    expect(saved[1]!.name).toBe('river-pilot-prolific-20261223-1402-private.tar.gz');
  });

  it('says when the export did not download', async () => {
    const { server, saved } = await openAdmin();
    await screen.findByRole('heading', { level: 3, name: 'pilot-prolific' });
    server.exportFails = { status: 500, message: 'The export could not be written.' };
    const card = within(studyCard('pilot-prolific'));
    await click(card.getByRole('button', { name: 'Download data' }));
    await card.findByText('The export did not download. The export could not be written.');
    expect(saved).toEqual([]);
  });

  it('keeps going when the server is out of reach, and catches up', async () => {
    const { server } = await openAdmin({ down: true });
    await screen.findByText(/^Could not refresh\. The server did not answer/);
    server.down = false;
    await click(screen.getByRole('button', { name: 'Try now' }));
    await screen.findByRole('heading', { name: '2 games running' });
    expect(screen.queryByText(/Could not refresh/)).toBeNull();
  });

  it('refreshes by itself every two seconds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { server } = await openAdmin();
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(within(studyCard('pilot-prolific')).getByText('Taking participants.')).toBeTruthy();
    await httpAdminApi(server.token, server.fetch).setPaused('pilot-prolific', true);
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(within(studyCard('pilot-prolific')).getByText('Paused: new participants are turned away.')).toBeTruthy();
  });

  it('opens the sessions behind a count', async () => {
    const { routes } = await openAdmin();
    await screen.findByRole('heading', { level: 3, name: 'pilot-prolific' });
    await click(within(studyCard('pilot-prolific')).getByRole('link', { name: '7 Waiting' }));
    await heading('Sessions');
    expect(routes.current()).toBe('/sessions?study=pilot-prolific&step=waiting');
    await screen.findByText('7 sessions.');
    expect(screen.getAllByRole('row')).toHaveLength(8);
  });
});

describe('the sessions', () => {
  it('filter by each choice, with the address keeping the filters', async () => {
    const { routes } = await openAdmin({ at: '/sessions' });
    await screen.findByText('88 sessions.');
    fireEvent.change(screen.getByLabelText('Outcome'), { target: { value: 'no_group' } });
    await screen.findByText('5 sessions.');
    expect(routes.current()).toBe('/sessions?outcome=no_group');
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows.every((row) => within(row).queryByText('No group'))).toBe(true);

    fireEvent.change(screen.getByLabelText('Study'), { target: { value: 'pilot-sona' } });
    await screen.findByText('2 sessions.');
    expect(routes.current()).toBe('/sessions?outcome=no_group&study=pilot-sona');

    await click(screen.getByRole('button', { name: 'Clear filters' }));
    await screen.findByText('88 sessions.');
    expect(routes.current()).toBe('/sessions');
  });

  it('filter by game id when Enter is pressed', async () => {
    const { routes } = await openAdmin({ at: '/sessions' });
    await screen.findByText('88 sessions.');
    const field = screen.getByLabelText('Game');
    fireEvent.change(field, { target: { value: 'pilot-prolific-0011' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await screen.findByText('3 sessions.');
    expect(routes.current()).toBe('/sessions?game=pilot-prolific-0011');
  });

  it('open one session with its steps and connections', async () => {
    const { routes } = await openAdmin({ at: '/sessions?outcome=completed' });
    await screen.findByText(/sessions\.$/);
    const link = screen.getAllByRole('link', { name: /^s-/ })[0]!;
    await click(link);
    await heading(`Session ${link.textContent}`);
    expect(routes.current()).toBe(`/sessions/${link.textContent}`);
    expect(screen.getByRole('heading', { name: 'Steps' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Connections' })).toBeTruthy();
  });
});

describe('a game', () => {
  const snapshot = (tick: number): GameSnapshot => ({
    phase: 'playing',
    round: 1,
    rounds: 1,
    tick,
    t: (tick - 150) / 30,
    tickRate: 30,
    ticksLeft: 5000,
    serverTime: Date.now(),
    items: [],
    players: [
      { seat: 1, letter: 'A', x: 0, y: 0, dir: null, alive: true, onField: true, away: false, isBot: false, frozen: false },
      { seat: 2, letter: 'B', x: 1, y: 0, dir: null, alive: false, onField: false, away: true, isBot: false, frozen: false },
      { seat: 3, letter: 'C', x: 2, y: 0, dir: null, alive: true, onField: true, away: false, isBot: false, frozen: true },
      { seat: 4, letter: 'D', x: 3, y: 0, dir: null, alive: true, onField: true, away: false, isBot: true, frozen: false },
    ],
  });

  it('is watched live as a spectator with the admin token', async () => {
    const { joins, server } = await openAdmin({ at: '/games/pilot-prolific-0011' });
    await heading('Game pilot-prolific-0011');
    await waitFor(() => expect(joins).toHaveLength(1));
    expect(joins[0]).toMatchObject({ roomId: 'r8Kd2aQx', adminToken: server.token });
    expect((await screen.findByTestId('spectator-field')).dataset.room).toBe('r8Kd2aQx');

    await act(async () => joins[0]!.room.emit('state', snapshot(3450)));
    expect(screen.getByText('Tick 3,450, 110.0 s into round 1.')).toBeTruthy();
    const side = within(screen.getByRole('heading', { name: 'Players now' }).parentElement!);
    expect(side.getByText('away, out')).toBeTruthy();
    expect(side.getByText(', cannot move')).toBeTruthy();
    expect(side.getByText('Policy human_like')).toBeTruthy();
  });

  it('keeps drawing the same field while the page refreshes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    drawnWith.length = 0;
    const { server } = await openAdmin({ at: '/games/pilot-prolific-0011' });
    await act(() => vi.advanceTimersByTimeAsync(10));
    await act(() => vi.advanceTimersByTimeAsync(4100));
    expect(server.requests.filter((r) => r === 'GET /api/admin/games/pilot-prolific-0011').length).toBe(3);
    expect(new Set(drawnWith.map((d) => d.map)).size).toBe(1);
    expect(new Set(drawnWith.map((d) => d.settings)).size).toBe(1);
  });

  it('says when the live view stops, asks whether the game is over, and can watch again', async () => {
    const { joins, server } = await openAdmin({ at: '/games/pilot-prolific-0011' });
    await waitFor(() => expect(joins).toHaveLength(1));
    const asked = server.requests.filter((r) => r.includes('/games/pilot-prolific-0011')).length;
    await act(async () => joins[0]!.room.close());
    expect(screen.getByText('The live view stopped.')).toBeTruthy();
    await waitFor(() => expect(server.requests.filter((r) => r.includes('/games/pilot-prolific-0011')).length).toBeGreaterThan(asked));
    await click(screen.getByRole('button', { name: 'Watch again' }));
    await waitFor(() => expect(joins).toHaveLength(2));
    expect(await screen.findByTestId('spectator-field')).toBeTruthy();
  });

  it('comes back after a short drop instead of saying the view stopped', async () => {
    const { joins } = await openAdmin({ at: '/games/pilot-prolific-0011' });
    await waitFor(() => expect(joins).toHaveLength(1));
    const room = joins[0]!.room;
    await screen.findByTestId('spectator-field');
    // A drop in the first seconds is retried too.
    expect(room.reconnection.minUptime).toBe(0);
    await act(async () => room.drop());
    expect(screen.getByText('The connection to the game dropped. Getting it back.')).toBeTruthy();
    expect(screen.getByTestId('spectator-field')).toBeTruthy();
    expect(screen.queryByText('The live view stopped.')).toBeNull();
    await act(async () => room.reconnect());
    expect(screen.queryByText(/dropped/)).toBeNull();
    await act(async () => room.emit('state', snapshot(3600)));
    expect(screen.getByText('Tick 3,600, 115.0 s into round 1.')).toBeTruthy();
    expect(joins).toHaveLength(1);
  });

  it('keeps an ended game’s page fresh until every person’s outcome is in, then stops', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { server } = await openAdmin({ at: '/games/pilot-prolific-0010' });
    await act(() => vi.advanceTimersByTimeAsync(10));
    const asked = () => server.requests.filter((r) => r === 'GET /api/admin/games/pilot-prolific-0010').length;
    expect(screen.getByText(/Outcomes appear when each person finishes the study\./)).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(10_100));
    expect(asked()).toBe(3);
  });

  it('loads an ended game whose people all have an outcome once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { server } = await openAdmin({ at: '/games/pilot-prolific-0005' });
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(server.requests.filter((r) => r === 'GET /api/admin/games/pilot-prolific-0005')).toHaveLength(1);
    expect(screen.queryByText(/Outcomes appear/)).toBeNull();
  });

  it('says when the server stopped the game', async () => {
    const { joins } = await openAdmin({ at: '/games/pilot-prolific-0011' });
    await waitFor(() => expect(joins).toHaveLength(1));
    await act(async () => {
      joins[0]!.room.emit('notice', { kind: 'interrupted' });
      joins[0]!.room.close();
    });
    expect(screen.getByText('The server stopped this game before its end.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Watch again' })).toBeNull();
  });

  it('says when the live view cannot start, and tries again', async () => {
    await openAdmin({ at: '/games/pilot-prolific-0011', joinFails: new Error('This game is over.') });
    await screen.findByText('The live view could not start. This game is over.');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('leaves the room when the page is left', async () => {
    const { joins } = await openAdmin({ at: '/games/pilot-prolific-0011' });
    await waitFor(() => expect(joins).toHaveLength(1));
    await click(screen.getByRole('link', { name: 'Overview' }));
    await heading('Overview');
    expect(joins[0]!.room.left).toBe(true);
  });

  it('shows the results of an ended game without joining it', async () => {
    const { joins } = await openAdmin({ at: '/games/pilot-prolific-0005' });
    await heading('Game pilot-prolific-0005');
    await screen.findByRole('heading', { name: 'Players' });
    expect(screen.getAllByText('Completed').length).toBe(4);
    expect(screen.getByText('Bonuses are paid on the total over all rounds.', { exact: false })).toBeTruthy();
    expect(joins).toEqual([]);
  });

  it('says when there is no such game', async () => {
    await openAdmin({ at: '/games/nope' });
    await screen.findByText('There is no game nope on this server.');
    expect(screen.queryByText(/Could not refresh/)).toBeNull();
  });

  it('lists the games with a status filter', async () => {
    const { routes } = await openAdmin({ at: '/games' });
    await screen.findByText(/^\d+ games\.$/);
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'running' } });
    await screen.findByText('2 games.');
    expect(routes.current()).toBe('/games?status=running');
    expect(screen.getAllByText('Running now')).toHaveLength(2);
  });
});
