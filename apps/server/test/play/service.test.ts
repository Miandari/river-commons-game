// PlayService on a clock the test moves (docs/PLAY.md sections 4, 5 and 7): visitors, lobbies,
// starting games, results, the limits per address, the guards, games nobody plays and shutdown.
import { BUSY_WORDS, START_REFUSED_ADDRESS, START_REFUSED_WORDS, TOO_MANY_TRIES } from '@river/shared';
import { RETIRED_CODES_MAX } from '../../src/play/service.js';
import { describe, expect, it } from 'vitest';
import { PHONE } from '../helpers/participants.js';
import { flush, playHarness, Tab, type PlayHarness } from './harness.js';
import { withLongRule } from './helpers.js';

const visitors = (h: PlayHarness) => h.db.sqlite.prepare('SELECT COUNT(*) FROM play_visitors').pluck().get();
/** The play site's computer players park when they have nothing to chase. */
const PARKED = { wait: 'edge' };
/** Generous limits per address, for tests about something else. */
const MANY = { games: 100, lobbies: 500, lobbiesPerHour: 1000, startsPerHour: 1000, codeTries: 1000, wrongCodes: 1000, newVisitorsPerHour: 1000 };

async function lobbyOf(h: PlayHarness, size = 4, fill: string | null = null, rules = 'points') {
  const kim = new Tab(h);
  const place = await kim.create(size, rules, fill);
  expect(place.at).toBe('lobby');
  kim.connect();
  return { kim, code: place.code as string };
}

async function member(h: PlayHarness, code: string, name?: string, address = '198.51.100.20') {
  const tab = new Tab(h, address);
  const place = await tab.join(code, name);
  expect(place).toEqual({ at: 'lobby', code });
  tab.connect();
  return tab;
}

describe('visitors', () => {
  it('a visit makes no visitor; the first action that succeeds does', async () => {
    const h = playHarness();
    const tab = new Tab(h);
    const visit = tab.visit();
    expect(visit).toMatchObject({ token: null, place: { at: 'home' }, deviceProblems: [], playClosed: null });
    expect(visitors(h)).toBe(0);
    expect(await tab.join('K7RW3F9M')).toMatchObject({ error: 'no_lobby' });
    expect(await tab.join('nonsense')).toMatchObject({ error: 'bad_code' });
    expect(visitors(h)).toBe(0);
    expect(tab.token).toBeNull();
    const place = await tab.solo();
    expect(place.at).toBe('game');
    expect(visitors(h)).toBe(1);
    expect(tab.token).toEqual(expect.any(String));
    const row = h.db.sqlite.prepare('SELECT id, token_hash FROM play_visitors').get() as { id: string; token_hash: string };
    expect(row.id).toMatch(/^v-[0-9a-f]{16}$/);
    expect(row.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.token_hash).not.toContain(tab.token);
  });

  it('an unknown token visits as nobody, and is refused for an action', async () => {
    const h = playHarness();
    const tab = new Tab(h);
    tab.token = 'not-a-token';
    expect(h.service.visit(tab.request(), { tab: tab.tab, device: tab.device })).toMatchObject({ token: null, place: { at: 'home' } });
    tab.token = 'not-a-token';
    expect(await tab.place()).toMatchObject({ error: 'no_session' });
  });

  it('a request from an old tab is taken over', async () => {
    const h = playHarness();
    const tab = new Tab(h);
    await tab.solo();
    const other = tab.sibling();
    other.visit(true);
    expect(await tab.place()).toMatchObject({ error: 'taken_over', message: 'The game is open in another tab or window. Please go on there.' });
  });

  it('a phone gets no solo game, lobby or join, and never takes a tab', async () => {
    const h = playHarness();
    const phone = new Tab(h, '203.0.113.7', PHONE);
    const visit = phone.visit();
    expect(visit.deviceProblems.map((p) => p.kind)).toContain('mobile');
    expect(await phone.solo()).toMatchObject({ error: 'play_device' });
    expect(await phone.create()).toMatchObject({ error: 'play_device' });
    const { kim, code } = await lobbyOf(h);
    expect(await phone.join(code)).toMatchObject({ error: 'play_device' });
    // The creator's phone, on the same visitor: it sees the lobby but does not take it.
    const kimPhone = new Tab(h, '203.0.113.7', PHONE);
    kimPhone.token = kim.token;
    expect(kimPhone.visit().place).toEqual({ at: 'lobby', code });
    expect(kim.link!.closed).toBeNull();
    expect((await kim.place()).at).toBe('lobby');
  });
});

describe('tabs', () => {
  it('a new tab takes over by itself while the old one has no open connection', async () => {
    const h = playHarness();
    const { kim, code } = await lobbyOf(h);
    kim.disconnect();
    const next = kim.sibling();
    expect(next.visit().place).toEqual({ at: 'lobby', code });
    expect(await kim.place()).toMatchObject({ error: 'taken_over' });
  });

  it('with an open connection, the new tab is told other_tab until it takes over; then the old tab is told', async () => {
    const h = playHarness();
    const { kim, code } = await lobbyOf(h);
    const next = kim.sibling();
    expect(next.visit().place).toEqual({ at: 'other_tab', has: 'lobby' });
    expect(kim.link!.closed).toBeNull();
    expect(next.visit(true).place).toEqual({ at: 'lobby', code });
    expect(kim.link!.closed).toEqual({ notice: { kind: 'taken_over' } });
    expect(() => h.service.forLobby(kim.token, kim.tab)).toThrow('The game is open in another tab');
    next.connect();
    expect(next.view().code).toBe(code);
  });

  it('a takeover during a game moves the play session to the new tab', async () => {
    const h = playHarness();
    const tab = new Tab(h);
    const place = await tab.solo();
    h.rooms.last().connect(1, true);
    const next = tab.sibling();
    expect(next.visit().place).toEqual({ at: 'other_tab', has: 'game' });
    const moved = next.visit(true).place;
    expect(moved).toMatchObject({ at: 'game', game: { gameId: place.game.gameId } });
    expect(h.sessions.get(h.db.sessions.byGame(place.game.gameId)[0]!.id)!.tab).toBe(next.tab);
  });
});

