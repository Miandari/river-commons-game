// The play pages' words (docs/PLAY.md section 1), worked out from the play file's browser copy, a
// lobby's view and a game's result. Pure, so each sentence is tested. Numbers come from the config;
// a number and its word never part at a line end (ui/words.ts). The site's name is the play file's
// (config.name), never written here. A friends' lobby is a "group"; a "game" is only the match.
import { formatCode, START_REFUSED_WORDS, type LobbyOptions, type LobbyPlace, type LobbyView, type PlayResult, type PlayResultPlayer, type PublicPlayConfig, type PublicPlayRule } from '@river/shared';
import { duration, plural } from '../ui/words.js';

/**
 * A sentence with people's names in it: the names are kept apart so that the screen puts each in
 * a <bdi>, and a right-to-left name cannot reorder the words around it.
 */
export type Sentence = (string | { name: string })[];

/** The sentence as plain text (for tests and accessible names). */
export function sentenceText(sentence: Sentence): string {
  return sentence.map((part) => (typeof part === 'string' ? part : part.name)).join('');
}

/** "a", "a and b", "a, b and c", with each name kept apart. */
function namesAnd(names: readonly string[]): Sentence {
  const out: Sentence = [];
  names.forEach((name, i) => {
    if (i > 0) out.push(i === names.length - 1 ? ' and ' : ', ');
    out.push({ name });
  });
  return out;
}

/** The id of the group whose computer players are drawn at random (PublicPlayConfig does not say which groups do). */
export const SURPRISE_PRESET = 'surprise';

export type Preset = PublicPlayConfig['presets'][number];

export function ruleOf(config: PublicPlayConfig, id: string): PublicPlayRule {
  return config.rules.find((r) => r.id === id) ?? config.rules[0]!;
}

export function hasHealth(rule: PublicPlayRule): boolean {
  return rule.condition.settings.starvation.enabled;
}

const minutes = (rule: PublicPlayRule) => duration(rule.minutes * 60);

// ---------------------------------------------------------------- the first page

export function landingLines(config: PublicPlayConfig): string[] {
  return [
    'Oranges grow in an orchard beside a river. Walk into an orange to eat it and score a point.',
    'Trash floats down the river. Taking it out scores nothing, but when the river holds too much trash, the oranges stop growing.',
    `A game lasts ${minutes(config.rules[0]!)}. You move with the arrow keys.`,
  ];
}

export const KEYS_LINE = 'Use the arrow keys or the W, A, S and D keys to move.';

/** The invite link's page, above the first page's lines: whoever opens the link has seen nothing else. */
export function joinLine(config: PublicPlayConfig): string {
  return `A friend asked you to play ${config.name}.`;
}

// ---------------------------------------------------------------- with computer players

/** How many computer players a game with computer players has. */
export function computersIn(rule: PublicPlayRule): number {
  return rule.seats - 1;
}

function computerPlayers(n: number): string {
  return plural(n, 'computer player');
}

export function lengthLine(rule: PublicPlayRule): string {
  return hasHealth(rule) ? `The game lasts up to ${minutes(rule)}. It ends early if everyone runs out of health.` : `The game lasts ${minutes(rule)}.`;
}

/** Ready's first line, above the choice of computer players and rules. */
export function readyLine(rule: PublicPlayRule): string {
  return `You play with ${computerPlayers(computersIn(rule))}. After the game you see what each one did.`;
}

// ---------------------------------------------------------------- results

function oranges(n: number): string {
  return n === 0 ? 'no oranges' : plural(n, 'orange');
}

function trash(n: number): string {
  return n === 0 ? 'no trash' : plural(n, 'piece of trash', 'pieces of trash');
}

const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** "4:05": seconds into a game. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function you(result: PlayResult): PlayResultPlayer | null {
  return result.you === null ? null : (result.players.find((p) => p.seat === result.you) ?? null);
}

/** "You ate 14 oranges", or with trash taken out "You ate 3 oranges and took out 57 pieces of trash". */
export function resultTitle(result: PlayResult): string {
  const me = you(result);
  if (!me) return 'The game is over';
  const ate = `You ate ${oranges(me.eaten)}`;
  return me.cleaned > 0 ? `${ate} and took out ${trash(me.cleaned)}` : ate;
}

/**
 * How long the oranges could not grow, from the server's estimate, with the rule that stopped
 * them; null when the result does not say (a pruned game, an older server).
 */
export function growthLine(result: PlayResult, rule: PublicPlayRule): string | null {
  const stopped = result.growthStoppedSeconds;
  if (stopped === null || stopped === undefined) return null;
  if (stopped <= 0) return 'The oranges kept growing the whole game.';
  const growth = rule.condition.settings.oranges.growth;
  const why = growth.mode === 'limit' ? `the river held more than ${trash(growth.maxTrash)}` : 'the river held too much trash';
  return `The oranges stopped growing for about ${duration(Math.max(1, Math.round(stopped)))}, because ${why}.`;
}

const NUMBER_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

