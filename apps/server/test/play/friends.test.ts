// A friends' game on the play site with real SDK clients (docs/PLAY.md sections 1, 4 and 5): make
// a lobby, join it by code, names, ready, Start, the game with its players' names, the result to
// everyone, play again together; refreshes in the lobby and the game; a lobby connection down
// across Start; new tabs; the lobby room's checks on what browsers send.
import type { LobbyStarted, LobbyView, PlayResult } from '@river/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eventually, type Joined } from '../rooms/helpers.js';
import { PlayBrowser, startPlayServer, type PlayServer } from './helpers.js';

let server: PlayServer;

beforeAll(async () => {
  server = await startPlayServer();
});

afterAll(async () => {
  await server?.stop();
  expect(server.log.filter((line) => line.level === 'error')).toEqual([]);
});

/** A visitor who made a lobby, connected to it. */
async function creator(options = { size: 3, rules: 'points', fill: 'helpers' as string | null }) {
  const kim = new PlayBrowser(server);
  await kim.visit();
  const made = await kim.create(options);
  expect(made.status).toBe(200);
  if (made.body.place.at !== 'lobby') throw new Error('no lobby');
  const lobby = await kim.lobby();
  await lobby.inbox.first<LobbyView>('lobby');
  return { kim, lobby, code: made.body.place.code };
}

async function joiner(code: string, name?: string, typed = code) {
  const browser = new PlayBrowser(server);
  await browser.visit();
  const joined = await browser.join(typed, name);
  expect(joined.body.place).toEqual({ at: 'lobby', code });
  const lobby = await browser.lobby();
  await lobby.inbox.first<LobbyView>('lobby');
  return { browser, lobby };
}

const view = (j: Joined) => j.inbox.last<LobbyView>('lobby')!;
const people = (v: LobbyView) => v.places.filter((p) => p.kind === 'person');