describe('solo games', () => {
  it('seat the person on A and the preset on B to D; the result names each kind', async () => {
    const h = playHarness();
    const tab = new Tab(h);
    const place = await tab.solo('mixed', 'health');
    expect(place).toMatchObject({ at: 'game', mode: 'solo', rules: 'health', game: { seat: 1 } });
    const plan = h.rooms.last().plan;
    expect(plan.people.map((p) => p.seat)).toEqual([1]);
    expect(plan.bots).toEqual([
      { seat: 2, bot: { policy: 'human_like', params: PARKED, hungerBelow: 10 } },
      { seat: 3, bot: { policy: 'greedy', params: PARKED } },
      { seat: 4, bot: { policy: 'cleaner', params: PARKED, hungerBelow: 15 } },
    ]);
    expect(await tab.solo()).toMatchObject({ error: 'in_game' });
    h.rooms.last().end({ 1: 5, 2: 3 });
    await flush();
    const result = await tab.place();
    expect(result).toMatchObject({ at: 'result', again: { preset: 'mixed', rules: 'health' } });
    expect(result.result).toMatchObject({ mode: 'solo', endReason: 'time', you: 1, totals: { eaten: 8, cleaned: 4 } });
    expect(result.result.players.map((p: { computer: { label: string } | null }) => p.computer?.label ?? 'you')).toEqual(['you', 'People-like', 'Eater', 'Helper']);
    expect(result.result.players[1].computer.about).toBe('Goes to the river and leaves it at random, as often as people did in a 2023 study.');
  });

  it('leave out hungerBelow under points, where there is no health', async () => {
    const h = playHarness();
    await new Tab(h).solo('people_like', 'points');
    expect(h.rooms.last().plan.bots.map((b) => b.bot)).toEqual([
      { policy: 'human_like', params: PARKED },
      { policy: 'human_like', params: PARKED },
      { policy: 'human_like', params: PARKED },
    ]);
  });

  it('play again with the same group and rules; Surprise me draws again', async () => {
    let n = 0;
    const h = playHarness({ pick: (max) => n++ % max });
    const tab = new Tab(h);
    await tab.solo('surprise', 'points');
    const first = h.rooms.last().plan.bots.map((b) => b.bot.policy);
    h.rooms.last().end();
    await flush();
    const again = await tab.again();
    expect(again).toMatchObject({ at: 'game', rules: 'points' });
    const second = h.rooms.last().plan.bots.map((b) => b.bot.policy);
    expect(first).toHaveLength(3);
    expect(second).not.toEqual(first);
    expect(h.tables.game(h.rooms.last().gameId)).toMatchObject({ mode: 'solo', preset: 'surprise' });
  });

  it('a launch that fails releases the session, makes no visitor and says so', async () => {
    const h = playHarness();
    h.rooms.failNext = true;
    const tab = new Tab(h);
    expect(await tab.solo()).toMatchObject({ error: 'server', message: 'The game could not start. Please try again.' });
    expect(visitors(h)).toBe(0);
    expect(h.db.sessions.atStep('done').map((s) => [s.outcome, s.outcomeReason])).toEqual([['no_group', 'released']]);
  });

  it('leave-game stops the game at once, as left, and its result is the place', async () => {
    const h = playHarness();
    const tab = new Tab(h);
    const place = await tab.solo('eaters', 'long');
    h.clock.advance(11_000);
    const left = await tab.leaveGame();
    expect(left).toMatchObject({ at: 'result', result: { endReason: 'left', secondsPlayed: 10 } });
    expect(h.rooms.last().interrupted).toBe('room_closed');
    expect(h.tables.game(place.game.gameId)!.endedEarly).toBe('left');
    expect(h.db.sqlite.prepare('SELECT games, solo, "left" FROM play_daily').get()).toEqual({ games: 1, solo: 1, left: 1 });
  });

  it('are forgotten 30 minutes after the last game, back to home', async () => {
    const h = playHarness();
    const tab = new Tab(h);
    await tab.solo();
    h.rooms.last().end();
    await flush();
    h.clock.advance(29 * 60_000);
    h.service.tick();
    expect((await tab.place()).at).toBe('result');
    h.clock.advance(2 * 60_000);
    h.service.tick();
    expect(await tab.place()).toEqual({ at: 'home' });
  });
});

