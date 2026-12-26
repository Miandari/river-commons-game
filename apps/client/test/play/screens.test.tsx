// The play pages through the real screens against a fake server: each screen's words, focus and
// live lines; the code field and the join page; returning players skipping the pages; the lobby as
// creator and as member; fields the lobby's view never overwrites; the results; the game's props.
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { NAME_PROBLEM, NAME_RESERVED, NAME_TAKEN, type LobbyView } from '@river/shared';
import { PLAY_NOTICES } from '../../src/play/controller.js';
import { PlayFlow } from '../../src/play/PlayFlow.js';
import { Closed, CLOSED_CHECK_MS, otherTabTitle } from '../../src/play/screens/Status.js';
import { playStorage } from '../../src/play/storage.js';
import { answer, CODE, CONFIG, gamePlace, lobbyView, result, setup, TOKEN, type Setup } from './helpers.js';

vi.mock('../../src/field/index.js', () => import('../stubs/field.js'));
vi.mock('../../src/sound/index.js', () => import('../stubs/sound.js'));

async function open(s: Setup = setup()) {
  render(<PlayFlow controller={s.controller} />);
  await act(() => s.controller.start());
  return s;
}

const heading = (name: string | RegExp) => screen.findByRole('heading', { level: 1, name });
const click = (name: string | RegExp) => act(async () => fireEvent.click(screen.getByRole('button', { name })));
const text = (node: HTMLElement | null) => node?.textContent?.replace(/\u00a0/g, ' ') ?? '';
/** A paragraph whose words, names and all, are exactly these (names sit in <bdi> elements within it). */
const sentence = (words: string) => screen.getByText((_, node) => node?.tagName === 'P' && text(node as HTMLElement) === words);
const querySentence = (words: string) => screen.queryByText((_, node) => node?.tagName === 'P' && text(node as HTMLElement) === words);

async function inLobby(view: LobbyView, s = setup()) {
  s.api.replies.join = () => answer({ at: 'lobby', code: CODE });
  await open(s);
  await act(() => s.controller.join(CODE));
  await act(async () => {
    s.lobby.handlers!.onConnection('open');
    s.lobby.handlers!.onView(view);
  });
  return s;
}