describe('a friends game', () => {
  it('goes from a code to a game with names, the result to everyone and play again together', async () => {
    const { kim, lobby: kimLobby, code } = await creator();
    kimLobby.room.send('name', { name: 'Kim' });
    const sam = await joiner(code, 'Sam', `${code.slice(0, 4).toLowerCase()} ${code.slice(4)}`);
    const bad = await joiner(code, 'S\u202Eam');
    await eventually(() => people(view(sam.lobby)).length === 3 && people(view(sam.lobby))[0]!.kind === 'person' && view(sam.lobby));
    await eventually(() => (people(view(kimLobby)) as Array<{ name: string | null }>).map((p) => p.name).join() === 'Kim,Sam,');
    expect(view(sam.lobby)).toMatchObject({ code, you: 2, creator: 1, options: { size: 3, rules: 'points', fill: 'helpers' } });

    sam.lobby.room.send('ready', { ready: true });
    await eventually(() => (view(kimLobby).places[1] as { ready: boolean }).ready);
    expect(view(kimLobby).startNote).toBe('Player C is not ready yet. Start leaves out players who are not ready; they can play the next game.');

    kimLobby.room.send('start', {});
    const kimStarted = await kimLobby.inbox.first<LobbyStarted>('started');
    const samStarted = await sam.lobby.inbox.first<LobbyStarted>('started');
    expect(kimStarted.players).toEqual([
      { seat: 1, letter: 'A', name: 'Kim', computer: false },
      { seat: 2, letter: 'B', name: 'Sam', computer: false },
      { seat: 3, letter: 'C', name: null, computer: true },
    ]);
    expect(samStarted.game).toEqual({ ...kimStarted.game, seat: 2 });
    expect(bad.lobby.inbox.all('started')).toEqual([]);

    const kimGame = await kim.game({ at: 'game', mode: 'friends', ...kimStarted });
    const samGame = await sam.browser.game({ at: 'game', mode: 'friends', ...samStarted });
    // A refresh mid-game: the place has the game, its players and their names, and the same token.
    const refreshed = await sam.browser.visit();
    expect(refreshed.body.place).toMatchObject({ at: 'game', mode: 'friends', token: samStarted.token, players: kimStarted.players });

    await Promise.all([kimGame.inbox.first('end'), samGame.inbox.first('end')]);
    const results = await Promise.all([kimLobby, sam.lobby, bad.lobby].map((l) => l.inbox.first<{ result: PlayResult }>('result')));
    expect(results.map((r) => r.result.you)).toEqual([1, 2, null]);
    expect(results[0]!.result).toMatchObject({ mode: 'friends', endReason: 'time', rules: 'points' });
    expect(results[0]!.result.players.map((p) => [p.letter, p.name, p.computer?.label ?? null])).toEqual([
      ['A', 'Kim', null],
      ['B', 'Sam', null],
      ['C', null, 'Helper'],
    ]);
    await eventually(() => view(kimLobby).state === 'open' && view(kimLobby).last !== null);

    const again = await sam.browser.again();
    expect(again.body.place).toEqual({ at: 'lobby', code });
    await eventually(() => (view(kimLobby).places[1] as { ready: boolean }).ready);

    // Names were never written down.
    const sqlite = server.deps.db.sqlite;
    for (const table of ['sessions', 'connections', 'steps', 'games', 'players', 'play_games', 'play_seats', 'play_visitors']) {
      const rows = JSON.stringify(sqlite.prepare(`SELECT * FROM ${table}`).all());
      expect(rows, table).not.toContain('Kim');
      expect(rows, table).not.toContain('"Sam"');
    }
    for (const j of [kimLobby, sam.lobby, bad.lobby]) await j.room.leave();
  });

  it('a refresh in the lobby comes back to the same place', async () => {
    const { kim, lobby, code } = await creator();
    await lobby.room.leave();
    const visit = await kim.visit();
    expect(visit.body.place).toEqual({ at: 'lobby', code });
    const again = await kim.lobby();
    expect((await again.inbox.first<LobbyView>('lobby')).you).toBe(1);
    await again.room.leave();
  });

  it('a member whose lobby connection was down across Start gets started when it comes back', async () => {
    const { lobby: kimLobby, code } = await creator({ size: 2, rules: 'points', fill: null });
    const sam = await joiner(code, 'Sam');
    sam.lobby.room.send('ready', { ready: true });
    await eventually(() => (view(kimLobby).places[1] as { ready: boolean }).ready);
    await sam.lobby.room.leave();
    kimLobby.room.send('start', {});
    const started = await kimLobby.inbox.first<LobbyStarted>('started');
    const back = await sam.browser.lobby();
    const samStarted = await back.inbox.first<LobbyStarted>('started');
    expect(samStarted.game).toEqual({ ...started.game, seat: 2 });
    const game = await sam.browser.game({ at: 'game', mode: 'friends', ...samStarted });
    expect((await game.inbox.first<{ seat: number }>('welcome')).seat).toBe(2);
    await game.inbox.first('end');
    await back.inbox.first('result');
    await Promise.all([kimLobby.room.leave(), back.room.leave(), game.room.leave()]);
  });

  it('a new tab is told other_tab while the old one is connected; Play here instead moves it', async () => {
    const { kim, lobby, code } = await creator();
    const other = kim.newTab();
    expect((await other.visit()).body.place).toEqual({ at: 'other_tab', has: 'lobby' });
    expect((await other.visit(true)).body.place).toEqual({ at: 'lobby', code });
    expect(await lobby.inbox.first('notice')).toEqual({ kind: 'taken_over' });
    await eventually(() => !lobby.room.connection.isOpen);
    expect((await kim.place()).body).toMatchObject({ error: 'taken_over' });
    await expect(kim.lobby()).rejects.toThrow('The game is open in another tab or window.');
    const moved = await other.lobby();
    expect((await moved.inbox.first<LobbyView>('lobby')).code).toBe(code);
    await moved.room.leave();
  });

  it('a dropped lobby connection comes back by itself, shown away meanwhile', async () => {
    const { lobby: kimLobby, code } = await creator();
    const sam = await joiner(code, 'Sam');
    const reconnected = new Promise<void>((resolve) => sam.lobby.room.onReconnect(() => resolve()));
    void sam.lobby.room.leave(false);
    await kimLobby.inbox.next<LobbyView>('lobby', (v) => (v.places[1] as { away?: boolean }).away === true);
    await reconnected;
    await kimLobby.inbox.next<LobbyView>('lobby', (v) => (v.places[1] as { away?: boolean }).away === false);
    expect(view(sam.lobby).you).toBe(2);
    await Promise.all([kimLobby.room.leave(), sam.lobby.room.leave()]);
  });

  it('drops malformed and unknown messages without closing the connection', async () => {
    const { lobby, code } = await creator();
    lobby.room.send('name', { name: 7 });
    lobby.room.send('options', { size: 99, rules: 'points', fill: null });
    lobby.room.send('shout', { loud: true });
    lobby.room.send('name', { name: 'Kim', extra: true });
    lobby.room.send('name', { name: 'Kim' });
    await eventually(() => (view(lobby).places[0] as { name: string | null }).name === 'Kim');
    expect(lobby.room.connection.isOpen).toBe(true);
    expect(view(lobby).code).toBe(code);
    await lobby.room.leave();
  });

  it('refuses a lobby connection without a lobby, or without a known visitor', async () => {
    const solo = new PlayBrowser(server);
    await solo.visit();
    await expect(solo.lobby()).rejects.toThrow();
    solo.token = 'not-a-token';
    await expect(solo.lobby()).rejects.toThrow('This page lost track of your game. Please reload the page.');
  });
});