describe('friends lobbies', () => {
  it('give the creator a code and the view of the next game', async () => {
    const h = playHarness();
    const { kim, code } = await lobbyOf(h, 3, 'helpers');
    expect(code).toMatch(/^[23456789FKMRTWY]{8}$/);
    const view = kim.view();
    expect(view).toMatchObject({ code, options: { size: 3, rules: 'points', fill: 'helpers' }, state: 'open', you: 1, creator: 1, canStart: true, last: null, removed: [] });
    expect(view.places).toEqual([
      { seat: 1, letter: 'A', kind: 'person', name: null, away: false, ready: true },
      { seat: 2, letter: 'B', kind: 'computer', label: 'Helper' },
      { seat: 3, letter: 'C', kind: 'computer', label: 'Helper' },
    ]);
  });

  it('show empty places without fill, and need one more ready player to start', async () => {
    const h = playHarness();
    const { kim, code } = await lobbyOf(h, 3, null);
    expect(kim.view().places.slice(1)).toEqual([
      { seat: 2, letter: 'B', kind: 'empty' },
      { seat: 3, letter: 'C', kind: 'empty' },
    ]);
    expect(kim.view()).toMatchObject({ canStart: false, startNote: START_REFUSED_WORDS.too_few });
    kim.send('start', {});
    await flush();
    expect(kim.link!.last('start_refused')).toEqual({ why: 'too_few', message: START_REFUSED_WORDS.too_few });
    const sam = await member(h, code, 'Sam');
    expect(kim.view()).toMatchObject({ canStart: false });
    sam.send('ready', { ready: true });
    expect(kim.view()).toMatchObject({ canStart: true, startNote: null });
  });

  it('take a name with a join, leave out a bad one, and change it in the lobby', async () => {
    const h = playHarness();
    const { kim, code } = await lobbyOf(h);
    const sam = await member(h, code, '  Sam  ');
    const bad = await member(h, code, 'Kim 😀', '198.51.100.21');
    const names = () => kim.view().places.filter((p) => p.kind === 'person').map((p) => (p as { name: string | null }).name);
    expect(names()).toEqual([null, 'Sam', null]);
    kim.send('name', { name: 'Kim' });
    bad.send('name', { name: '<script>' });
    sam.send('name', { name: 'Samira' });
    expect(names()).toEqual(['Kim', 'Samira', null]);
    expect(sam.view().you).toBe(2);
    expect(bad.view().you).toBe(3);
  });

  it('leave out names that copy another member\'s or the page\'s labels, and invisible ones', async () => {
    const h = playHarness();
    const { kim, code } = await lobbyOf(h);
    kim.send('name', { name: 'Kim' });
    const names = () => kim.view().places.filter((p) => p.kind === 'person').map((p) => (p as { name: string | null }).name);
    const copies = ['Kim', 'kím', '\u041Aim', 'Player A', 'player \u0410', 'Computer player', 'K\u034Fim', 'Kim\uFE0F', `\u0643${'\u0640'.repeat(15)}`];
    for (const [i, name] of copies.entries()) await member(h, code, name, `198.51.100.${100 + i}`).catch(() => null);
    // The lobby is full at 4: the first three joined, with no name.
    expect(names()).toEqual(['Kim', null, null, null]);
    const h2 = playHarness();
    const lobby = await lobbyOf(h2);
    lobby.kim.send('name', { name: 'Kim' });
    const sam = await member(h2, lobby.code, 'Sam');
    sam.send('name', { name: 'KIM' });
    sam.send('name', { name: 'Computer' });
    expect(lobby.kim.view().places.map((p) => (p as { name?: string | null }).name ?? null).slice(0, 2)).toEqual(['Kim', 'Sam']);
    sam.send('name', { name: 'Samira' });
    expect(lobby.kim.view().places[1]).toMatchObject({ name: 'Samira' });
  });

  it('let the creator change the options between games, never below the members present', async () => {
    const h = playHarness();
    const { kim, code } = await lobbyOf(h);
    const sam = await member(h, code);
    await member(h, code, undefined, '198.51.100.21');
    kim.send('options', { size: 2, rules: 'health', fill: null });
    expect(kim.view().options).toEqual({ size: 4, rules: 'points', fill: null });
    kim.send('options', { size: 3, rules: 'health', fill: 'eaters' });
    expect(kim.view().options).toEqual({ size: 3, rules: 'health', fill: 'eaters' });
    sam.send('options', { size: 4, rules: 'points', fill: null });
    kim.send('options', { size: 3, rules: 'nope', fill: null });
    kim.send('options', { size: 3, rules: 'points', fill: 'crowd' });
    expect(kim.view().options).toEqual({ size: 3, rules: 'health', fill: 'eaters' });
  });

  it('start with the creator and the members who are ready, fill the rest, and send the result to all', async () => {
    const h = playHarness();
    const { kim, code } = await lobbyOf(h, 4, 'helpers');
    kim.send('name', { name: 'Kim' });
    const sam = await member(h, code, 'Sam');
    const lee = await member(h, code, 'Lee', '198.51.100.21');
    sam.send('ready', { ready: true });
    expect(kim.view().startNote).toBe('Lee is not ready yet. Start leaves out players who are not ready; they can play the next game.');
    kim.send('start', {});
    await flush();
    const plan = h.rooms.last().plan;
    expect(plan.people.map((p) => p.seat)).toEqual([1, 2]);
    expect(plan.bots).toEqual([
      { seat: 3, bot: { policy: 'cleaner', params: PARKED } },
      { seat: 4, bot: { policy: 'cleaner', params: PARKED } },
    ]);
    const started = kim.link!.last('started')!;
    expect(started.players).toEqual([
      { seat: 1, letter: 'A', name: 'Kim', computer: false },
      { seat: 2, letter: 'B', name: 'Sam', computer: false },
      { seat: 3, letter: 'C', name: null, computer: true },
      { seat: 4, letter: 'D', name: null, computer: true },
    ]);
    expect(sam.link!.last('started')!.game.seat).toBe(2);
    expect(lee.link!.all('started')).toEqual([]);
    expect(kim.view()).toMatchObject({ state: 'playing', canStart: false });
    expect(sam.view().places.find((p) => p.seat === 2)).toMatchObject({ ready: false });
    expect(await sam.place()).toMatchObject({ at: 'game', mode: 'friends', players: started.players });
    expect(await lee.place()).toEqual({ at: 'lobby', code });
    expect(await sam.solo()).toMatchObject({ error: 'in_game' });

    h.rooms.last().end({ 1: 4, 2: 6 });
    await flush();
    const result = kim.link!.last('result')!.result;
    expect(result).toMatchObject({ mode: 'friends', you: 1, totals: { eaten: 10 } });
    expect(result.players.map((p) => p.name)).toEqual(['Kim', 'Sam', null, null]);
    expect(sam.link!.last('result')!.result.you).toBe(2);
    expect(lee.link!.last('result')!.result.you).toBeNull();
    expect(kim.view()).toMatchObject({ state: 'open', last: { you: 1 } });
    expect(await sam.place()).toEqual({ at: 'lobby', code });
    // Play again together: back to the lobby and ready.
    expect(await sam.again()).toEqual({ at: 'lobby', code });
    expect(kim.view().places.find((p) => p.seat === 2)).toMatchObject({ ready: true });
    expect(h.tables.game(h.rooms.last().gameId)).toMatchObject({ mode: 'friends', fill: 'helpers', preset: null, people: 2, computers: 2 });
  });

  it('start a smaller game without fill, with only the people seated', async () => {
    const h = playHarness();
    const { kim, code } = await lobbyOf(h, 4, null);
    const sam = await member(h, code);
    sam.send('ready', { ready: true });
    kim.send('start', {});
    await flush();
    expect(h.rooms.last().plan).toMatchObject({ people: [{ seat: 1 }, { seat: 2 }], bots: [] });
    expect(sam.link!.last('started')).not.toHaveProperty('seatNote');
  });

  it('with fill, keep everyone on their lobby place and give the places of members left out to computer players', async () => {
    const h = playHarness();
    const { kim, code } = await lobbyOf(h, 4, 'mixed');
    const sam = await member(h, code, 'Sam');
    const ana = await member(h, code, 'Ana', '198.51.100.21');
    ana.send('ready', { ready: true });
    // Ana is C in the lobby; Sam (B) is not ready.
    expect(ana.view()).toMatchObject({ you: 3 });
    expect(kim.view().places[3]).toEqual({ seat: 4, letter: 'D', kind: 'computer', label: 'People-like' });
    kim.send('start', {});
    await flush();
    const plan = h.rooms.last().plan;
    expect(plan.people.map((p) => p.seat)).toEqual([1, 3]);
    // The place after the members gets the kind the lobby showed; Sam's place the next.
    expect(plan.bots.map((b) => [b.seat, b.bot.policy])).toEqual([
      [2, 'greedy'],
      [4, 'human_like'],
    ]);
    const started = ana.link!.last('started')!;
    expect(started.game.seat).toBe(3);
    expect(started.players.find((p) => p.seat === 3)).toEqual({ seat: 3, letter: 'C', name: 'Ana', computer: false });
    expect(started).not.toHaveProperty('seatNote');
    expect(sam.link!.all('started')).toEqual([]);
    h.rooms.last().end({ 3: 2 });
    await flush();
    expect(ana.link!.last('result')!.result).toMatchObject({ you: 3, players: [{ seat: 1 }, { seat: 2, computer: { label: 'Eater' } }, { seat: 3, name: 'Ana' }, { seat: 4 }] });
  });

  it('without fill, tell a member whose letter changes which one they play as', async () => {
    const h = playHarness();
    const { kim, code } = await lobbyOf(h, 4, null);
    await member(h, code, 'Sam');
    const ana = await member(h, code, 'Ana', '198.51.100.21');
    ana.send('ready', { ready: true });
    kim.send('start', {});
    await flush();
    const started = ana.link!.last('started')!;
    expect(started).toMatchObject({ game: { seat: 2 }, seatNote: 'You play as B this game.' });
    expect(started.players.map((p) => p.letter)).toEqual(['A', 'B']);
    expect(kim.link!.last('started')).not.toHaveProperty('seatNote');
    expect(await ana.place()).toMatchObject({ at: 'game', seatNote: 'You play as B this game.' });
  });

  it('let someone join during a game and seat them in the next', async () => {
    const h = playHarness();
    const { kim, code } = await lobbyOf(h, 3, null);
    const sam = await member(h, code);
    sam.send('ready', { ready: true });
    kim.send('start', {});
    await flush();
    const lee = await member(h, code, 'Lee', '198.51.100.21');
    expect(lee.view()).toMatchObject({ state: 'playing', you: 3 });
    expect(await new Tab(h, '198.51.100.22').join(code)).toMatchObject({ error: 'lobby_full', message: 'This group is full. Ask the person who made it to make a new one, or make your own.' });
    h.rooms.last().end();
    await flush();
    expect(lee.link!.last('result')!.result.you).toBeNull();
    lee.send('ready', { ready: true });
    kim.send('start', {});
    await flush();
    expect(h.rooms.last().plan.people).toHaveLength(2);
    expect(lee.link!.last('started')!.game.seat).toBe(2);
  });

  it('leave out a ready member who has been away more than 15 seconds', async () => {
    const h = playHarness();
    const { kim, code } = await lobbyOf(h, 3, 'eaters');
    const sam = await member(h, code, 'Sam');
    sam.send('ready', { ready: true });
    sam.disconnect();
    expect(kim.view().startNote).toBe('Sam is away.');
    h.clock.advance(16_000);
    kim.send('start', {});
    await flush();
    expect(h.rooms.last().plan.people).toHaveLength(1);
    expect(kim.view().places.find((p) => p.seat === 2)).toMatchObject({ away: true, ready: false });
  });

  it('send started again to a member whose lobby connection was down across Start', async () => {
    const h = playHarness();
    const { kim, code } = await lobbyOf(h, 2, null);
    const sam = await member(h, code);
    sam.send('ready', { ready: true });
    sam.disconnect();
    kim.send('start', {});
    await flush();
    const link = sam.connect();
    expect(link.last('started')).toMatchObject({ game: { seat: 2 }, players: [{ seat: 1 }, { seat: 2 }] });
  });

  it('let the creator remove a member, and let them join again on undo', async () => {
    const h = playHarness();
    const { kim, code } = await lobbyOf(h);
    const sam = await member(h, code, 'Sam');
    const samLink = sam.link!;
    kim.send('remove', { seat: 2 });
    expect(samLink.last('closed')).toEqual({ why: 'removed', message: `The person who made the group ${code.slice(0, 4)} ${code.slice(4)} took you out of it.` });
    expect(samLink.closed).toEqual({});
    expect(await sam.place()).toEqual({ at: 'home', removed: { code, why: 'by_creator' } });
    expect(await sam.join(code)).toMatchObject({ error: 'removed', message: 'The person who made this group took you out of it.' });
    const removed = kim.view().removed!;
    expect(removed).toEqual([{ id: expect.stringMatching(/^r-/), label: 'Sam' }]);
    kim.send('allow', { id: removed[0]!.id });
    expect(kim.view().removed).toEqual([]);
    expect(await sam.join(code)).toEqual({ at: 'lobby', code });
  });

  it('never let anyone but the creator start, change, remove or allow', async () => {
    const h = playHarness();
    const { kim, code } = await lobbyOf(h, 4, 'eaters');
    const sam = await member(h, code);
    sam.send('start', {});
    sam.send('remove', { seat: 1 });
    sam.send('options', { size: 2, rules: 'points', fill: null });
    await flush();
    expect(h.rooms.launches).toBe(0);
    expect(kim.view().places).toHaveLength(4);
    kim.send('ready', { ready: false });
    expect(kim.view().places[0]).toMatchObject({ ready: true });
  });

  it('pass the creator role on when the creator leaves', async () => {
    const h = playHarness();
    const { kim, code } = await lobbyOf(h);
    const sam = await member(h, code, 'Sam');
    await member(h, code, 'Lee', '198.51.100.21');
    expect(await kim.leave()).toEqual({ at: 'home', left: { code } });
    expect(sam.view()).toMatchObject({ creator: 1, you: 1 });
    expect(sam.view().removed).toEqual([]);
    expect(await kim.join(code)).toEqual({ at: 'lobby', code });
    kim.connect();
    expect(kim.view().you).toBe(3);
  });

  it('remove a member away for 2 minutes, and pass the role if it was the creator', async () => {
    const h = playHarness();
    const { kim, code } = await lobbyOf(h);
    const sam = await member(h, code, 'Sam');
    kim.disconnect();
    h.clock.advance(119_000);
    h.service.tick();
    expect(sam.view().places).toHaveLength(4);
    expect(sam.view().you).toBe(2);
    h.clock.advance(2_000);
    h.service.tick();
    expect(sam.view()).toMatchObject({ you: 1, creator: 1 });
    expect(await kim.place()).toEqual({ at: 'home', removed: { code, why: 'away' } });
  });

  it('close when the last member leaves, and never give the code out again for a day once someone joined', async () => {
    let n = 0;
    const h = playHarness({ pick: () => n++ % 15 });
    const { kim, code } = await lobbyOf(h);
    const sam = await member(h, code);
    expect(await sam.leave()).toEqual({ at: 'home', left: { code } });
    expect(await kim.leave()).toEqual({ at: 'home' });
    expect(await new Tab(h).join(code)).toMatchObject({ error: 'no_lobby' });
    n = 0;
    const next = await new Tab(h, '198.51.100.30').create();
    expect(next.code).not.toBe(code);
    h.clock.advance(24 * 3_600_000);
    h.service.tick();
    n = 0;
    expect((await new Tab(h, '198.51.100.31').create()).code).toBe(code);
  });

  it('give the code of a lobby nobody else joined back into use', async () => {
    let n = 0;
    const h = playHarness({ pick: () => n++ % 15 });
    const { kim, code } = await lobbyOf(h);
    expect(await kim.leave()).toEqual({ at: 'home' });
    n = 0;
    expect((await new Tab(h, '198.51.100.30').create()).code).toBe(code);
  });

  it('keep at most the cap of retired codes, giving the oldest back first', async () => {
    let n = 0;
    const made = async (h: PlayHarness) => {
      const lobby = await lobbyOf(h);
      const sam = await member(h, lobby.code);
      await sam.leave();
      await lobby.kim.leave();
      return lobby.code;
    };
    const capped = playHarness({ pick: () => n++ % 15, retiredCodesMax: 3 });
    const codes = [await made(capped), await made(capped), await made(capped), await made(capped)];
    n = 0;
    expect((await new Tab(capped, '198.51.100.30').create()).code).toBe(codes[0]);
    n = 0;
    const kept = playHarness({ pick: () => n++ % 15 });
    for (let i = 0; i < 4; i++) await made(kept);
    n = 0;
    expect(codes).not.toContain((await new Tab(kept, '198.51.100.30').create()).code);
    expect(RETIRED_CODES_MAX).toBe(200_000);
  });

  it('close after 30 minutes with no game started, and 3 hours after they were made', async () => {
    const h = playHarness();
    const idle = await lobbyOf(h);
    h.clock.advance(30 * 60_000);
    h.service.tick();
    expect(idle.kim.link!.last('closed')).toEqual({ why: 'idle', message: `The group ${idle.code.slice(0, 4)} ${idle.code.slice(4)} closed because nobody started a game for 30 minutes.` });
    expect(await idle.kim.place()).toEqual({ at: 'home', closed: { code: idle.code, why: 'idle' } });

    const h2 = playHarness();
    const old = await lobbyOf(h2, 2, 'eaters');
    // Games every 25 minutes keep it from idling; after the eighth it is 3 hours old.
    for (let i = 0; i < 8; i++) {
      old.kim.send('start', {});
      await flush();
      h2.clock.advance(25 * 60_000);
      h2.rooms.last().end();
      await flush();
      h2.service.tick();
    }
    expect(old.kim.link!.last('closed')).toMatchObject({ why: 'expired', message: expect.stringContaining('closed after 3 hours.') });
  });

  it('close only after the running game ends when its time is up', async () => {
    const h = playHarness();
    const { kim } = await lobbyOf(h, 2, 'eaters');
    h.clock.advance(2 * 3_600_000 + 59 * 60_000);
    kim.send('start', {});
    await flush();
    h.clock.advance(2 * 60_000);
    h.service.tick();
    expect(kim.link!.all('closed')).toEqual([]);
    h.rooms.last().end();
    await flush();
    h.service.tick();
    expect(kim.link!.last('closed')).toMatchObject({ why: 'expired' });
    expect(kim.link!.all('result')).toHaveLength(1);
  });

  it('a join from another lobby leaves it, with the way back while it is open and has room', async () => {
    const h = playHarness();
    const first = await lobbyOf(h);
    const other = await member(h, first.code, 'Sam');
    const second = await lobbyOf(h);
    expect(await other.join(second.code)).toEqual({ at: 'lobby', code: second.code });
    other.connect();
    expect(other.view().leftOther).toEqual({ code: first.code });
    expect(first.kim.view().places.filter((p) => p.kind === 'person')).toHaveLength(1);
  });

  it('refuse malformed, unknown and closed codes, and a visitor in a running game', async () => {
    const h = playHarness();
    const { code } = await lobbyOf(h);
    const tab = new Tab(h, '198.51.100.40');
    expect(await tab.join('K7RW')).toMatchObject({ error: 'bad_code', message: 'A code has 8 characters: the numbers 2 to 9 and the letters F, K, M, R, T, W and Y.' });
    expect(await tab.join('KKKKKKKK')).toMatchObject({ error: 'no_lobby', message: 'There is no open group with this code. Check the code, or ask for a new one.' });
    await tab.solo();
    expect(await tab.join(code)).toMatchObject({ error: 'in_game', message: 'You are still in a game. You can join this group when it ends.' });
    expect(await tab.create()).toMatchObject({ error: 'in_game' });
  });

  it('a member already in the lobby who joins again goes straight to it', async () => {
    const h = playHarness();
    const { kim, code } = await lobbyOf(h);
    expect(await kim.join(`https://play.example.org/j/${code.toLowerCase()}`)).toEqual({ at: 'lobby', code });
  });
});

