// A solo game on the play site from the first visit to its result: the sessions, the game in the
// play database with its computer players, the play tables and the replay check.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkGame } from '../../src/replay.js';
import { eventually } from '../rooms/helpers.js';
import { PlayBrowser, startPlayServer, type PlayServer } from './helpers.js';

let server: PlayServer;

beforeAll(async () => {
  server = await startPlayServer();
});

afterAll(async () => {
  await server?.stop();
});

describe('a solo game', () => {
  it('runs from the first visit to its result, and is saved under study play', async () => {
    const browser = new PlayBrowser(server);
    const visit = await browser.visit();
    expect(visit.status).toBe(200);
    expect(visit.body).toMatchObject({ token: null, place: { at: 'home' }, deviceProblems: [] });
    expect(visit.body.config.presets.map((p) => p.id)).toEqual(['people_like', 'eaters', 'helpers', 'fixers', 'mixed', 'surprise']);

    const solo = await browser.solo('helpers', 'points');
    expect(solo.status).toBe(200);
    expect(solo.body.token).toEqual(expect.any(String));
    const place = solo.body.place;
    expect(place).toMatchObject({ at: 'game', mode: 'solo', rules: 'points', game: { seat: 1 } });
    if (place.at !== 'game') throw new Error('not in a game');
    expect(place.players).toEqual([
      { seat: 1, letter: 'A', name: null, computer: false },
      { seat: 2, letter: 'B', name: null, computer: true },
      { seat: 3, letter: 'C', name: null, computer: true },
      { seat: 4, letter: 'D', name: null, computer: true },
    ]);

    const game = await browser.game(place);
    const end = await game.inbox.first<{ reason: string; next: string }>('end');
    expect(end).toEqual({ reason: 'time', next: 'done' });

    const result = await eventually(async () => {
      const reply = await browser.place();
      return reply.body.place.at === 'result' ? reply.body.place : undefined;
    });
    void result;
    const after = await browser.place();
    expect(after.body.place).toMatchObject({ at: 'result', again: { preset: 'helpers', rules: 'points' } });
    if (after.body.place.at !== 'result') throw new Error('no result');
    const r = after.body.place.result;
    expect(r).toMatchObject({ mode: 'solo', rules: 'points', endReason: 'time', secondsPlayed: 4, you: 1 });
    expect(r.players.map((p) => p.computer?.label ?? 'person')).toEqual(['person', 'Helper', 'Helper', 'Helper']);

    const { db } = server.deps;
    const gameRow = db.games.get(place.game.gameId)!;
    expect(gameRow).toMatchObject({ studyId: 'play', conditionId: 'play-points', status: 'ended', humans: 1, bots: 3 });
    expect(gameRow.id).toMatch(/^play-\d{4}$/);
    const parked = { policy: 'cleaner', params: { wait: 'edge' } };
    expect(db.games.players(gameRow.id).filter((p) => p.isBot).map((p) => p.bot)).toEqual([parked, parked, parked]);
    const session = db.sessions.byGame(gameRow.id)[0]!;
    expect(session).toMatchObject({ studyId: 'play', platform: 'play', step: 'done', outcome: 'completed', platformIds: {} });
    expect(session.participantId).toBe(session.id);
    const sqlite = db.sqlite;
    expect(sqlite.prepare('SELECT mode, rules, preset, fill, people, computers, ended_early FROM play_games WHERE game_id = ?').get(gameRow.id)).toEqual({
      mode: 'solo',
      rules: 'points',
      preset: 'helpers',
      fill: null,
      people: 1,
      computers: 3,
      ended_early: null,
    });
    const seats = sqlite.prepare('SELECT seat, visitor_id, kind FROM play_seats WHERE game_id = ? ORDER BY seat').all(gameRow.id) as { seat: number; visitor_id: string | null; kind: string | null }[];
    expect(seats.map((s) => s.kind)).toEqual([null, 'helper', 'helper', 'helper']);
    expect(seats[0]!.visitor_id).toMatch(/^v-[0-9a-f]{16}$/);
    expect(checkGame(sqlite, gameRow.id).ok).toBe(true);
  });

  it('a new tab during the game is told other_tab; Play here instead moves the seat, and Leave the game ends it', async () => {
    const browser = new PlayBrowser(server);
    await browser.visit();
    const place = (await browser.solo('eaters', 'long')).body.place;
    if (place.at !== 'game') throw new Error('not in a game');
    const game = await browser.game(place);
    await game.inbox.first('welcome');
    await eventually(() => server.deps.live.game(place.game.gameId)?.seats.find((s) => s.seat === 1)?.connected);
    const other = browser.newTab();
    expect((await other.visit()).body.place).toEqual({ at: 'other_tab', has: 'game' });
    const moved = await other.visit(true);
    expect(moved.body.place).toMatchObject({ at: 'game', game: { gameId: place.game.gameId, seat: 1 } });
    expect(await game.inbox.first('notice')).toEqual({ kind: 'taken_over' });
    const back = await other.game(moved.body.place);
    expect((await back.inbox.first<{ seat: number }>('welcome')).seat).toBe(1);
    expect((await browser.place()).body).toMatchObject({ error: 'taken_over' });
    const left = await other.leaveGame();
    expect(left.body.place).toMatchObject({ at: 'result', result: { endReason: 'left', you: 1 } });
    expect(await back.inbox.first('notice')).toEqual({ kind: 'interrupted' });
    expect(server.deps.db.games.get(place.game.gameId)).toMatchObject({ status: 'interrupted', interruptReason: 'room_closed' });
  });
});