/**
 * Who played, as the summary's subject: "Your group" in a game with friends (a group is a friends'
 * lobby), and alone with computer players, who are no group, "The four players" ("Both players").
 */
function players(result: PlayResult): string {
  if (result.mode !== 'solo') return 'Your group';
  const n = result.players.length;
  if (n === 2) return 'Both players';
  return `The ${NUMBER_WORDS[n] ?? String(n)} players`;
}

/** What the players did, or how the game ended when it ended early. */
export function resultSummary(result: PlayResult): string {
  const played = duration(Math.round(result.secondsPlayed));
  switch (result.endReason) {
    case 'time':
      return `${players(result)} ate ${oranges(result.totals.eaten)} and took out ${trash(result.totals.cleaned)} in ${played}.`;
    case 'all_out':
      return `The game ended after ${played}, when everyone had run out of health.`;
    case 'left': {
      // A game with friends stops once every person in it has left.
      if (result.mode !== 'solo') return `Everyone left the game after ${played}. This is how it stood.`;
      // "See the results now" after running out of health.
      const ranOut = (you(result)?.outAt ?? null) !== null;
      return `You ${ranOut ? 'ran out of health and ' : ''}left the game after ${played}. This is how it stood.`;
    }
    case 'abandoned':
      return 'The game stopped because nobody was playing for a minute. This is how it stood.';
    case 'interrupted':
      return 'The game had to stop early. This is how it stood.';
  }
}

/** "A, you", "B, Helper", "B, Kim", "Player C". The name goes in a <bdi>, so it comes apart from the rest. */
export function playerTitle(result: PlayResult, player: PlayResultPlayer): { before: string; name: string | null } {
  if (player.seat === result.you) return { before: `${player.letter}, you`, name: null };
  if (player.computer) return { before: `${player.letter}, ${player.computer.label}`, name: null };
  if (player.name) return { before: `${player.letter}, `, name: player.name };
  return { before: `Player ${player.letter}`, name: null };
}

/** "4 oranges eaten. 22 pieces of trash taken out." */
export function playerStats(player: PlayResultPlayer): string {
  return `${upper(oranges(player.eaten))} eaten. ${upper(trash(player.cleaned))} taken out.`;
}

/** With health: when the player ran out, or null for one who did not (healthSummary says that once). */
export function playerHealth(player: PlayResultPlayer): string | null {
  return player.outAt === null ? null : `Ran out of health at ${clock(player.outAt)}.`;
}

/** With health, under the players: who did not run out, said once. Null when everyone ran out. */
export function healthSummary(result: PlayResult): string | null {
  const out = result.players.filter((p) => p.outAt !== null).length;
  if (out === result.players.length) return null;
  if (out > 0) return 'Nobody else ran out of health.';
  return result.endReason === 'time' ? 'Everyone lasted the whole game.' : 'Nobody ran out of health.';
}

/** Each computer player's kind is described once, on the first row of that kind. */
export function aboutShownFor(result: PlayResult): Set<number> {
  const seen = new Set<string>();
  const seats = new Set<number>();
  for (const p of result.players) {
    if (!p.computer || seen.has(p.computer.label)) continue;
    seen.add(p.computer.label);
    seats.add(p.seat);
  }
  return seats;
}

// ---------------------------------------------------------------- friends

/** The invite box: the code read aloud is typed on the site's own address (`host`, as the browser shows it), named here because the friend has never seen it. */
export function inviteLine(host: string): string {
  return `Send this link to your friends, or read them the code. They can open ${host} and type it there.`;
}
export const NAME_HELP = 'Optional. Only the players in this group see it. It is not saved.';
export const EMPTY_LINE = 'Leave them empty. The game is smaller, but trash comes just as often.';
export const BOTS_FILL = 'Fill them with computer players';

/** A person's place, by name or by letter. */
export function personName(place: Extract<LobbyPlace, { kind: 'person' }>): string {
  return place.name ?? `Player ${place.letter}`;
}

export function persons(view: LobbyView): Extract<LobbyPlace, { kind: 'person' }>[] {
  return view.places.filter((p): p is Extract<LobbyPlace, { kind: 'person' }> => p.kind === 'person');
}

/** The one who starts the games, by name or letter. */
export function creatorName(view: LobbyView): string {
  const creator = view.places.find((p) => p.seat === view.creator);
  return creator?.kind === 'person' ? personName(creator) : 'Player A';
}

export function lobbyTitle(view: LobbyView): string {
  if (view.state === 'playing') return 'A game is under way';
  if (view.places.every((p) => p.kind === 'person')) return 'Everyone is here';
  return 'Waiting for friends';
}

/**
 * Above the list of places: how many people of how many places, or with computer players in the
 * empty places, how many of each, so the count agrees with the rows under it.
 */
export function playersHeading(view: LobbyView): string {
  const people = persons(view).length;
  const computers = view.places.filter((p) => p.kind === 'computer').length;
  if (computers > 0) return `Players, ${plural(people, 'person', 'people')} and ${computerPlayers(computers)}`;
  return `Players, ${people} of ${view.options.size}`;
}