describe('limits per address', () => {
  it('3 games running from one address, then play_busy with the network words', async () => {
    const h = playHarness();
    for (let i = 0; i < 3; i++) expect((await new Tab(h, '203.0.113.9').solo()).at).toBe('game');
    const refused = await new Tab(h, '203.0.113.9').solo();
    expect(refused).toEqual({ error: 'play_busy', busy: 'address', message: BUSY_WORDS.address.message, why: undefined });
    expect(BUSY_WORDS.address.message).toBe('Many games are running from your network now. A new one can start when one of them ends.');
    expect((await new Tab(h, '203.0.113.10').solo()).at).toBe('game');
    h.rooms.last().end();
    [...h.rooms.games.values()][0]!.end();
    await flush();
    expect((await new Tab(h, '203.0.113.9').solo()).at).toBe('game');
  });

  it('counts an IPv6 address by its /64', async () => {
    const h = playHarness();
    for (let i = 1; i <= 3; i++) await new Tab(h, `2001:db8:1:2::${i}`).solo();
    expect(await new Tab(h, '2001:db8:1:2:ffff::9').solo()).toMatchObject({ error: 'play_busy', busy: 'address' });
  });

  it('60 games started an hour', async () => {
    const h = playHarness({ play: withLongRule({ limits: { perAddress: { games: 100, lobbies: 8, startsPerHour: 60, codeTries: 30, wrongCodes: 10, newVisitorsPerHour: 1000 }, games: 100, allGames: 100 } }) });
    for (let i = 0; i < 60; i++) {
      expect((await new Tab(h, '203.0.113.11').solo()).at).toBe('game');
      h.rooms.last().end();
      await flush();
    }
    expect(await new Tab(h, '203.0.113.11').solo()).toMatchObject({ error: 'play_busy', busy: 'address' });
    h.clock.advance(3_600_001);
    expect((await new Tab(h, '203.0.113.11').solo()).at).toBe('game');
  });

  it('8 lobbies made and open, then the limit of open lobbies from everyone', async () => {
    const h = playHarness({ play: withLongRule({ limits: { lobbies: 10 } }) });
    const open = async (address: string) => {
      const tab = new Tab(h, address);
      const place = await tab.create();
      if (place.at === 'lobby') tab.connect();
      return place;
    };
    for (let i = 0; i < 8; i++) expect((await open('203.0.113.12')).at).toBe('lobby');
    expect(await open('203.0.113.12')).toMatchObject({ error: 'play_busy', busy: 'address' });
    expect((await open('203.0.113.13')).at).toBe('lobby');
    expect((await open('203.0.113.14')).at).toBe('lobby');
    const refused = await open('203.0.113.15');
    expect(refused).toMatchObject({ error: 'play_busy', busy: 'lobbies', message: 'Many groups are open now. Try again in a few minutes.' });
    expect(h.service.facts().busyToday).toEqual({ site: 0, address: 1, lobbies: 1 });
    expect(h.service.facts().lobbies).toBe(10);
  });

  it('count a lobby toward the limits only once someone joins its room, and close it after 25 seconds if nobody does', async () => {
    const h = playHarness({ play: withLongRule({ limits: { lobbies: 2 } }) });
    // Lobbies made over plain HTTP, with no lobby connection: they hold nothing.
    const idle = [];
    for (let i = 0; i < 5; i++) {
      const tab = new Tab(h, `192.0.2.${i}`);
      idle.push({ tab, place: await tab.create() });
    }
    expect(idle.every((l) => l.place.at === 'lobby')).toBe(true);
    expect(h.service.facts().lobbies).toBe(0);
    const real = await lobbyOf(h);
    expect(h.service.facts().lobbies).toBe(1);
    h.clock.advance(24_000);
    h.service.tick();
    expect(await idle[0]!.tab.place()).toEqual({ at: 'lobby', code: idle[0]!.place.code });
    h.clock.advance(1_000);
    h.service.tick();
    // Closed with nothing said, and its code not retired; the real one stays.
    expect(await idle[0]!.tab.place()).toEqual({ at: 'home' });
    expect(await new Tab(h, '198.51.100.70').join(idle[0]!.place.code)).toMatchObject({ error: 'no_lobby' });
    expect(real.kim.link!.closed).toBeNull();
    expect((await new Tab(h, '198.51.100.71').join(real.code)).at).toBe('lobby');
  });

  it('20 lobbies made an hour from one address, then the address words', async () => {
    const h = playHarness();
    for (let i = 0; i < 20; i++) {
      const tab = new Tab(h, '203.0.113.19');
      expect((await tab.create()).at).toBe('lobby');
      await tab.leave();
    }
    expect(await new Tab(h, '203.0.113.19').create()).toEqual({ error: 'play_busy', busy: 'address', message: BUSY_WORDS.address.message, why: undefined });
    expect((await new Tab(h, '203.0.113.20').create()).at).toBe('lobby');
    h.clock.advance(3_600_001);
    expect((await new Tab(h, '203.0.113.19').create()).at).toBe('lobby');
  });

  it('log lobbies made and closed as one count a minute, not a line each', async () => {
    const h = playHarness({ play: withLongRule({ limits: { perAddress: MANY } }) });
    for (let i = 0; i < 30; i++) {
      const tab = new Tab(h, '203.0.113.21');
      await tab.create();
      await tab.leave();
    }
    expect(h.log.filter((l) => l.message.includes('lobb') || l.message.includes("friends' game"))).toEqual([]);
    h.clock.advance(60_000);
    h.service.tick();
    expect(h.log.filter((l) => l.message.includes("friends' game"))).toEqual([{ level: 'info', message: "Play: 30 friends' game(s) made and 30 closed (30 empty) since the last count" }]);
  });

  it('100 new visitors an hour', async () => {
    const h = playHarness({ play: withLongRule({ limits: { lobbies: 500, perAddress: { ...MANY, newVisitorsPerHour: 100 } } }) });
    for (let i = 0; i < 100; i++) await new Tab(h, '203.0.113.16').create();
    expect(await new Tab(h, '203.0.113.16').create()).toMatchObject({ error: 'play_busy', busy: 'address' });
    expect(visitors(h)).toBe(100);
  });

  it('10 wrong codes and 200 refused tries in 10 minutes, with the wait in the words', async () => {
    const h = playHarness();
    const { code } = await lobbyOf(h);
    const guesser = new Tab(h, '203.0.113.17');
    for (let i = 0; i < 10; i++) expect(await guesser.join('KKKKKKKK')).toMatchObject({ error: 'no_lobby' });
    expect(await guesser.join(code)).toEqual({ error: 'too_many_requests', message: TOO_MANY_TRIES, busy: undefined, why: undefined });
    expect(TOO_MANY_TRIES).toBe('Too many tries. Please wait 10 minutes and try again.');
    h.clock.advance(10 * 60_000 + 1);
    expect(await guesser.join(code)).toEqual({ at: 'lobby', code });

    const tries = new Tab(h, '203.0.113.18');
    for (let i = 0; i < 199; i++) expect(await tries.join('bad')).toMatchObject({ error: 'bad_code' });
    expect(await new Tab(h, '203.0.113.18').join(code)).toEqual({ at: 'lobby', code });
    await tries.join('bad');
    expect(await new Tab(h, '203.0.113.18').join(code)).toMatchObject({ error: 'too_many_requests' });
  });

  it('never count joins that work, so a busy network with the right code is never refused', async () => {
    const h = playHarness({ play: withLongRule({ limits: { perAddress: { ...MANY, wrongCodes: 10, codeTries: 200 } } }) });
    const school = '203.0.113.40';
    for (let i = 0; i < 60; i++) {
      const { code } = await lobbyOf(h);
      const friend = new Tab(h, school);
      expect(await friend.join(code)).toEqual({ at: 'lobby', code });
      // Joining again, by link, while already in it.
      expect(await friend.join(`https://play.example.org/j/${code}`)).toEqual({ at: 'lobby', code });
    }
  });

  it('counts IPv6 wrong codes by /56 too', async () => {
    const h = playHarness();
    const { code } = await lobbyOf(h);
    for (let i = 0; i < 10; i++) await new Tab(h, `2001:db8:0:${(0x1100 + i).toString(16)}::1`).join('KKKKKKKK');
    expect(await new Tab(h, '2001:db8:0:11ff::1').join(code)).toMatchObject({ error: 'too_many_requests' });
    expect(await new Tab(h, '2001:db8:0:1200::1').join(code)).toEqual({ at: 'lobby', code });
  });

  it('after 101 wrong codes in a minute from everyone, addresses with 3 wrong ones are refused whatever they send; others join', async () => {
    const h = playHarness();
    const { code } = await lobbyOf(h);
    for (let i = 0; i < 3; i++) await new Tab(h, '192.0.2.200').join('KKKKKKKK');
    for (let i = 0; i < 98; i++) await new Tab(h, `192.0.2.${i}`).join('KKKKKKKK');
    expect(h.log.filter((l) => l.level === 'warn' && l.message.includes('wrong game codes'))).toHaveLength(1);
    expect(await new Tab(h, '192.0.2.200').join(code)).toMatchObject({ error: 'too_many_requests' });
    // A friend who mistyped once still gets in, and so does everyone else.
    expect(await new Tab(h, '192.0.2.5').join(code)).toEqual({ at: 'lobby', code });
    expect(await new Tab(h, '198.51.100.99').join(code)).toEqual({ at: 'lobby', code });
    h.clock.advance(61_000);
    expect(await new Tab(h, '192.0.2.200').join(code)).toEqual({ at: 'lobby', code });
  });
});

