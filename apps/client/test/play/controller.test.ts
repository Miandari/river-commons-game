// The play controller: where every answer and every error takes the page, the tokens it keeps, the
// invite link, the lobby connection and what it says, and the game's end.
import { NAME_RESERVED, NAME_TAKEN, type PlayAnswer, type VisitResponse } from '@river/shared';
import { describe, expect, it, vi } from 'vitest';
import type { PlayView } from '../../src/play/controller.js';
import { playStorage } from '../../src/play/storage.js';
import { answer, CODE, CONFIG, DESKTOP, fails, FakePlayApi, gamePlace, lobbyView, ok, PHONE, result, setup, TOKEN, unreachable, where } from './helpers.js';

const started = () => ({ game: gamePlace('friends').game, token: 'game-token-play-0001', rules: 'points', players: gamePlace('friends').players });

describe('the play controller', () => {
  it('starts on the first page without making a visitor, with the first group and rules chosen', async () => {
    const { api, controller } = setup();
    await controller.start();
    expect(where(controller)).toBe('home/main');
    expect(api.callsTo('visit')[0]!.auth).toEqual({ token: null, tab: 'tab-1', gameToken: null });
    expect(api.callsTo('visit')[0]!.body).toEqual({ tab: 'tab-1', device: DESKTOP });
    expect(controller.getState().choice).toEqual({ preset: CONFIG.presets[0]!.id, rules: CONFIG.rules[0]!.id });
    expect(playStorage.visitor()).toBeNull();
  });

  it('forgets a visitor token the server does not know', async () => {
    playStorage.saveVisitor('old-token');
    const { api, controller } = setup();
    api.visitReply = () => ok({ token: null, config: CONFIG, place: { at: 'home' }, deviceProblems: [], playClosed: null });
    await controller.start();
    expect(api.callsTo('visit')[0]!.auth.token).toBe('old-token');
    expect(playStorage.visitor()).toBeNull();
  });

  it('shows the keyboard page on a phone, with the invite code', async () => {
    const api = new FakePlayApi();
    api.deviceProblems = [{ kind: 'mobile', canFix: false, message: 'Please open this link on a computer with a keyboard and a mouse or trackpad.' }];
    const { controller } = setup({ device: () => ({ ...PHONE }), path: `/j/${CODE}` }, api);
    await controller.start();
    expect(controller.getState().screen).toEqual({ name: 'phone', code: CODE });
  });

  it('opens an invite link on its join page, and goes straight to the lobby for one of its members', async () => {
    const first = setup({ path: '/j/k7rw-3f9m' });
    await first.controller.start();
    expect(first.controller.getState().screen).toMatchObject({ name: 'place', view: { name: 'join', code: CODE } });
    expect(first.api.callsTo('join')).toHaveLength(0);

    const api = new FakePlayApi();
    api.visitPlace = { at: 'lobby', code: CODE };
    playStorage.saveVisitor(TOKEN);
    const member = setup({ path: `/j/${CODE}` }, api);
    await member.controller.start();
    expect(where(member.controller)).toBe('lobby/main');
    expect(member.deps.replaceUrl).toHaveBeenCalledWith('/');
  });

  it('puts a link with no code on the first page with its words, and asks nothing', async () => {
    const { api, controller, deps } = setup({ path: '/j/hello' });
    await controller.start();
    expect(where(controller)).toBe('home/main');
    expect(controller.getState().problem).toMatchObject({ action: 'join', error: 'bad_code' });
    expect(controller.getState().codeDraft).toBe('hello');
    expect(deps.replaceUrl).toHaveBeenCalledWith('/');
    await controller.join('not a code');
    expect(api.callsTo('join')).toHaveLength(0);
  });

  it('starts a game with computer players and keeps both tokens', async () => {
    const { api, controller } = setup();
    await controller.start();
    api.replies.solo = () => answer(gamePlace('solo'), 'new-visitor');
    controller.setChoice({ preset: 'helpers', rules: 'health' });
    await controller.playSolo();
    expect(api.callsTo('solo')[0]!.body).toEqual({ preset: 'helpers', rules: 'health' });
    expect(where(controller)).toBe('game/main');
    expect(playStorage.visitor()).toBe('new-visitor');
    expect(playStorage.gameToken()).toBe('game-token-play-0001');
    // Every later request carries the game token, so the server keeps it.
    await controller.refresh();
    expect(api.callsTo('place')[0]!.auth).toEqual({ token: 'new-visitor', tab: 'tab-1', gameToken: 'game-token-play-0001' });
  });

  it('says why a game could not start, each where it belongs', async () => {
    const cases = [
      { error: fails<PlayAnswer>('play_busy', { busy: 'address' }), where: 'home/busy' },
      { error: fails<PlayAnswer>('play_closed', { why: 'paused' }), where: 'closed' },
      { error: fails<PlayAnswer>('play_device'), where: 'phone' },
      { error: fails<PlayAnswer>('taken_over'), where: 'other_tab' },
    ];
    for (const c of cases) {
      const { api, controller } = setup();
      await controller.start();
      controller.show({ name: 'ready' });
      api.replies.solo = () => c.error;
      await controller.playSolo();
      expect(where(controller), JSON.stringify(c.error)).toBe(c.where);
    }
    const { api, controller } = setup();
    await controller.start();
    controller.show({ name: 'ready' });
    api.replies.solo = () => fails('server', { message: 'The game could not start. Please try again.' });
    await controller.playSolo();
    expect(where(controller)).toBe('home/ready');
    expect(controller.getState().problem).toMatchObject({ action: 'solo', message: 'The game could not start. Please try again.' });
  });

  it('keeps the closed screen while play is paused, and goes back to where the person was once it opens', async () => {
    const { api, controller } = setup();
    await controller.start();
    controller.show({ name: 'ready' });
    api.replies.solo = () => fails('play_closed', { why: 'paused' });
    await controller.playSolo();
    const closed = controller.getState().screen;
    expect(closed).toEqual({ name: 'closed', why: 'paused', back: { name: 'ready' } });

    // The screen's own check: a visit that says play is still paused keeps it, and says nothing.
    api.playClosed = 'paused';
    await controller.checkClosed();
    expect(controller.getState().screen).toBe(closed);
    expect(controller.getState().notice).toBeNull();
    // Try again says that nothing changed, on the screen itself (under its button), not in the line at the top.
    await controller.checkClosed(true);
    expect(controller.getState().screen).toEqual({ ...closed, still: true });
    expect(controller.getState().notice).toBeNull();
    // Pressed again, the line goes while it asks, and comes back, so it is said again.
    const again = controller.checkClosed(true);
    expect(controller.getState().screen).toEqual({ ...closed, still: false });
    await again;
    expect(controller.getState().screen).toEqual({ ...closed, still: true });

    api.playClosed = null;
    await controller.checkClosed();
    expect(where(controller)).toBe('home/ready');
    expect(controller.getState().notice).toBeNull();
    expect(api.callsTo('visit')).toHaveLength(5);
    // It never starts a game by itself: nobody may be watching the tab.
    expect(api.callsTo('solo')).toHaveLength(1);
    // Off the closed screen the check asks nothing.
    await controller.checkClosed();
    expect(api.callsTo('visit')).toHaveLength(5);
  });

  it('asks without the visitor token, so a forgotten tab takes the visitor from no other tab, then asks where they are', async () => {
    playStorage.saveVisitor(TOKEN);
    const { api, controller } = setup();
    await controller.start();
    controller.show({ name: 'ready' });
    api.replies.solo = () => fails('play_closed', { why: 'paused' });
    await controller.playSolo();
    api.playClosed = 'paused';
    await controller.checkClosed();
    expect(api.callsTo('visit').at(-1)!.auth).toEqual({ token: null, tab: 'tab-1', gameToken: null });
    expect(api.callsTo('place')).toHaveLength(0);
    expect(playStorage.visitor()).toBe(TOKEN);

    // Open again, but closed once more by the time `place` asks: the screen still covers Ready.
    api.playClosed = null;
    api.replies.place = () => fails('play_closed', { why: 'restarting' });
    await controller.checkClosed();
    expect(api.callsTo('place').at(-1)!.auth.token).toBe(TOKEN);
    expect(controller.getState().screen).toEqual({ name: 'closed', why: 'restarting', back: { name: 'ready' } });
    api.replies.place = () => answer({ at: 'home' });
    await controller.checkClosed();
    expect(where(controller)).toBe('home/ready');

    // Another tab has the visitor now: this one says so, and takes nothing.
    api.replies.solo = () => fails('play_closed', { why: 'paused' });
    await controller.playSolo();
    api.replies.place = () => fails('taken_over');
    await controller.checkClosed();
    expect(where(controller)).toBe('other_tab');
    // This tab had nothing open, so it cannot say what the other has: the screen names the site.
    expect(controller.getState().screen).toEqual({ name: 'other_tab', has: null });
    expect(api.callsTo('visit').every((c, i) => i === 0 || c.auth.token === null)).toBe(true);
  });

  it('waits on the closed screen through a restart: the old server, no server, a new one starting, then open', async () => {
    vi.useFakeTimers();
    const { api, controller } = setup();
    await controller.start();
    controller.show({ name: 'create' });
    api.replies.solo = () => fails('play_closed', { why: 'restarting' });
    await controller.playSolo();
    expect(controller.getState().screen).toMatchObject({ name: 'closed', why: 'restarting', back: { name: 'create' } });

    // The old server, draining.
    api.playClosed = 'restarting';
    await controller.checkClosed();
    expect(where(controller)).toBe('closed');
    // Gone, then the new one answers play_closed while it starts, then it is open.
    const replies = [unreachable<VisitResponse>(), unreachable<VisitResponse>(), fails<VisitResponse>('play_closed', { why: 'restarting' })];
    api.visitReply = () => replies.shift() ?? ok({ token: null, config: CONFIG, place: { at: 'home' }, deviceProblems: [], playClosed: null });
    const check = controller.checkClosed();
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.getState().reconnecting).toMatchObject({ attempt: 1 });
    // A second check while one waits starts no other; Try again tries at once.
    void controller.checkClosed();
    void controller.checkClosed(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.getState().reconnecting).toMatchObject({ attempt: 2 });
    await vi.advanceTimersByTimeAsync(2000);
    await check;
    expect(api.callsTo('visit')).toHaveLength(5);
    expect(controller.getState().reconnecting).toBeNull();
    expect(controller.getState().screen).toMatchObject({ name: 'closed', why: 'restarting', still: true });

    await controller.checkClosed();
    expect(where(controller)).toBe('home/create');
  });

  it('changes the closed screen\'s words when play went from paused to being updated', async () => {
    const { api, controller } = setup();
    await controller.start();
    api.replies.lobbies = () => fails('play_closed', { why: 'paused' });
    controller.show({ name: 'create' });
    await controller.createLobby({ size: 2, rules: 'points', fill: null });
    expect(controller.getState().screen).toMatchObject({ name: 'closed', why: 'paused', back: { name: 'create' } });
    api.playClosed = 'restarting';
    await controller.checkClosed();
    expect(controller.getState().screen).toEqual({ name: 'closed', why: 'restarting', back: { name: 'create' } });
  });

  it('opens as a page load does once play is open, when the closed screen covered the opening', async () => {
    const { api, controller } = setup({ path: `/j/${CODE}` });
    api.visitReply = () => fails('play_closed', { why: 'restarting' });
    await controller.start();
    expect(controller.getState().screen).toEqual({ name: 'closed', why: 'restarting', back: null });
    api.visitReply = null;
    await controller.checkClosed();
    // The invite link's page, as if the server had answered the first time.
    expect(controller.getState().screen).toMatchObject({ name: 'place', view: { name: 'join', code: CODE } });
  });

  it('shows an error from the closed screen\'s check that is not about play being closed', async () => {
    const { api, controller } = setup();
    await controller.start();
    api.replies.solo = () => fails('play_closed', { why: 'paused' });
    await controller.playSolo();
    api.visitReply = () => fails('server');
    await controller.checkClosed();
    expect(controller.getState().screen).toMatchObject({ name: 'error', title: 'The server had a problem' });
  });

  it('asks where the visitor is after in_game, and starts afresh after no_session', async () => {
    playStorage.saveVisitor(TOKEN);
    const { api, controller } = setup();
    await controller.start();
    api.replies.solo = () => fails('in_game');
    api.replies.place = () => answer(gamePlace('solo'));
    await controller.playSolo();
    await vi.waitFor(() => expect(where(controller)).toBe('game/main'));

    api.replies.again = () => fails('no_session');
    await controller.again();
    await vi.waitFor(() => expect(api.callsTo('visit')).toHaveLength(2));
    expect(api.callsTo('visit')[1]!.auth.token).toBeNull();
    expect(playStorage.visitor()).toBeNull();
  });

  it('waits quietly while the server cannot be reached, and says so', async () => {
    vi.useFakeTimers();
    const { api, controller } = setup();
    let tries = 0;
    api.visitReply = () => (++tries < 3 ? unreachable() : ok({ token: null, config: CONFIG, place: { at: 'home' }, deviceProblems: [], playClosed: null }));
    const done = controller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.getState().reconnecting).toMatchObject({ attempt: 1 });
    await vi.advanceTimersByTimeAsync(4000);
    await done;
    expect(controller.getState().reconnecting).toBeNull();
    expect(where(controller)).toBe('home/main');
  });

  it('joins by code with the name kept in this browser, and says each refusal under the field', async () => {
    playStorage.saveName('Sam');
    const { api, controller, lobby } = setup();
    await controller.start();
    for (const error of ['no_lobby', 'lobby_full', 'removed', 'in_game'] as const) {
      api.replies.join = () => fails(error);
      await controller.join('k7rw 3f9m');
      expect(controller.getState().problem).toMatchObject({ action: 'join', error });
      expect(where(controller)).toBe('home/main');
    }
    api.replies.join = () => fails('too_many_requests', { message: 'Too many tries. Please wait 10 minutes and try again.' });
    await controller.join(`https://play.example/j/${CODE}`);
    expect(controller.getState().problem?.message).toBe('Too many tries. Please wait 10 minutes and try again.');
    expect(api.callsTo('join').at(-1)!.body).toEqual({ code: CODE, name: 'Sam' });

    api.replies.join = () => answer({ at: 'lobby', code: CODE }, 'made-now');
    await controller.join(CODE);
    expect(where(controller)).toBe('lobby/main');
    expect(lobby.joins).toEqual([{ token: 'made-now', tab: 'tab-1' }]);
    expect(playStorage.lobbyCode()).toBe(CODE);
  });

  it('leaves out a name that does not pass the rule', async () => {
    const { api, controller } = setup();
    await controller.start();
    api.replies.join = () => answer({ at: 'lobby', code: CODE });
    await controller.join(CODE, '<b>no</b>');
    expect(api.callsTo('join')[0]!.body).toEqual({ code: CODE });
  });

  it('says a refused game with friends under Create', async () => {
    const { api, controller } = setup();
    await controller.start();
    controller.show({ name: 'create' });
    api.replies.lobbies = () => fails('play_busy', { busy: 'lobbies', message: 'Many groups are open now. Try again in a few minutes.' });
    await controller.createLobby({ size: 4, rules: 'points', fill: null });
    expect(where(controller)).toBe('home/create');
    expect(controller.getState().problem).toMatchObject({ action: 'create', message: 'Many groups are open now. Try again in a few minutes.' });
  });

  it('follows the lobby: its view, what changed, a refused start, the game and its result', async () => {
    const { api, controller, lobby } = setup();
    await controller.start();
    api.replies.lobbies = () => answer({ at: 'lobby', code: CODE });
    await controller.createLobby({ size: 4, rules: 'points', fill: 'people_like' });
    const handlers = lobby.handlers!;
    handlers.onConnection('open');
    handlers.onView(lobbyView({ places: lobbyView().places.map((p) => (p.seat === 2 ? { seat: 2, letter: 'B', kind: 'computer', label: 'People-like' } : p)) }));
    handlers.onView(lobbyView());
    expect(controller.getState().lobby).toMatchObject({ connection: 'open', said: 'Player B joined.' });

    expect(controller.sendStart()).toBe(true);
    expect(lobby.sent.at(-1)).toEqual({ type: 'start', payload: {} });
    handlers.onStartRefused({ why: 'busy', message: 'Many games are running, so this one cannot start yet. Try again in a minute.' });
    expect(controller.getState().lobby?.refused).toMatch(/^Many games are running/);

    const onGameStarting = vi.fn();
    Object.assign((controller as unknown as { deps: { onGameStarting?: () => void } }).deps, { onGameStarting });
    handlers.onStarted(started());
    expect(where(controller)).toBe('game/main');
    expect(onGameStarting).toHaveBeenCalled();
    expect(controller.getState().starting).toBe('play-0001');
    // The lobby connection stays open through the game, to hear the result.
    expect(lobby.closed).toBe(0);
    handlers.onResult(result({ mode: 'friends', you: 2 }));
    expect(controller.getState().lobby?.result?.gameId).toBe('play-0001');

    api.replies.place = () => answer({ at: 'lobby', code: CODE });
    await controller.gameOver('play-0001');
    expect(controller.getState().screen).toMatchObject({ name: 'place', place: { at: 'lobby' }, view: { name: 'last', gameId: 'play-0001' } });
  });

  it('says when a message could not reach the lobby', async () => {
    const { api, controller, lobby } = setup();
    await controller.start();
    api.replies.join = () => answer({ at: 'lobby', code: CODE });
    await controller.join(CODE);
    lobby.open = false;
    expect(controller.sendReady(true)).toBe(false);
    expect(controller.getState().lobby?.unsent).toBe(true);
    lobby.open = true;
    controller.sendName('Sam');
    expect(controller.getState().lobby?.unsent).toBe(false);
  });

  it('goes to the first page with the words of a lobby that closed, or of a removal', async () => {
    const { api, controller, lobby } = setup();
    await controller.start();
    api.replies.join = () => answer({ at: 'lobby', code: CODE });
    await controller.join(CODE);
    lobby.handlers!.onView(lobbyView({ you: 2 }));
    api.replies.place = () => answer({ at: 'home', closed: { code: CODE, why: 'idle' } });
    lobby.handlers!.onClosed({ why: 'idle', message: 'The group K7RW 3F9M closed because nobody started a game for 30 minutes.' });
    expect(controller.getState().screen).toMatchObject({ name: 'place', place: { at: 'home', closed: { code: CODE, why: 'idle' } } });
    expect(controller.closedWords(CODE)).toBe('The group K7RW 3F9M closed because nobody started a game for 30 minutes.');
    expect(lobby.closed).toBe(1);
  });

  it('shows the other tab screen when the lobby says another tab took over, and takes it back on request', async () => {
    const { api, controller, lobby } = setup();
    await controller.start();
    api.replies.join = () => answer({ at: 'lobby', code: CODE });
    await controller.join(CODE);
    lobby.handlers!.onTakenOver();
    expect(where(controller)).toBe('other_tab');
    // The group was taken from this tab: the other one has it.
    expect(controller.getState().screen).toEqual({ name: 'other_tab', has: 'lobby' });
    api.visitPlace = { at: 'lobby', code: CODE };
    await controller.takeOver();
    expect(api.callsTo('visit').at(-1)!.body).toMatchObject({ takeOver: true });
    expect(where(controller)).toBe('lobby/main');
  });

  it('asks again after Continue until the result is made', async () => {
    vi.useFakeTimers();
    const { api, controller } = setup();
    await controller.start();
    api.replies.solo = () => answer(gamePlace('solo'));
    await controller.playSolo();
    let asked = 0;
    api.replies.place = () => (++asked < 3 ? answer(gamePlace('solo')) : answer({ at: 'result', result: result(), again: { preset: 'helpers', rules: 'points' } }));
    const done = controller.gameOver('play-0001');
    await vi.advanceTimersByTimeAsync(2500);
    await done;
    expect(asked).toBe(3);
    expect(where(controller)).toBe('result/main');
  });

  it('leaves a game with friends for the lobby, and a game with computer players for its result', async () => {
    const { api, controller } = setup();
    await controller.start();
    api.replies.solo = () => answer(gamePlace('friends'));
    await controller.playSolo();
    api.replies.leaveGame = () => answer({ at: 'lobby', code: CODE });
    await controller.leaveGame();
    expect(where(controller)).toBe('lobby/main');

    api.replies.solo = () => answer(gamePlace('solo', 'play-0002'));
    await controller.playSolo();
    api.replies.leaveGame = () => answer({ at: 'result', result: result({ endReason: 'left', gameId: 'play-0002' }), again: { preset: 'people_like', rules: 'points' } });
    await controller.leaveGame();
    expect(where(controller)).toBe('result/main');
  });

  it('starts Ready and Try again from the group of the result shown', async () => {
    playStorage.saveVisitor(TOKEN);
    const api = new FakePlayApi();
    api.visitPlace = { at: 'result', result: result(), again: { preset: 'mixed', rules: 'health' } };
    const { controller } = setup({}, api);
    await controller.start();
    expect(controller.getState().choice).toEqual({ preset: 'mixed', rules: 'health' });
  });

  it('hears a game that is already on screen started again without starting it again', async () => {
    playStorage.saveVisitor(TOKEN);
    playStorage.saveLobbyCode(CODE);
    const api = new FakePlayApi();
    api.visitPlace = gamePlace('friends');
    const { controller, lobby } = setup({}, api);
    await controller.start();
    // A refresh mid-game: the lobby connection opens for the game's result, and the lobby says started again.
    expect(lobby.joins).toEqual([{ token: TOKEN, tab: 'tab-1' }]);
    lobby.handlers!.onStarted(started());
    expect(controller.getState().starting).toBeNull();
    expect(where(controller)).toBe('game/main');
  });

  it('asks for a wider window before playing, and goes back once it is wide enough', async () => {
    let width = 700;
    const { api, controller } = setup({ device: () => ({ ...DESKTOP, width }) });
    await controller.start();
    controller.show({ name: 'ready' });
    await controller.playSolo();
    expect(api.callsTo('solo')).toHaveLength(0);
    expect(controller.getState().screen).toMatchObject({ view: { name: 'narrow', back: { name: 'ready' } } });
    controller.recheckWidth();
    expect(where(controller)).toBe('home/narrow');
    width = 1200;
    controller.recheckWidth();
    expect(where(controller)).toBe('home/ready');
  });

  it('says once that a lobby this tab was in is gone', async () => {
    playStorage.saveVisitor(TOKEN);
    playStorage.saveLobbyCode(CODE);
    const { controller } = setup();
    await controller.start();
    expect(controller.getState().gone).toBe(CODE);
    expect(playStorage.lobbyCode()).toBeNull();
  });

  it('keeps the view open in this tab across a reload, if it still fits the place', async () => {
    const first = setup();
    await first.controller.start();
    first.controller.show({ name: 'create' });
    const again = setup({ reloaded: true });
    await again.controller.start();
    expect(where(again.controller)).toBe('home/create');

    // A tab that had the old Choose screen open goes to Ready, where the choice is now.
    playStorage.saveView({ name: 'choose' } as unknown as PlayView);
    const older = setup({ reloaded: true });
    await older.controller.start();
    expect(where(older.controller)).toBe('home/ready');

    // A view of the first page does not fit a lobby.
    const api = new FakePlayApi();
    api.visitPlace = { at: 'lobby', code: CODE };
    playStorage.saveVisitor(TOKEN);
    const inLobby = setup({ reloaded: true }, api);
    await inLobby.controller.start();
    expect(where(inLobby.controller)).toBe('lobby/main');
  });

  it('starts on the first page when the address is opened again, not reloaded', async () => {
    const first = setup();
    await first.controller.start();
    first.controller.show({ name: 'ready' });
    const typedAgain = setup();
    await typedAgain.controller.start();
    expect(where(typedAgain.controller)).toBe('home/main');
    // And a reload after that keeps the first page too.
    const reloaded = setup({ reloaded: true });
    await reloaded.controller.start();
    expect(where(reloaded.controller)).toBe('home/main');
  });

  it('goes back to the first page from Ready, Create and the pages, and leaves a result for it', async () => {
    const { api, controller } = setup();
    await controller.start();
    for (const view of [{ name: 'ready' }, { name: 'create' }, { name: 'pages', for: 'solo' }] as const) {
      controller.show(view);
      await controller.toFirstPage();
      expect(where(controller)).toBe('home/main');
    }
    expect(api.callsTo('leave')).toHaveLength(0);

    api.replies.solo = () => answer(gamePlace('solo'));
    await controller.playSolo();
    api.replies.leaveGame = () => answer({ at: 'result', result: result({ endReason: 'left' }), again: { preset: 'people_like', rules: 'points' } });
    await controller.leaveGame();
    controller.show({ name: 'ready' });
    expect(where(controller)).toBe('result/ready');
    api.replies.leave = () => answer({ at: 'home' });
    await controller.toFirstPage();
    expect(api.callsTo('leave')).toHaveLength(1);
    expect(where(controller)).toBe('home/main');
  });

  it('takes this tab back quietly on the first page when the other tab holds no game or lobby', async () => {
    playStorage.saveVisitor(TOKEN);
    const { api, controller } = setup();
    await controller.start();
    controller.show({ name: 'ready' });
    api.replies.place = () => fails('taken_over');
    await controller.checkTakeover();
    // A visit without takeOver: the server moves the visitor back only when nothing is open elsewhere.
    expect(api.callsTo('visit').at(-1)!.body).not.toHaveProperty('takeOver');
    expect(where(controller)).toBe('home/ready');

    api.visitPlace = { at: 'other_tab', has: 'game' };
    await controller.checkTakeover();
    expect(where(controller)).toBe('other_tab');
    // As the server said.
    expect(controller.getState().screen).toEqual({ name: 'other_tab', has: 'game' });
  });

  it('never asks on the pages with a connection of their own (they hear a takeover from it)', async () => {
    playStorage.saveVisitor(TOKEN);
    const { api, controller } = setup();
    api.visitPlace = { at: 'lobby', code: CODE };
    await controller.start();
    api.replies.place = () => fails('taken_over');
    await controller.checkTakeover();
    expect(api.callsTo('place')).toHaveLength(0);
    expect(where(controller)).toBe('lobby/main');
  });

  it('goes on with what was pressed in a narrow window once it is wide enough', async () => {
    let width = 700;
    const { api, controller, lobby } = setup({ device: () => ({ ...DESKTOP, width }) });
    await controller.start();
    api.replies.join = () => answer({ at: 'lobby', code: CODE });
    await controller.join(CODE);
    lobby.handlers!.onView(lobbyView({ you: 2 }));
    // A member's I am ready.
    expect(controller.sendReady(true)).toBe(false);
    expect(where(controller)).toBe('lobby/narrow');
    expect(lobby.sent).toEqual([]);
    controller.recheckWidth();
    expect(lobby.sent).toEqual([]);
    width = 1280;
    controller.recheckWidth();
    expect(where(controller)).toBe('lobby/main');
    expect(lobby.sent).toEqual([{ type: 'ready', payload: { ready: true } }]);
    // A further resize sends nothing more.
    controller.recheckWidth();
    expect(lobby.sent).toHaveLength(1);

    // The creator's Start, the same way; Go back drops it.
    width = 700;
    expect(controller.sendStart()).toBe(false);
    const screen = controller.getState().screen;
    if (screen.name === 'place' && screen.view.name === 'narrow') controller.show(screen.view.back);
    width = 1280;
    controller.recheckWidth();
    expect(lobby.sent).toHaveLength(1);
    width = 700;
    controller.sendStart();
    width = 1280;
    controller.recheckWidth();
    expect(lobby.sent.at(-1)).toEqual({ type: 'start', payload: {} });
  });

  it('starts the game or the practice round pressed in a narrow window once it is wide enough', async () => {
    let width = 700;
    const { api, controller } = setup({ device: () => ({ ...DESKTOP, width }) });
    await controller.start();
    controller.show({ name: 'ready' });
    controller.showToPlay({ name: 'practice', for: 'solo' });
    width = 1280;
    controller.recheckWidth();
    expect(where(controller)).toBe('home/practice');

    controller.show({ name: 'ready' });
    width = 700;
    await controller.playSolo();
    expect(api.callsTo('solo')).toHaveLength(0);
    api.replies.solo = () => answer(gamePlace('solo'));
    width = 1280;
    controller.recheckWidth();
    await vi.waitFor(() => expect(where(controller)).toBe('game/main'));
    expect(api.callsTo('solo')).toHaveLength(1);
  });

  it('tells the lobby\'s name field when the name sent with the join was left out', async () => {
    const { api, controller, lobby } = setup();
    await controller.start();
    api.replies.join = () => answer({ at: 'lobby', code: CODE });
    await controller.join(CODE, 'Kim');
    expect(api.callsTo('join')[0]!.body).toEqual({ code: CODE, name: 'Kim' });
    // Kim is the creator's name: the lobby left it out of this member's place.
    lobby.handlers!.onView(lobbyView({ you: 2 }));
    expect(controller.getState().lobby?.nameLeftOut).toEqual({ name: 'Kim', problem: NAME_TAKEN });
    // Said once: later views do not bring it back.
    lobby.handlers!.onView(lobbyView({ you: 2 }));
    expect(controller.getState().lobby?.nameLeftOut).toEqual({ name: 'Kim', problem: NAME_TAKEN });

    // A name kept is not a problem.
    const kept = setup();
    await kept.controller.start();
    kept.api.replies.join = () => answer({ at: 'lobby', code: CODE });
    await kept.controller.join(CODE, 'Sam');
    const view = lobbyView({ you: 2 });
    kept.lobby.handlers!.onView({ ...view, places: view.places.map((p) => (p.seat === 2 && p.kind === 'person' ? { ...p, name: 'Sam' } : p)) });
    expect(kept.controller.getState().lobby?.nameLeftOut).toBeNull();
  });

  it('does not send a name that looks like the page\'s labels, and says so in the lobby', async () => {
    const { api, controller, lobby } = setup();
    await controller.start();
    api.replies.join = () => answer({ at: 'lobby', code: CODE });
    await controller.join(CODE, 'Player B');
    expect(api.callsTo('join')[0]!.body).toEqual({ code: CODE });
    lobby.handlers!.onView(lobbyView({ you: 2 }));
    expect(controller.getState().lobby?.nameLeftOut).toEqual({ name: 'Player B', problem: NAME_RESERVED });
  });
});