/** The parts of the settings line: "4 players.", "Points.", "Empty places get computer players: People-like." */
function settingsParts(config: PublicPlayConfig, options: LobbyOptions): { size: string; rules: string; fill: string } {
  const fill = options.fill === null ? null : config.friends.fill.find((f) => f.id === options.fill);
  return {
    size: `${plural(options.size, 'player')}.`,
    rules: `${ruleOf(config, options.rules).label}.`,
    fill: fill ? `Empty places get computer players: ${fill.label}.` : 'Empty places stay empty.',
  };
}

/** "4 players. Points. Empty places get computer players: People-like." */
export function settingsLine(config: PublicPlayConfig, options: LobbyOptions): string {
  const parts = settingsParts(config, options);
  return `${parts.size} ${parts.rules} ${parts.fill}`;
}

/** While the lobby's game runs, under the title: how long, and that there is a next one. */
export function playingLine(config: PublicPlayConfig, view: LobbyView): string {
  return `It lasts up to ${minutes(ruleOf(config, view.options.rules))}. You can play the next game.`;
}

/** What a member who is not the creator reads while waiting. */
export function memberWaitLine(view: LobbyView, ready: boolean): Sentence {
  const creator = { name: creatorName(view) };
  if (view.state === 'playing') return [...(ready ? ['You are ready. '] : []), creator, ' starts the next game when this one is over.'];
  return ready ? ['You are ready. The game starts when ', creator, ' presses Start.'] : [creator, ' starts the game when everyone is ready.'];
}

/**
 * The line under the creator's Start, from the lobby's places (the server's startNote says the
 * same in plain text): why it cannot start, or who Start would leave out, and who is away.
 */
export function startNote(view: LobbyView): Sentence | null {
  if (view.state === 'playing') return ['You can start the next game when this one is over.'];
  if (view.state !== 'open') return null;
  if (!view.canStart) return [START_REFUSED_WORDS.too_few];
  const people = persons(view);
  const notReady = people.filter((p) => p.seat !== view.creator && !p.ready);
  const out: Sentence = [];
  if (notReady.length) {
    out.push(...namesAnd(notReady.map(personName)), `${notReady.length === 1 ? ' is' : ' are'} not ready yet. Start leaves out players who are not ready; they can play the next game.`);
  }
  for (const p of people.filter((q) => q.away)) out.push(...(out.length ? [' '] : []), { name: personName(p) }, ' is away.');
  return out.length ? out : null;
}

export function removedLine(label: string): Sentence {
  return [{ name: label }, ' was removed. They cannot join again with the code.'];
}

export function leftOtherLine(code: string): string {
  return `You left your other group, ${formatCode(code)}.`;
}

/**
 * What changed between two views of a lobby, said once in a polite live region: "Sam joined.",
 * "Sam is ready.", "Player C left.", "Sam was removed.", "Kim now starts the games.", "The settings
 * changed: 3 players." Members keep their order, so a new one is at the end and one who went is
 * where the two lists first differ.
 */
export function lobbyChanges(config: PublicPlayConfig, before: LobbyView | null, after: LobbyView): string[] {
  if (!before || before.code !== after.code) return [];
  const lines: string[] = [];
  const was = persons(before);
  const now = persons(after);
  const removedBefore = new Set((before.removed ?? []).map((r) => r.id));
  const newlyRemoved = (after.removed ?? []).filter((r) => !removedBefore.has(r.id));
  if (now.length > was.length) {
    for (const p of now.slice(was.length)) lines.push(`${personName(p)} joined.`);
  } else if (now.length < was.length) {
    const gone = was.length - now.length;
    let at = was.findIndex((p, i) => now[i]?.name !== p.name);
    if (at < 0) at = now.length;
    const left = was.slice(at, at + gone);
    for (const p of left) {
      const removed = newlyRemoved.find((r) => r.label === personName(p));
      lines.push(removed ? `${removed.label} was removed.` : `${personName(p)} left.`);
    }
    const creatorBefore = was.find((p) => p.seat === before.creator);
    const creatorNow = now.find((p) => p.seat === after.creator);
    if (creatorBefore && creatorNow && left.includes(creatorBefore)) {
      lines.push(creatorNow.seat === after.you ? 'You now start the games.' : `${personName(creatorNow)} now starts the games.`);
    }
  } else {
    now.forEach((p, i) => {
      const b = was[i];
      if (!b || b.seat === after.creator || p.seat === after.you) return;
      if (!b.ready && p.ready) lines.push(`${personName(p)} is ready.`);
    });
  }
  const o = before.options;
  const n = after.options;
  const parts = settingsParts(config, n);
  const changed = [o.size !== n.size && parts.size, o.rules !== n.rules && parts.rules, o.fill !== n.fill && parts.fill].filter(Boolean);
  if (changed.length) lines.push(`The settings changed: ${changed.join(' ')}`);
  return lines;
}