describe('guards', () => {
  it('count only games started in the last 10 seconds, or with a person playing now or in the last 20 seconds, toward games', async () => {
    const h = playHarness({ play: withLongRule({ limits: { games: 2, allGames: 3, perAddress: { games: 10, lobbies: 8, startsPerHour: 60, codeTries: 30, wrongCodes: 10, newVisitorsPerHour: 100 } } }) });
    await new Tab(h).solo();
    await new Tab(h).solo();
    const busy = await new Tab(h).solo();
    expect(busy).toEqual({ error: 'play_busy', busy: 'site', message: BUSY_WORDS.site.message, why: undefined });
    h.clock.advance(21_000);
    expect((await new Tab(h).solo()).at).toBe('game');
    // allGames counts every play game.
    expect(await new Tab(h).solo()).toMatchObject({ error: 'play_busy', busy: 'site' });
    expect(h.service.facts()).toMatchObject({ running: { withPeople: 1, all: 3 }, refusing: 'allGames' });
  });

  it('refuse while the loop is late or the disk is nearly full', async () => {
    const h = playHarness();
    h.readings.set({ loopDelayMs: 41 });
    expect(await new Tab(h).solo()).toMatchObject({ error: 'play_busy', busy: 'site' });
    expect(h.service.facts().refusing).toBe('loopDelay');
    h.readings.set({ loopDelayMs: 40, freeMegabytes: 4999 });
    expect(await new Tab(h).solo()).toMatchObject({ error: 'play_busy', busy: 'site' });
    expect(h.service.facts().refusing).toBe('disk');
    h.readings.set({ freeMegabytes: 5000 });
    expect((await new Tab(h).solo()).at).toBe('game');
  });

  it('refuse a start in a lobby with the busy words', async () => {
    const h = playHarness();
    const { kim } = await lobbyOf(h, 2, 'eaters');
    h.readings.set({ loopDelayMs: 100 });
    kim.send('start', {});
    await flush();
    expect(kim.link!.last('start_refused')).toEqual({ why: 'busy', message: 'Many games are running, so this one cannot start yet. Try again in a minute.' });
    h.readings.set({ loopDelayMs: 0 });
    for (let i = 0; i < 3; i++) await new Tab(h).solo();
    kim.send('start', {});
    await flush();
    expect(kim.link!.last('start_refused')).toEqual({ why: 'busy', message: START_REFUSED_ADDRESS });
  });

  it('refuse everything new while play is paused; running games go on; a visit says it is paused', async () => {
    const h = playHarness();
    const { kim, code } = await lobbyOf(h, 2, 'eaters');
    h.sessions.pauseStudy('play');
    // The closed screen asks with a visit until play is open again; a visitor's own visit says it too.
    expect(new Tab(h).visit()).toMatchObject({ place: { at: 'home' }, playClosed: 'paused' });
    expect(kim.visit()).toMatchObject({ place: { at: 'lobby', code }, playClosed: 'paused' });
    expect(await new Tab(h).solo()).toMatchObject({ error: 'play_closed', why: 'paused', message: 'Play is closed for now. Please come back later.' });
    expect(await new Tab(h).create()).toMatchObject({ error: 'play_closed', why: 'paused' });
    expect(await new Tab(h).join(code)).toMatchObject({ error: 'play_closed', why: 'paused' });
    kim.send('start', {});
    await flush();
    expect(kim.link!.last('start_refused')).toMatchObject({ why: 'closed' });
    h.sessions.resumeStudy('play');
    expect(new Tab(h).visit().playClosed).toBeNull();
    expect((await new Tab(h).solo()).at).toBe('game');
  });
});