describe('the play pages', () => {
  it('open on the first page: what the game is, the two ways to play, the code field, the credit and the notice', async () => {
    await open();
    const title = await heading('Clean Up');
    expect(document.activeElement).toBe(title);
    expect(document.title).toBe('Clean Up');
    expect(screen.getByText(/Walk into an orange to eat it and score a point\./)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Play with computer players' }).className).toContain('button--primary');
    expect(screen.getByRole('button', { name: 'Play with friends' }).className).not.toContain('button--primary');
    expect(screen.getByRole('textbox', { name: 'Group code' })).toBeTruthy();
    expect(screen.getByText('Have a code from a friend?')).toBeTruthy();
    // One quiet line about the original, its link a part of the sentence.
    const credit = sentence('Clean Up was first made at DeepMind to study cooperation between AI agents. This version is for people, and its code is open.');
    expect(credit.className).toContain('quiet');
    expect(within(credit).getByRole('link', { name: 'its code is open' }).getAttribute('href')).toBe('https://github.com/Miandari/river-commons-game');
    const notice = screen.getByRole('region', { name: CONFIG.notice.title });
    expect(within(notice).getByText(/Games are kept for 30 days/)).toBeTruthy();
    expect(within(notice).getByRole('link', { name: 'About this project' }).getAttribute('href')).toBe('https://miandari.dev/#clean-up-game');
  });

  it('take the site\'s name and the credit from the play file, never their own', async () => {
    const s = setup();
    s.api.visitReply = () => ({ ok: true, value: { token: null, config: { ...CONFIG, name: 'Orchard', credit: { text: 'Made here.', link: null } }, place: { at: 'home' }, deviceProblems: [], playClosed: null } });
    await open(s);
    await heading('Orchard');
    expect(document.title).toBe('Orchard');
    expect(sentence('Made here.').querySelector('a')).toBeNull();
    await click('Play with friends');
    expect(document.title).toBe('Play with friends: Orchard');
    s.controller.dispose();
    document.body.innerHTML = '';

    const none = setup();
    none.api.visitReply = () => ({ ok: true, value: { token: null, config: { ...CONFIG, credit: null }, place: { at: 'home' }, deviceProblems: [], playClosed: null } });
    await open(none);
    await heading('Clean Up');
    expect(document.querySelector('.play-credit')).toBeNull();
  });

  it('show the pages the first time, with Skip the rest, and go straight to Ready after that', async () => {
    const first = await open();
    await click('Play with computer players');
    await heading('The field');
    expect(text(screen.getByText(/^Page 1 of/))).toMatch(/^Page 1 of \d+$/);
    expect(screen.getByText('The others are computer players. Their labels say (computer).')).toBeTruthy();
    await click('Next');
    await heading('Moving');
    await click('Skip the rest');
    await heading('Ready to play');
    expect(playStorage.hasRead('points')).toBe(true);
    first.controller.dispose();
    document.body.innerHTML = '';

    const again = setup({ reloaded: true });
    render(<PlayFlow controller={again.controller} />);
    await act(() => again.controller.start());
    await heading('Ready to play');
    // A reload keeps the view open in this tab; from the first page, Play goes straight to Ready too.
    act(() => again.controller.show({ name: 'main' }));
    await click('Play with computer players');
    await heading('Ready to play');
  });

  it('choose the computer players and the rules on Ready itself, each list with the chosen one\'s description under it', async () => {
    playStorage.markRead('points');
    playStorage.markRead('health');
    const s = await open();
    await click('Play with computer players');
    await heading('Ready to play');
    expect(document.title).toBe('Ready to play: Clean Up');
    expect(text(screen.getByText(/^You play with 3/))).toBe('You play with 3 computer players. After the game you see what each one did.');
    // Two real radio groups, one line per choice, the shipped defaults chosen.
    const players = screen.getByRole('group', { name: 'Computer players' });
    const rules = screen.getByRole('group', { name: 'Rules' });
    expect(within(players).getAllByRole('radio').map((r) => r.closest('label')!.textContent)).toEqual(['People-like', 'Only eaters', 'Helpers', 'Last-minute fixers', 'Mixed', 'Surprise me']);
    expect(within(rules).getAllByRole('radio').map((r) => r.closest('label')!.textContent)).toEqual(['Points', 'With health']);
    const chosen = (group: HTMLElement) => within(group).getAllByRole('radio').find((r) => (r as HTMLInputElement).checked)!;
    const about = (radio: HTMLElement) => text(document.getElementById(radio.getAttribute('aria-describedby')!));
    expect(about(chosen(players))).toBe('They come and go from the river as often as people did in a 2023 study.');
    expect(about(chosen(rules))).toBe('Eat oranges to score points. Nobody runs out.');
    // Only the chosen radio is described, by the one place under its list.
    expect(within(players).getAllByRole('radio').filter((r) => r.hasAttribute('aria-describedby'))).toHaveLength(1);
    expect(text(screen.getByText(/^The game lasts/))).toBe('The game lasts 3 minutes. Use the arrow keys or the W, A, S and D keys to move.');
    // Start is the one filled pill.
    expect(screen.getByRole('button', { name: 'Start the game' }).className).toContain('button--primary');
    expect(screen.getByRole('button', { name: 'Practice first' }).className).not.toContain('button--primary');
    expect(screen.queryByRole('button', { name: 'Change the computer players' })).toBeNull();

    const place = document.getElementById(chosen(players).getAttribute('aria-describedby')!);
    fireEvent.click(screen.getByRole('radio', { name: 'Only eaters' }));
    fireEvent.click(screen.getByRole('radio', { name: 'With health' }));
    // The description changes in the same place.
    expect(document.getElementById(chosen(players).getAttribute('aria-describedby')!)).toBe(place);
    expect(about(chosen(players))).toBe('They only eat oranges. The oranges soon stop growing unless you take out trash.');
    expect(about(chosen(rules))).toBe('Your health falls every second and an orange fills it up again. At 0 you are out for the rest of the game.');
    expect(text(screen.getByText(/^The game lasts/))).toBe('The game lasts up to 3 minutes. It ends early if everyone runs out of health. Use the arrow keys or the W, A, S and D keys to move.');
    // Kept in the tab, as before.
    expect(playStorage.choice()).toEqual({ preset: 'eaters', rules: 'health' });
    s.api.replies.solo = () => answer(gamePlace('solo'));
    await click('Start the game');
    expect(s.api.callsTo('solo')[0]!.body).toEqual({ preset: 'eaters', rules: 'health' });
    expect(await screen.findByTestId('game')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'See what each player did' })).toBeTruthy();
  });

  it('say on Ready that Surprise me tells who they were after the game', async () => {
    playStorage.markRead('points');
    await open();
    await click('Play with computer players');
    fireEvent.click(screen.getByRole('radio', { name: 'Surprise me' }));
    const radio = screen.getByRole('radio', { name: 'Surprise me' });
    expect(text(document.getElementById(radio.getAttribute('aria-describedby')!))).toBe('Three computer players picked at random. You find out after the game.');
  });

  it('take a code or a whole invite link in the first page field, and say a refusal under it', async () => {
    const s = await open();
    let release: () => void = () => {};
    s.api.replies.join = () => new Promise((resolve) => (release = () => resolve(answer({ at: 'home' })))).then(() => {
      throw new Error('unused');
    });
    s.api.replies.join = () => new Promise((resolve) => (release = () => resolve(answer({ at: 'home' }))));
    fireEvent.change(screen.getByRole('textbox', { name: 'Group code' }), { target: { value: `https://play.example/j/${CODE.toLowerCase()}` } });
    await click('Join');
    expect(screen.getByText('Joining the group')).toBeTruthy();
    expect(s.api.callsTo('join')[0]!.body).toEqual({ code: CODE });
    await act(async () => release());

    s.api.replies.join = () => ({ ok: false, kind: 'api', status: 404, error: { error: 'no_lobby', message: 'There is no open group with this code. Check the code, or ask for a new one.' } });
    await click('Join');
    expect((await screen.findByRole('alert')).textContent).toBe('There is no open group with this code. Check the code, or ask for a new one.');
    expect(screen.getByRole('textbox', { name: 'Group code' }).getAttribute('aria-invalid')).toBe('true');

    fireEvent.change(screen.getByRole('textbox', { name: 'Group code' }), { target: { value: 'O0O0' } });
    await click('Join');
    expect(screen.getByRole('alert').textContent).toMatch(/^A code has 8 characters/);
    expect(s.api.callsTo('join')).toHaveLength(2);
  });

  it('say on the first page what happened to the last game with friends', async () => {
    playStorage.saveVisitor(TOKEN);
    const cases = [
      { place: { at: 'home' as const, left: { code: CODE } }, words: 'You left the group K7RW 3F9M.', again: true },
      { place: { at: 'home' as const, removed: { code: CODE, why: 'away' as const } }, words: 'You were away for more than 2 minutes, so you left the group K7RW 3F9M.', again: true },
      { place: { at: 'home' as const, removed: { code: CODE, why: 'by_creator' as const } }, words: 'The person who made the group K7RW 3F9M took you out of it.', again: false },
      { place: { at: 'home' as const, closed: { code: CODE, why: 'idle' as const } }, words: 'The group K7RW 3F9M closed because nobody started a game for 30 minutes.', again: false },
      { place: { at: 'home' as const, closed: { code: CODE, why: 'restarting' as const } }, words: 'The group closed because the site was updated. You can make a new one.', again: false },
    ];
    for (const c of cases) {
      const s = setup();
      s.api.visitPlace = c.place;
      const { unmount } = render(<PlayFlow controller={s.controller} />);
      await act(() => s.controller.start());
      expect(text(screen.getByText(c.words.slice(0, 20), { exact: false }).closest('p'))).toContain(c.words);
      expect(Boolean(screen.queryByRole('button', { name: 'Join it again' }))).toBe(c.again);
      if (c.again) {
        await click('Join it again');
        expect(s.api.callsTo('join')[0]!.body).toEqual({ code: CODE });
      }
      unmount();
      s.controller.dispose();
    }
  });

  it('send nothing from an invite link until Join is pressed, and check the name first', async () => {
    const s = setup({ path: `/j/${CODE}` });
    await open(s);
    await heading('Join a group');
    expect(document.title).toBe('Join a group: Clean Up');
    // Whoever opens the link has seen nothing else: the site's name and what the game is, in the first page's words.
    expect(screen.getByText('A friend asked you to play Clean Up.').className).toContain('lead');
    expect(screen.getByText(/^Oranges grow in an orchard beside a river\./)).toBeTruthy();
    expect(text(screen.getByText(/^A game lasts/))).toBe('A game lasts 3 minutes. You move with the arrow keys.');
    expect(text(screen.getByText(/You have the code of a group/))).toBe('You have the code of a group: K7RW 3F9M.');
    expect(screen.getByText('Optional. Only the players in this group see it. It is not saved.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Make your own group instead' })).toBeTruthy();
    expect(s.api.callsTo('join')).toHaveLength(0);
    const name = screen.getByRole('textbox', { name: 'Your name' });
    fireEvent.change(name, { target: { value: '<script>' } });
    await click('Join the group');
    expect(screen.getByRole('alert').textContent).toBe(NAME_PROBLEM);
    expect(document.activeElement).toBe(name);
    expect(s.api.callsTo('join')).toHaveLength(0);
    fireEvent.change(name, { target: { value: '  Sam  ' } });
    s.api.replies.join = () => answer({ at: 'lobby', code: CODE });
    await click('Join the group');
    expect(s.api.callsTo('join')[0]!.body).toEqual({ code: CODE, name: 'Sam' });
    expect(playStorage.name()).toBe('Sam');
    expect(s.deps.replaceUrl).toHaveBeenCalledWith('/');
  });

  it('say on the join page that joining leaves the other group', async () => {
    playStorage.saveVisitor(TOKEN);
    const s = setup({ path: '/j/R2W9MT4K' });
    s.api.visitPlace = { at: 'lobby', code: CODE };
    await open(s);
    await heading('Join a group');
    expect(screen.getByText('Joining takes you out of the group K7RW 3F9M.')).toBeTruthy();
  });

  it('show a lobby to its creator: the code, the link, the players, Remove and its undo, Start', async () => {
    const s = await inLobby(lobbyView({ removed: [{ id: 'r-1', label: 'Sam' }] }));
    await heading('Waiting for friends');
    expect(screen.getByText('Code: K 7 R W 3 F 9 M')).toBeTruthy();
    expect(screen.getByText(`${window.location.origin}/j/${CODE}`)).toBeTruthy();
    // The address a code read aloud is typed on is named: the friend has never seen it.
    expect(screen.getByText(`Send this link to your friends, or read them the code. They can open ${window.location.host} and type it there.`)).toBeTruthy();
    expect(screen.getByRole('heading', { name: /^Players, 2\speople and 2\scomputer players$/ })).toBeTruthy();
    const rows = within(screen.getByRole('list')).getAllByRole('listitem');
    expect(rows.map((r) => text(r))).toEqual(['AA: Kim (you), starts the games', 'BB: Player B, not ready yet' + 'Remove', 'CC: Computer player: People-like', 'DD: Computer player: People-like']);
    await click('Remove Player B');
    expect(s.lobby.sent.at(-1)).toEqual({ type: 'remove', payload: { seat: 2 } });
    const removed = sentence('Sam was removed. They cannot join again with the code. Let them join again');
    expect(removed.querySelector('bdi')?.textContent).toBe('Sam');
    await click('Let them join again');
    expect(s.lobby.sent.at(-1)).toEqual({ type: 'allow', payload: { id: 'r-1' } });
    await click('Start the game');
    expect(s.lobby.sent.at(-1)).toEqual({ type: 'start', payload: {} });
    expect(text(screen.getByText(/^4 players\./))).toContain('4 players. Points. Empty places get computer players: People-like.');
    expect(screen.getByRole('button', { name: 'Leave this group' })).toBeTruthy();
    expect(document.title).toBe('Waiting for friends: Clean Up');
    // The screen's one action and the settings come right after the players, before the name form.
    const order = [screen.getByRole('heading', { name: /^Players,/ }), screen.getByRole('button', { name: 'Start the game' }), screen.getByRole('button', { name: 'Change' }), screen.getByRole('textbox', { name: 'Your name' }), screen.getByRole('button', { name: 'How to play' }), screen.getByRole('button', { name: 'Leave this group' })];
    for (let i = 1; i < order.length; i++) expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keep Start in the tab order when it cannot start, pointing at why', async () => {
    const note = 'Start needs one more player who is ready, or computer players in the empty places.';
    const places = lobbyView().places.map((p) => (p.kind === 'computer' ? { seat: p.seat, letter: p.letter, kind: 'empty' as const } : p));
    const s = await inLobby(lobbyView({ canStart: false, startNote: note, options: { size: 4, rules: 'points', fill: null }, places }));
    const start = screen.getByRole('button', { name: 'Start the game' });
    expect(start.getAttribute('aria-disabled')).toBe('true');
    expect((start as HTMLButtonElement).disabled).toBe(false);
    const described = document.getElementById(start.getAttribute('aria-describedby')!)!;
    expect(text(described)).toBe(note);
    fireEvent.click(start);
    expect(s.lobby.sent.filter((m) => m.type === 'start')).toHaveLength(0);
    expect(screen.getAllByText('Empty place')).toHaveLength(2);
  });

  it('let the creator change the settings in place', async () => {
    const s = await inLobby(lobbyView());
    await click('Change');
    fireEvent.click(screen.getByRole('radio', { name: '3' }));
    fireEvent.click(screen.getByRole('radio', { name: /Leave them empty/ }));
    // Not fewer players than the people in the game.
    expect((screen.getByRole('radio', { name: '2' }) as HTMLInputElement).disabled).toBe(false);
    await click('Save the changes');
    expect(s.lobby.sent.at(-1)).toEqual({ type: 'options', payload: { size: 3, rules: 'points', fill: null } });
  });

  it('show a member I am ready as a toggle, and who starts the games', async () => {
    const s = await inLobby(lobbyView({ you: 2 }));
    const ready = screen.getByRole('button', { name: 'I am ready' });
    expect(ready.getAttribute('aria-pressed')).toBe('false');
    expect(sentence('Kim starts the game when everyone is ready.').querySelector('bdi')?.textContent).toBe('Kim');
    expect(screen.queryByRole('button', { name: 'Start the game' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
    await click('I am ready');
    expect(s.lobby.sent.at(-1)).toEqual({ type: 'ready', payload: { ready: true } });
    const view = lobbyView({ you: 2 });
    await act(async () => s.lobby.handlers!.onView({ ...view, places: view.places.map((p) => (p.seat === 2 && p.kind === 'person' ? { ...p, ready: true } : p)) }));
    expect(screen.getByRole('button', { name: 'I am ready' }).getAttribute('aria-pressed')).toBe('true');
    expect(sentence('You are ready. The game starts when Kim presses Start.')).toBeTruthy();
  });

  it('say once in a live line what changed in the lobby', async () => {
    const s = await inLobby(lobbyView());
    const view = lobbyView();
    await act(async () => s.lobby.handlers!.onView({ ...view, places: view.places.map((p) => (p.seat === 2 && p.kind === 'person' ? { ...p, name: 'Sam', ready: true } : p)) }));
    const live = document.querySelector('[aria-live="polite"]');
    expect(text(live as HTMLElement)).toBe('Sam is ready.');
  });

  it('never replace the name a member is typing or has not saved', async () => {
    const s = await inLobby(lobbyView({ you: 2 }));
    const field = screen.getByRole('textbox', { name: 'Your name' }) as HTMLInputElement;
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: 'Sa' } });
    const view = lobbyView({ you: 2 });
    await act(async () => s.lobby.handlers!.onView({ ...view, places: view.places.map((p) => (p.seat === 2 && p.kind === 'person' ? { ...p, name: 'Other' } : p)) }));
    expect(field.value).toBe('Sa');
    fireEvent.blur(field);
    await act(async () => s.lobby.handlers!.onView({ ...view, places: view.places.map((p) => (p.seat === 2 && p.kind === 'person' ? { ...p, name: 'Again' } : p)) }));
    expect(field.value).toBe('Sa');
    fireEvent.change(field, { target: { value: 'Sam' } });
    await click('Save the name');
    expect(s.lobby.sent.at(-1)).toEqual({ type: 'name', payload: { name: 'Sam' } });
    expect(screen.getByText('Saved.')).toBeTruthy();
  });

  it('show the result of a game with computer players, with what each one was', async () => {
    playStorage.saveVisitor(TOKEN);
    const s = setup();
    s.api.visitPlace = { at: 'result', result: result(), again: { preset: 'mixed', rules: 'points' } };
    await open(s);
    await heading(/^You ate 14\soranges and took out 3\spieces of trash$/);
    // Alone with computer players, nobody is in a group.
    expect(text(screen.getByText(/^The four players ate/))).toBe('The four players ate 41 oranges and took out 30 pieces of trash in 3 minutes.');
    const entries = within(screen.getByRole('list', { name: 'Players' })).getAllByRole('listitem');
    expect(text(entries[0]!)).toBe('A, you14 oranges eaten. 3 pieces of trash taken out.');
    // Who and what they did first, then the kind's sentence, once, under it.
    expect(text(entries[1]!)).toBe('B, Helper4 oranges eaten. 22 pieces of trash taken out.Takes out trash whenever there is some, and eats when the river is clean.');
    s.api.replies.again = () => answer(gamePlace('solo', 'play-0002'));
    await click('Play again');
    expect(s.api.callsTo('again')).toHaveLength(1);
    expect(await screen.findByTestId('game')).toBeTruthy();
  });

  it('say with health when each player ran out, and how an early end came about', async () => {
    playStorage.saveVisitor(TOKEN);
    const r = result({ rules: 'health', endReason: 'abandoned', secondsPlayed: 70 });
    r.players[2] = { ...r.players[2]!, outAt: 46 };
    const s = setup();
    s.api.visitPlace = { at: 'result', result: r, again: { preset: 'mixed', rules: 'health' } };
    await open(s);
    expect(screen.getByText('The game stopped because nobody was playing for a minute. This is how it stood.')).toBeTruthy();
    expect(screen.getByText('Ran out of health at 0:46.')).toBeTruthy();
    // Only who ran out says so; the rest are said once, under the players.
    expect(screen.queryByText('Did not run out of health.')).toBeNull();
    expect(screen.getAllByText('Nobody else ran out of health.')).toHaveLength(1);
  });

  it('give a game with friends the names, See the results, and Leave the game back to the lobby', async () => {
    const s = await inLobby(lobbyView({ you: 2 }));
    const started = gamePlace('friends');
    await act(async () => s.lobby.handlers!.onStarted({ game: started.game, token: started.token, rules: started.rules, players: started.players }));
    expect(screen.getByTestId('names').textContent).toBe('1: Kim, 2: Sam');
    expect(screen.getByRole('button', { name: 'See the results' })).toBeTruthy();
    expect(document.title).toBe('Your game is starting: Clean Up');
    s.api.replies.leaveGame = () => answer({ at: 'lobby', code: CODE });
    await click('Leave the game');
    expect(s.api.callsTo('leaveGame')).toHaveLength(1);
    await heading('Waiting for friends');
  });

  it('show the friends result after the game, and Play again together', async () => {
    const s = await inLobby(lobbyView({ you: 2 }));
    const started = gamePlace('friends');
    await act(async () => s.lobby.handlers!.onStarted({ game: started.game, token: started.token, rules: started.rules, players: started.players }));
    const r = result({ mode: 'friends', you: 2 });
    r.players[0] = { ...r.players[0]!, name: 'Kim', computer: null };
    r.players[1] = { ...r.players[1]!, name: 'Sam', computer: null };
    await act(async () => s.lobby.handlers!.onResult(r));
    s.api.replies.place = () => answer({ at: 'lobby', code: CODE });
    await click('See the results');
    await heading(/^You ate 4\soranges and took out 22\spieces of trash$/);
    const entries = within(screen.getByRole('list', { name: 'Players' })).getAllByRole('listitem');
    expect(entries[0]!.querySelector('bdi')?.textContent).toBe('Kim');
    expect(text(entries[1]!)).toMatch(/^B, you/);
    expect(screen.getByRole('button', { name: 'Leave the group' })).toBeTruthy();
    s.api.replies.again = () => answer({ at: 'lobby', code: CODE });
    await click('Play again together');
    await heading('Waiting for friends');
  });

  it('show the busy screen with Try again and a practice round meanwhile', async () => {
    const s = await open();
    act(() => s.controller.show({ name: 'ready' }));
    s.api.replies.solo = () => ({ ok: false, kind: 'api', status: 503, error: { error: 'play_busy', busy: 'site', message: 'x' } });
    await click('Start the game');
    await heading('Lots of games are running');
    expect(screen.getByText('A new game can start as soon as one ends. This usually takes a few minutes.')).toBeTruthy();
    await click('Practice meanwhile');
    await click('Finish practice');
    await heading('Ready to play');
  });

  it('show the closed screen, which asks again by itself every 30 seconds until it is gone', () => {
    vi.useFakeTimers();
    const onCheck = vi.fn();
    const onTryAgain = vi.fn();
    const { unmount } = render(<Closed why="restarting" onCheck={onCheck} onTryAgain={onTryAgain} />);
    expect(screen.getByRole('heading', { level: 1, name: 'The game is being updated' })).toBeTruthy();
    expect(screen.getByText('This page goes on by itself in a few minutes.')).toBeTruthy();
    act(() => vi.advanceTimersByTime(CLOSED_CHECK_MS - 1));
    expect(onCheck).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(onCheck).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(CLOSED_CHECK_MS));
    expect(onCheck).toHaveBeenCalledTimes(2);
    // Try again is the one button, outlined: the page goes on by itself.
    const again = screen.getByRole('button', { name: 'Try again' });
    expect(again.className).not.toContain('button--primary');
    fireEvent.click(again);
    expect(onTryAgain).toHaveBeenCalledTimes(1);
    unmount();
    act(() => vi.advanceTimersByTime(3 * CLOSED_CHECK_MS));
    expect(onCheck).toHaveBeenCalledTimes(2);
  });

  it('keep the closed screen on Try again while play is paused, saying so, and go back to Ready once it opens', async () => {
    const s = await open();
    act(() => s.controller.show({ name: 'ready' }));
    s.api.replies.solo = () => ({ ok: false, kind: 'api', status: 503, error: { error: 'play_closed', why: 'paused', message: 'Play is closed for now. Please come back later.' } });
    await click('Start the game');
    await heading('Play is closed for now');
    expect(screen.getByText('Please come back later.')).toBeTruthy();
    s.api.playClosed = 'paused';
    await click('Try again');
    expect(screen.getByRole('heading', { level: 1, name: 'Play is closed for now' })).toBeTruthy();
    // Said under Try again, where it was pressed, in a polite live region; the heading stays first.
    const still = screen.getByText(PLAY_NOTICES.stillClosed.paused);
    expect(still.getAttribute('role')).toBe('status');
    expect(screen.getByRole('button', { name: 'Try again' }).compareDocumentPosition(still) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.querySelector('.flow-top')!.textContent).not.toContain(PLAY_NOTICES.stillClosed.paused);
    s.api.playClosed = null;
    await click('Try again');
    await heading('Ready to play');
    expect(s.api.callsTo('solo')).toHaveLength(1);
  });

  it('show the other tab screen with Play here instead, titled by what the other tab has open', async () => {
    playStorage.saveVisitor(TOKEN);
    const s = setup();
    s.api.visitPlace = { at: 'other_tab', has: 'game' };
    await open(s);
    await heading('The game is open in another tab');
    expect(screen.getByText('You opened it again in another tab or window. Please go on there.')).toBeTruthy();
    s.api.visitPlace = { at: 'home' };
    await click('Play here instead');
    expect(s.api.callsTo('visit').at(-1)!.body).toMatchObject({ takeOver: true });
    await heading('Clean Up');
    s.controller.dispose();
    document.body.innerHTML = '';

    // A group is not a game: "game" is only the match.
    const group = setup();
    group.api.visitPlace = { at: 'other_tab', has: 'lobby' };
    await open(group);
    await heading('Your group is open in another tab');
    expect(document.title).toBe('Your group is open in another tab: Clean Up');
    group.controller.dispose();
    document.body.innerHTML = '';
    expect(otherTabTitle(null, 'Clean Up')).toBe('Clean Up is open in another tab');
  });

  it('leave How to play for where it was opened from, and lead back to the start from Ready, where a code can be typed', async () => {
    const s = await open();
    await click('Play with computer players');
    await heading('The field');
    expect(document.title).toBe('The field: Clean Up');
    // Not "Back to the first page", which "Page 1 of 7" could be taken for.
    expect(screen.queryByRole('button', { name: 'Back to the first page' })).toBeNull();
    await click('Next');
    await heading('Moving');
    await click('Leave How to play');
    await heading('Clean Up');
    // Left, not read: the pages come again next time.
    expect(playStorage.hasRead('points')).toBe(false);
    playStorage.markRead('points');
    await click('Play with computer players');
    await heading('Ready to play');
    // From Ready, How to play leads back to Ready.
    await click('How to play');
    await heading('The field');
    await click('Leave How to play');
    await heading('Ready to play');
    await click('Back to the start');
    await heading('Clean Up');
    expect(screen.getByRole('textbox', { name: 'Group code' })).toBeTruthy();
    expect(s.api.callsTo('leave')).toHaveLength(0);
  });

  it('leave a result for the first page, and say on Create where a code goes', async () => {
    playStorage.saveVisitor(TOKEN);
    const s = setup();
    s.api.visitPlace = { at: 'result', result: result(), again: { preset: 'mixed', rules: 'points' } };
    await open(s);
    await heading(/^You ate 14/);
    expect(screen.queryByRole('button', { name: 'Try another group' })).toBeNull();
    await click('Try other computer players');
    // Ready, with the group just played chosen.
    await heading('Ready to play');
    expect((screen.getByRole('radio', { name: 'Mixed' }) as HTMLInputElement).checked).toBe(true);
    await click('Back to the start');
    expect(s.api.callsTo('leave')).toHaveLength(1);
    s.controller.dispose();
    document.body.innerHTML = '';
  });

  it('say on Create where a code goes, and make the group', async () => {
    playStorage.saveVisitor(TOKEN);
    const s = setup();
    s.api.visitPlace = { at: 'result', result: result(), again: { preset: 'mixed', rules: 'points' } };
    await open(s);
    await heading(/^You ate 14/);
    await click('Play with friends');
    await heading('Play with friends');
    expect(screen.getByText('Make a group, then send your friends the link or the code.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Make the group' }).className).toContain('button--primary');
    expect(sentence('Have a code from a friend? Type it on the start page')).toBeTruthy();
    s.api.replies.leave = () => answer({ at: 'home' });
    await click('Type it on the start page');
    expect(s.api.callsTo('leave')).toHaveLength(1);
    await heading('Clean Up');
  });

  it('show Create\'s choices compact, as on Ready, with Which computer players under Fill them', async () => {
    const s = await open();
    await click('Play with friends');
    await heading('Play with friends');
    const label = (radio: HTMLElement) => radio.closest('label')!.textContent;
    const chosen = (group: HTMLElement) => within(group).getAllByRole('radio').find((r) => (r as HTMLInputElement).checked)!;
    const about = (radio: HTMLElement) => text(document.getElementById(radio.getAttribute('aria-describedby')!));
    const rules = screen.getByRole('group', { name: 'Rules' });
    expect(within(rules).getAllByRole('radio').map(label)).toEqual(['Points', 'With health']);
    expect(about(chosen(rules))).toBe('Eat oranges to score points. Nobody runs out.');
    fireEvent.click(within(rules).getByRole('radio', { name: 'With health' }));
    expect(about(chosen(rules))).toMatch(/^Your health falls every second/);
    // The groups in Ready's order (the play file's presets), the first of friends.fill still the default.
    const which = screen.getByRole('group', { name: 'Which computer players' });
    expect(within(which).getAllByRole('radio').map(label)).toEqual(['People-like', 'Only eaters', 'Helpers', 'Mixed', 'Surprise me']);
    expect(label(chosen(which))).toBe('People-like');
    // Set in between "Fill them with computer players" and "Leave them empty", and gone with the second.
    const places = screen.getByRole('group', { name: 'Empty places' });
    const [fill, empty] = within(places).getAllByRole('radio').filter((r) => (r as HTMLInputElement).name.endsWith('-places'));
    expect(fill!.compareDocumentPosition(which) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(which.compareDocumentPosition(empty!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(within(which).getByRole('radio', { name: 'Helpers' }));
    fireEvent.click(empty!);
    expect(screen.queryByRole('group', { name: 'Which computer players' })).toBeNull();
    fireEvent.click(fill!);
    expect(label(chosen(screen.getByRole('group', { name: 'Which computer players' })))).toBe('Helpers');
    s.api.replies.lobbies = () => answer({ at: 'lobby', code: CODE });
    await click('Make the group');
    expect(s.api.callsTo('lobbies').at(-1)!.body).toEqual({ size: 4, rules: 'health', fill: 'helpers' });
  });

  it('say on a result how long the oranges could not grow, and each kind of computer player once', async () => {
    playStorage.saveVisitor(TOKEN);
    const r = result({ growthStoppedSeconds: 75 });
    r.players[2] = { ...r.players[2]!, computer: r.players[1]!.computer };
    const s = setup();
    s.api.visitPlace = { at: 'result', result: r, again: { preset: 'helpers', rules: 'points' } };
    await open(s);
    expect(text(screen.getByText(/^The oranges stopped growing/))).toBe('The oranges stopped growing for about 1 minute 15 seconds, because the river held more than 5 pieces of trash.');
    expect(screen.getAllByText(/^Takes out trash whenever there is some/)).toHaveLength(1);
    s.api.replies.leave = () => answer({ at: 'home' });
    await click('Back to the start');
    await heading('Clean Up');
  });

  it('show a member, while the lobby\'s game runs, that they can play the next one', async () => {
    await inLobby(lobbyView({ you: 2, state: 'playing' }));
    await heading('A game is under way');
    expect(text(screen.getByText(/^It lasts up to/))).toBe('It lasts up to 3 minutes. You can play the next game.');
    expect(sentence('Kim starts the next game when this one is over.')).toBeTruthy();
    expect(querySentence('Kim starts the game when everyone is ready.')).toBeNull();
  });

  it('build the creator\'s note under Start from the places, with each name in a <bdi>', async () => {
    const view = lobbyView({ startNote: 'from the server' });
    const places = view.places.map((p) => (p.seat === 2 && p.kind === 'person' ? { ...p, name: 'سارا', away: true } : p));
    await inLobby({ ...view, places });
    const note = sentence('سارا is not ready yet. Start leaves out players who are not ready; they can play the next game. سارا is away.');
    expect([...note.querySelectorAll('bdi')].map((b) => b.textContent)).toEqual(['سارا', 'سارا']);
    expect(screen.queryByText('from the server')).toBeNull();
  });

  it('refuse in the lobby a name another player has, before sending it', async () => {
    const s = await inLobby(lobbyView({ you: 2 }));
    const field = screen.getByRole('textbox', { name: 'Your name' });
    fireEvent.change(field, { target: { value: 'KIM' } });
    await click('Save the name');
    expect(screen.getByRole('alert').textContent).toBe(NAME_TAKEN);
    expect(s.lobby.sent.filter((m) => m.type === 'name')).toHaveLength(0);
    expect(document.activeElement).toBe(field);
  });

  it('say in the lobby when the name sent with the join was left out', async () => {
    const s = setup({ path: `/j/${CODE}` });
    await open(s);
    fireEvent.change(screen.getByRole('textbox', { name: 'Your name' }), { target: { value: 'Kim' } });
    s.api.replies.join = () => answer({ at: 'lobby', code: CODE });
    await click('Join the group');
    await act(async () => s.lobby.handlers!.onView(lobbyView({ you: 2 })));
    expect((screen.getByRole('textbox', { name: 'Your name' }) as HTMLInputElement).value).toBe('Kim');
    expect(screen.getByRole('alert').textContent).toBe(NAME_TAKEN);
  });

  it('refuse on the join page a name that looks like the page\'s labels', async () => {
    const s = setup({ path: `/j/${CODE}` });
    await open(s);
    fireEvent.change(screen.getByRole('textbox', { name: 'Your name' }), { target: { value: 'Player B' } });
    await click('Join the group');
    expect(screen.getByRole('alert').textContent).toBe(NAME_RESERVED);
    expect(s.api.callsTo('join')).toHaveLength(0);
  });

  it('give a game with computer players the growth note and See the results now; a friends game its seat note', async () => {
    const solo = setup();
    solo.api.replies.solo = () => answer(gamePlace('solo'));
    await open(solo);
    await act(() => solo.controller.playSolo());
    expect(JSON.parse(screen.getByTestId('play-props').textContent!)).toEqual({ outLeave: 'See the results now', growthNote: true, playLabels: true });
    solo.controller.dispose();
    document.body.innerHTML = '';

    const s = await inLobby(lobbyView({ you: 3 }));
    const started = gamePlace('friends');
    await act(async () => s.lobby.handlers!.onStarted({ game: started.game, token: started.token, rules: started.rules, players: started.players, seatNote: 'You play as B this game.' }));
    expect(JSON.parse(screen.getByTestId('play-props').textContent!)).toEqual({ growthNote: true, playLabels: true, startNote: 'You play as B this game.' });
  });

  it('give the practice round the growth note and the play site\'s labels too, and How to play\'s demos and the first page\'s picture those labels', async () => {
    playStorage.markRead('points');
    await open();
    expect(screen.getByTestId('orchard').getAttribute('data-play-labels')).toBe('true');
    await click('Play with computer players');
    await heading('Ready to play');
    await click('Practice first');
    const practice = screen.getByTestId('practice');
    expect(practice.getAttribute('data-growth-note')).toBe('true');
    expect(practice.getAttribute('data-play-labels')).toBe('true');
    await click('Finish practice');
    await heading('Ready to play');
    await click('How to play');
    await heading('The field');
    await click('Next');
    await heading('Moving');
    expect(screen.getByTestId('demo').getAttribute('data-play-labels')).toBe('true');
  });

  it('show a phone the picture, two lines, the address and one way to send the link on', async () => {
    const { PHONE } = await import('./helpers.js');
    const s = setup({ device: () => ({ ...PHONE }) });
    s.api.deviceProblems = [{ kind: 'mobile', canFix: false, message: 'x' }];
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await open(s);
    await heading('Clean Up needs a keyboard');
    expect(document.title).toBe('Clean Up needs a keyboard');
    expect(screen.getByTestId('orchard').getAttribute('data-players')).toBe('4');
    expect(screen.getByText(/^Clean Up was first made at DeepMind/)).toBeTruthy();
    expect(screen.queryByText(/You move with the arrow keys/)).toBeNull();
    const line = screen.getByText('Please open this page on a computer.');
    expect(line.className).not.toContain('lead');
    const address = screen.getByText(`${window.location.origin}/`);
    // The way to a computer comes first, then the picture and what the game is.
    expect(address.compareDocumentPosition(screen.getByTestId('orchard')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(address.compareDocumentPosition(screen.getByText(/^Oranges grow in an orchard/)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // No share sheet here (jsdom): Copy the link, the one filled button.
    const copy = screen.getByRole('button', { name: 'Copy the link' });
    expect(copy.className).toContain('button--primary');
    await click('Copy the link');
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/`);
    expect(screen.getByText('The link is copied.')).toBeTruthy();
  });

  it('use the phone\'s share sheet where there is one', async () => {
    const { PHONE } = await import('./helpers.js');
    const share = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });
    try {
      const s = setup({ device: () => ({ ...PHONE }), path: `/j/${CODE}` });
      s.api.deviceProblems = [{ kind: 'mobile', canFix: false, message: 'x' }];
      await open(s);
      await click('Send yourself the link');
      expect(share).toHaveBeenCalledWith({ title: 'Clean Up', url: `${window.location.origin}/j/${CODE}` });
      // The address under it has the code; typing it is only a way out.
      expect(screen.getByText('Please open the address below on a computer. Your code is K7RW 3F9M, if you need to type it.')).toBeTruthy();
    } finally {
      delete (navigator as { share?: unknown }).share;
    }
  });

  it('draw the four players in the first page\'s picture, with the oranges a game starts with and a little trash', async () => {
    await open();
    const picture = screen.getByTestId('orchard');
    expect(picture.getAttribute('data-players')).toBe('4');
    expect(CONFIG.rules[0]!.condition.settings.oranges.initial).toBe(8);
    expect(picture.getAttribute('data-oranges')).toBe('8');
    expect(picture.getAttribute('data-trash')).toBe('2');
  });
});
