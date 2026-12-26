// The play pages' sentences (docs/PLAY.md section 1), from the shipped play file.
import { describe, expect, it } from 'vitest';
import {
  aboutShownFor,
  clock,
  creatorName,
  growthLine,
  healthSummary,
  inviteLine,
  joinLine,
  KEYS_LINE,
  landingLines,
  leftOtherLine,
  lengthLine,
  lobbyChanges,
  lobbyTitle,
  memberWaitLine,
  playerHealth,
  playersHeading,
  playerStats,
  playerTitle,
  playingLine,
  readyLine,
  removedLine,
  resultSummary,
  resultTitle,
  ruleOf,
  sentenceText,
  settingsLine,
  startNote,
} from '../../src/play/words.js';
import { CONFIG, lobbyView, result } from './helpers.js';

// Numbers and their words are joined by a no-break space on the screens.
const plain = (text: string) => text.replace(/\u00a0/g, ' ');

const points = ruleOf(CONFIG, 'points');
const health = ruleOf(CONFIG, 'health');

describe('the play words', () => {
  it('say on the first page what the game is, with its length from the config', () => {
    expect(landingLines(CONFIG).map(plain)).toEqual([
      'Oranges grow in an orchard beside a river. Walk into an orange to eat it and score a point.',
      'Trash floats down the river. Taking it out scores nothing, but when the river holds too much trash, the oranges stop growing.',
      'A game lasts 3 minutes. You move with the arrow keys.',
    ]);
  });

  it('say on Ready how many computer players there are, how long the game lasts and the keys', () => {
    expect(plain(readyLine(points))).toBe('You play with 3 computer players. After the game you see what each one did.');
    expect(plain(lengthLine(points))).toBe('The game lasts 3 minutes.');
    expect(plain(lengthLine(health))).toBe('The game lasts up to 3 minutes. It ends early if everyone runs out of health.');
    expect(KEYS_LINE).toBe('Use the arrow keys or the W, A, S and D keys to move.');
  });

  it('call a lobby of friends a group, and only the match a game', () => {
    expect(leftOtherLine('K7RW3F9M')).toBe('You left your other group, K7RW 3F9M.');
  });

  it('title a result by what the person ate and the trash they took out', () => {
    const r = (eaten: number, cleaned: number) => {
      const made = result();
      made.players[0] = { ...made.players[0]!, eaten, cleaned };
      return made;
    };
    expect(plain(resultTitle(r(14, 0)))).toBe('You ate 14 oranges');
    expect(plain(resultTitle(r(1, 0)))).toBe('You ate 1 orange');
    expect(resultTitle(r(0, 0))).toBe('You ate no oranges');
    expect(plain(resultTitle(r(3, 57)))).toBe('You ate 3 oranges and took out 57 pieces of trash');
    expect(plain(resultTitle(r(0, 1)))).toBe('You ate no oranges and took out 1 piece of trash');
    expect(resultTitle(result({ you: null }))).toBe('The game is over');
  });

  it('say how long the oranges could not grow, by the rule that stopped them, only when the result says', () => {
    expect(growthLine(result(), points)).toBeNull();
    expect(growthLine(result({ growthStoppedSeconds: null }), points)).toBeNull();
    expect(growthLine(result({ growthStoppedSeconds: 0 }), points)).toBe('The oranges kept growing the whole game.');
    expect(plain(growthLine(result({ growthStoppedSeconds: 123.4 }), points)!)).toBe(
      'The oranges stopped growing for about 2 minutes 3 seconds, because the river held more than 5 pieces of trash.',
    );
    expect(plain(growthLine(result({ growthStoppedSeconds: 0.2 }), points)!)).toMatch(/for about 1 second,/);
    const linear = { ...points, condition: { ...points.condition, settings: { ...points.condition.settings, oranges: { ...points.condition.settings.oranges, growth: { mode: 'linear' as const, fullAtTrash: 0, zeroAtTrash: 10 } } } } };
    expect(plain(growthLine(result({ growthStoppedSeconds: 40 }), linear)!)).toBe('The oranges stopped growing for about 40 seconds, because the river held too much trash.');
  });

  it('say how a game ended', () => {
    // Alone with computer players nobody is in a group (a friends' lobby): the players are counted.
    expect(plain(resultSummary(result()))).toBe('The four players ate 41 oranges and took out 30 pieces of trash in 3 minutes.');
    expect(plain(resultSummary(result({ totals: { eaten: 1, cleaned: 0 } })))).toBe('The four players ate 1 orange and took out no trash in 3 minutes.');
    expect(plain(resultSummary(result({ players: result().players.slice(0, 2) })))).toBe('Both players ate 41 oranges and took out 30 pieces of trash in 3 minutes.');
    expect(plain(resultSummary(result({ players: result().players.slice(0, 3) })))).toBe('The three players ate 41 oranges and took out 30 pieces of trash in 3 minutes.');
    expect(plain(resultSummary(result({ mode: 'friends' })))).toBe('Your group ate 41 oranges and took out 30 pieces of trash in 3 minutes.');
    expect(plain(resultSummary(result({ endReason: 'all_out', secondsPlayed: 84 })))).toBe('The game ended after 1 minute 24 seconds, when everyone had run out of health.');
    expect(plain(resultSummary(result({ endReason: 'left', secondsPlayed: 40 })))).toBe('You left the game after 40 seconds. This is how it stood.');
    const outFirst = result({ rules: 'health', endReason: 'left', secondsPlayed: 31 });
    outFirst.players[0] = { ...outFirst.players[0]!, outAt: 30 };
    expect(plain(resultSummary(outFirst))).toBe('You ran out of health and left the game after 31 seconds. This is how it stood.');
    // A game with friends stops once everyone in it has left; members who were not in it read the same.
    expect(plain(resultSummary(result({ mode: 'friends', endReason: 'left', secondsPlayed: 40 })))).toBe('Everyone left the game after 40 seconds. This is how it stood.');
    expect(plain(resultSummary(result({ mode: 'friends', you: null, endReason: 'left', secondsPlayed: 40 })))).toBe('Everyone left the game after 40 seconds. This is how it stood.');
    expect(resultSummary(result({ endReason: 'abandoned', secondsPlayed: 70 }))).toBe('The game stopped because nobody was playing for a minute. This is how it stood.');
    expect(resultSummary(result({ endReason: 'interrupted', secondsPlayed: 12 }))).toBe('The game had to stop early. This is how it stood.');
  });

  it('name each player of a result, and say what they did', () => {
    const r = result({ mode: 'friends', you: 2 });
    r.players[0] = { ...r.players[0]!, name: 'Kim' };
    r.players[1] = { ...r.players[1]!, computer: null };
    r.players[3] = { ...r.players[3]!, computer: null };
    expect(playerTitle(r, r.players[0]!)).toEqual({ before: 'A, ', name: 'Kim' });
    expect(playerTitle(r, r.players[1]!)).toEqual({ before: 'B, you', name: null });
    expect(playerTitle(r, r.players[2]!)).toEqual({ before: 'C, Eater', name: null });
    expect(playerTitle(r, r.players[3]!)).toEqual({ before: 'Player D', name: null });
    expect(plain(playerStats(result().players[1]!))).toBe('4 oranges eaten. 22 pieces of trash taken out.');
    expect(playerStats(result().players[2]!)).toBe('22\u00a0oranges eaten. No trash taken out.');
    expect(plain(playerStats({ ...result().players[3]!, eaten: 0, cleaned: 1 }))).toBe('No oranges eaten. 1 piece of trash taken out.');
  });

  it('say with health when each player ran out, and of the rest once', () => {
    const r = result({ rules: 'health' });
    expect(playerHealth({ ...r.players[0]!, outAt: 84 })).toBe('Ran out of health at 1:24.');
    expect(playerHealth(r.players[0]!)).toBeNull();
    expect(healthSummary(r)).toBe('Everyone lasted the whole game.');
    expect(healthSummary(result({ rules: 'health', endReason: 'left' }))).toBe('Nobody ran out of health.');
    const some = result({ rules: 'health', endReason: 'abandoned' });
    some.players[1] = { ...some.players[1]!, outAt: 30 };
    expect(healthSummary(some)).toBe('Nobody else ran out of health.');
    const all = result({ rules: 'health', endReason: 'all_out', players: result().players.map((p, i) => ({ ...p, outAt: 40 + i })) });
    expect(healthSummary(all)).toBeNull();
    expect(clock(9)).toBe('0:09');
  });

  it('describe each kind of computer player once, on its first row', () => {
    const r = result();
    r.players[2] = { ...r.players[2]!, computer: r.players[1]!.computer };
    expect([...aboutShownFor(r)]).toEqual([2, 4]);
  });

  it('title and describe a lobby', () => {
    expect(lobbyTitle(lobbyView())).toBe('Waiting for friends');
    expect(lobbyTitle(lobbyView({ state: 'playing' }))).toBe('A game is under way');
    const full = lobbyView({ options: { size: 2, rules: 'points', fill: null }, places: lobbyView().places.slice(0, 2) });
    expect(lobbyTitle(full)).toBe('Everyone is here');
    // The count agrees with the rows: with computer players in the empty places, both are counted.
    expect(plain(playersHeading(lobbyView()))).toBe('Players, 2 people and 2 computer players');
    expect(plain(playersHeading(lobbyView({ places: [lobbyView().places[0]!, ...lobbyView().places.slice(2)] })))).toBe('Players, 1 person and 2 computer players');
    const empty = lobbyView({ options: { size: 4, rules: 'points', fill: null }, places: [...lobbyView().places.slice(0, 2), { seat: 3, letter: 'C', kind: 'empty' }, { seat: 4, letter: 'D', kind: 'empty' }] });
    expect(playersHeading(empty)).toBe('Players, 2 of 4');
    expect(plain(inviteLine('play.example.org'))).toBe('Send this link to your friends, or read them the code. They can open play.example.org and type it there.');
    expect(joinLine(CONFIG)).toBe('A friend asked you to play Clean Up.');
    expect(plain(settingsLine(CONFIG, { size: 4, rules: 'points', fill: 'people_like' }))).toBe('4 players. Points. Empty places get computer players: People-like.');
    expect(plain(settingsLine(CONFIG, { size: 3, rules: 'health', fill: null }))).toBe('3 players. With health. Empty places stay empty.');
    expect(creatorName(lobbyView())).toBe('Kim');
    expect(memberWaitLine(lobbyView({ you: 2 }), false)).toEqual([{ name: 'Kim' }, ' starts the game when everyone is ready.']);
    expect(sentenceText(memberWaitLine(lobbyView({ you: 2 }), true))).toBe('You are ready. The game starts when Kim presses Start.');
    expect(sentenceText(removedLine('Sam'))).toBe('Sam was removed. They cannot join again with the code.');
    expect(removedLine('Sam')[0]).toEqual({ name: 'Sam' });
  });

  it('say while the lobby\'s game runs that there is a next one, and who starts it', () => {
    const playing = lobbyView({ you: 2, state: 'playing' });
    expect(plain(playingLine(CONFIG, playing))).toBe('It lasts up to 3 minutes. You can play the next game.');
    expect(sentenceText(memberWaitLine(playing, false))).toBe('Kim starts the next game when this one is over.');
    expect(sentenceText(memberWaitLine(playing, true))).toBe('You are ready. Kim starts the next game when this one is over.');
    expect(startNote({ ...playing, you: 1 })).toEqual(['You can start the next game when this one is over.']);
  });

  it('build the line under Start from the places, with each name kept apart', () => {
    // The server's startNote words, built here so that every name can sit in a <bdi>.
    const sam = { seat: 2, letter: 'B', kind: 'person' as const, name: 'Sam', away: false, ready: false };
    const lee = { seat: 3, letter: 'C', kind: 'person' as const, name: null, away: true, ready: false };
    const view = lobbyView({ places: [lobbyView().places[0]!, sam, lee, lobbyView().places[3]!] });
    const note = startNote(view)!;
    expect(sentenceText(note)).toBe('Sam and Player C are not ready yet. Start leaves out players who are not ready; they can play the next game. Player C is away.');
    expect(note.filter((part) => typeof part !== 'string')).toEqual([{ name: 'Sam' }, { name: 'Player C' }, { name: 'Player C' }]);
    expect(startNote(lobbyView({ places: [lobbyView().places[0]!, { ...sam, ready: true }] }))).toBeNull();
    expect(startNote(lobbyView({ canStart: false }))).toEqual(['Start needs one more player who is ready, or computer players in the empty places.']);
    expect(startNote(lobbyView({ state: 'starting' }))).toBeNull();
  });

  it('say once what changed in a lobby', () => {
    const before = lobbyView();
    const sam = lobbyView({
      places: [before.places[0]!, before.places[1]!, { seat: 3, letter: 'C', kind: 'person', name: 'Sam', away: false, ready: false }, before.places[3]!],
    });
    expect(lobbyChanges(CONFIG, before, sam)).toEqual(['Sam joined.']);
    const ready = lobbyView({ places: [sam.places[0]!, sam.places[1]!, { ...(sam.places[2] as Extract<typeof sam.places[number], { kind: 'person' }>), ready: true }, sam.places[3]!] });
    expect(lobbyChanges(CONFIG, sam, ready)).toEqual(['Sam is ready.']);
    const bLeft = lobbyView({ places: [sam.places[0]!, { seat: 2, letter: 'B', kind: 'person', name: 'Sam', away: false, ready: false }, before.places[2]!, before.places[3]!] });
    expect(lobbyChanges(CONFIG, sam, bLeft)).toEqual(['Player B left.']);
    const removed = { ...bLeft, removed: [{ id: 'r-1', label: 'Player B' }] };
    expect(lobbyChanges(CONFIG, { ...sam, removed: [] }, removed)).toEqual(['Player B was removed.']);
    const creatorLeft = lobbyView({ you: 1, places: [{ seat: 1, letter: 'A', kind: 'person', name: null, away: false, ready: true }, ...before.places.slice(2)] });
    expect(lobbyChanges(CONFIG, lobbyView({ you: 2 }), { ...creatorLeft, you: 1 })).toEqual(['Kim left.', 'You now start the games.']);
    const smaller = lobbyView({ options: { size: 3, rules: 'points', fill: 'people_like' }, places: before.places.slice(0, 3) });
    expect(lobbyChanges(CONFIG, before, smaller).map(plain)).toEqual(['The settings changed: 3 players.']);
    expect(lobbyChanges(CONFIG, null, before)).toEqual([]);
  });
});