describe('games nobody plays', () => {
  it('stop as abandoned after a minute with no person connected; the result says so', async () => {
    const h = playHarness();
    const tab = new Tab(h);
    const place = await tab.solo('eaters', 'long');
    const game = h.rooms.last();
    game.connect(1, true);
    h.clock.advance(5_000);
    h.service.tick();
    game.connect(1, false);
    h.clock.advance(50_000);
    h.service.tick();
    expect(game.over).toBe(false);
    h.clock.advance(10_000);
    h.service.tick();
    await flush();
    expect(game.interrupted).toBe('room_closed');
    expect(h.tables.game(place.game.gameId)!.endedEarly).toBe('abandoned');
    expect(await tab.place()).toMatchObject({ at: 'result', result: { endReason: 'abandoned' } });
  });

  it('keep running when a person comes back within the minute and plays', async () => {
    const h = playHarness();
    await new Tab(h).solo('eaters', 'long');
    const game = h.rooms.last();
    h.clock.advance(50_000);
    h.service.tick();
    game.connect(1, true);
    game.press(1);
    h.clock.advance(5_000);
    h.service.tick();
    game.connect(1, false);
    h.clock.advance(50_000);
    h.service.tick();
    expect(game.over).toBe(false);
  });

  it('stop as abandoned a minute after the start when the person is connected but never presses a key', async () => {
    const h = playHarness();
    const tab = new Tab(h);
    await tab.solo('eaters', 'long');
    const game = h.rooms.last();
    game.connect(1, true);
    h.clock.advance(55_000);
    h.service.tick();
    expect(game.over).toBe(false);
    h.clock.advance(6_000);
    h.service.tick();
    expect(game.interrupted).toBe('room_closed');
    await flush();
    expect(await tab.place()).toMatchObject({ at: 'result', result: { endReason: 'abandoned' } });
  });

  it('keep running while a person presses keys, and stop a minute after the last press', async () => {
    const h = playHarness();
    await new Tab(h).solo('eaters', 'long');
    const game = h.rooms.last();
    game.connect(1, true);
    for (let i = 0; i < 6; i++) {
      h.clock.advance(30_000);
      game.press(1);
      h.service.tick();
    }
    expect(game.over).toBe(false);
    h.clock.advance(59_000);
    h.service.tick();
    expect(game.over).toBe(false);
    h.clock.advance(6_000);
    h.service.tick();
    expect(game.interrupted).toBe('room_closed');
  });

  it('keep running while a connected person who ran out of health watches', async () => {
    const h = playHarness();
    await new Tab(h).solo('eaters', 'long');
    const game = h.rooms.last();
    game.connect(1, true);
    game.out(1);
    for (let i = 0; i < 4; i++) {
      h.clock.advance(30_000);
      h.service.tick();
    }
    expect(game.over).toBe(false);
    expect(h.service.facts().running.withPeople).toBe(1);
  });

  it('count a game nobody plays toward games for its first 10 seconds only', async () => {
    const h = playHarness();
    await new Tab(h).solo('eaters', 'long');
    const game = h.rooms.last();
    game.connect(1, true);
    h.clock.advance(9_000);
    expect(h.service.facts().running.withPeople).toBe(1);
    h.clock.advance(2_000);
    // An open connection alone is not playing.
    expect(h.service.facts().running).toEqual({ withPeople: 0, all: 1 });
    game.press(1);
    expect(h.service.facts().running.withPeople).toBe(1);
  });

  it('stop counting toward games 20 seconds after the last person playing went', async () => {
    const h = playHarness();
    await new Tab(h).solo('eaters', 'long');
    h.clock.advance(15_000);
    h.rooms.last().connect(1, true);
    h.rooms.last().press(1);
    expect(h.service.facts().running.withPeople).toBe(1);
    h.rooms.last().connect(1, false);
    h.clock.advance(19_000);
    expect(h.service.facts().running.withPeople).toBe(1);
    h.clock.advance(2_000);
    expect(h.service.facts().running).toEqual({ withPeople: 0, all: 1 });
  });

  it('let no idle connections hold the site: their games stop counting, then stop', async () => {
    const h = playHarness({ play: withLongRule({ limits: { games: 10, allGames: 15 } }) });
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 3; j++) {
        await new Tab(h, `192.0.2.${i}`).solo('eaters', 'long');
        h.rooms.last().connect(1, true);
      }
    }
    expect(await new Tab(h, '198.51.100.80').solo()).toMatchObject({ error: 'play_busy', busy: 'site' });
    h.clock.advance(11_000);
    expect((await new Tab(h, '198.51.100.80').solo()).at).toBe('game');
    h.clock.advance(50_000);
    h.service.tick();
    await flush();
    expect(h.service.facts().running.all).toBe(1);
  });
});

describe('leaving a friends game', () => {
  it('stops the game at once when the last seated person leaves it, as in solo', async () => {
    const h = playHarness();
    const { kim, code } = await lobbyOf(h, 4, 'eaters', 'long');
    const lee = await member(h, code, 'Lee');
    kim.send('start', {});
    await flush();
    h.clock.advance(10_000);
    expect(await kim.leaveGame()).toEqual({ at: 'lobby', code });
    expect(h.rooms.last().interrupted).toBe('room_closed');
    expect(h.tables.game(h.rooms.last().gameId)!.endedEarly).toBe('left');
    // The lobby is open again at once, and everyone hears the result.
    expect(kim.view()).toMatchObject({ state: 'open', canStart: true });
    expect(lee.link!.last('result')!.result).toMatchObject({ endReason: 'left', secondsPlayed: 9 });
  });

  it('stops it too when the last seated person leaves the lobby', async () => {
    const h = playHarness();
    const { kim, code } = await lobbyOf(h, 4, 'eaters');
    const lee = await member(h, code, 'Lee');
    kim.send('start', {});
    await flush();
    await kim.leave();
    expect(h.rooms.last().interrupted).toBe('room_closed');
    expect(lee.view()).toMatchObject({ state: 'open', creator: 1, you: 1 });
  });

  it('keeps the game while another seated person holds it, connected or not', async () => {
    const h = playHarness();
    const { kim, code } = await lobbyOf(h, 2, null);
    const sam = await member(h, code);
    sam.send('ready', { ready: true });
    kim.send('start', {});
    await flush();
    // Sam's connections dropped; Sam is still in the game.
    sam.disconnect();
    expect(await kim.leaveGame()).toEqual({ at: 'lobby', code });
    expect(h.rooms.last().over).toBe(false);
  });

  it('frees the visitor while the seat plays on to the end', async () => {
    const h = playHarness();
    const { kim, code } = await lobbyOf(h, 2, null);
    const sam = await member(h, code);
    sam.send('ready', { ready: true });
    kim.send('start', {});
    await flush();
    expect(await sam.leaveGame()).toEqual({ at: 'lobby', code });
    expect(h.rooms.last().over).toBe(false);
    expect((await sam.place()).at).toBe('lobby');
    h.rooms.last().end();
    await flush();
    expect(sam.link!.last('result')!.result.you).toBe(2);
  });
});

describe('shutdown', () => {
  it('closes lobbies with no game at once; the others get their result first; place answers with it', async () => {
    const h = playHarness();
    const quiet = await lobbyOf(h);
    const busy = await lobbyOf(h, 2, 'eaters');
    busy.kim.send('start', {});
    await flush();
    const solo = new Tab(h, '198.51.100.50');
    await solo.solo();
    h.service.stopAccepting();
    expect(quiet.kim.link!.last('closed')).toEqual({ why: 'restarting', message: 'The group closed because the site was updated. You can make a new one.' });
    expect(await quiet.kim.place()).toEqual({ at: 'home', closed: { code: quiet.code, why: 'restarting' } });
    expect(await new Tab(h).solo()).toMatchObject({ error: 'play_closed', why: 'restarting', message: 'The game is being updated. This page goes on by itself in a few minutes.' });
    expect(new Tab(h).visit().playClosed).toBe('restarting');
    expect(await new Tab(h).join(busy.code)).toMatchObject({ error: 'play_closed', why: 'restarting' });
    busy.kim.send('start', {});
    for (const game of h.rooms.games.values()) game.end();
    await h.service.idle();
    expect(busy.kim.link!.sent.map((m) => m.type).filter((t) => t === 'result' || t === 'closed')).toEqual(['result', 'closed']);
    expect(busy.kim.link!.last('closed')).toMatchObject({ why: 'restarting' });
    const home = await busy.kim.place();
    expect(home).toMatchObject({ at: 'home', closed: { code: busy.code, why: 'restarting' }, lastResult: { mode: 'friends', you: 1 } });
    expect((await solo.place()).at).toBe('result');
  });
});

describe('errors in the timed work', () => {
  it('are logged and the service goes on', async () => {
    const h = playHarness();
    const { kim } = await lobbyOf(h);
    const link = kim.link!;
    link.send = () => {
      throw new Error('socket gone');
    };
    h.clock.advance(3_000);
    expect(() => h.service.tick()).not.toThrow();
    expect(h.log.some((l) => l.level === 'error' && l.message.includes('Play: Sending lobby beats failed'))).toBe(true);
    expect((await new Tab(h).solo()).at).toBe('game');
  });
});
