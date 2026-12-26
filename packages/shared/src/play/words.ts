// The play site's words that the server sends (start refusals, a group that closed) and that the
// pages share with it (the landing's lines after a group). A friends' lobby is a "group" in these
// words; a "game" is only the match itself. Short plain sentences; numbers come from the play file.
import type { PlayBusyWhy } from '../protocol/api.js';
import type { LobbyClosedWhy, RemovedWhy, StartRefusedWhy } from '../protocol/play.js';
import { count } from '../text.js';
import { formatCode } from './codes.js';
import type { PlayLimits } from './schema.js';

/** How long a lobby member may be away (no lobby connection, not in the game) before they leave the lobby. */
export const LOBBY_AWAY_MINUTES = 2;

/**
 * The words for each play_busy reason (a refused game or lobby): the busy screen's title and the
 * line under it (`below`, which does not say the title again), and the message the server sends,
 * which stands alone (Create says it under Make the group).
 */
export const BUSY_WORDS: Record<PlayBusyWhy, { title: string; below: string; message: string }> = {
  site: {
    title: 'Lots of games are running',
    below: 'A new game can start as soon as one ends. This usually takes a few minutes.',
    message: 'A new game can start as soon as one ends. This usually takes a few minutes.',
  },
  address: {
    title: 'Many games from your network',
    below: 'A new one can start when one of them ends. This usually takes a few minutes.',
    message: 'Many games are running from your network now. A new one can start when one of them ends.',
  },
  lobbies: { title: 'Lots of groups are open', below: 'Try again in a few minutes.', message: 'Many groups are open now. Try again in a few minutes.' },
};

export const PLAY_CLOSED_WORDS = {
  paused: { title: 'Play is closed for now', message: 'Please come back later.' },
  restarting: { title: 'The game is being updated', message: 'This page goes on by itself in a few minutes.' },
} as const;

/** Too many wrong or malformed codes (too_many_requests on a join). They are counted over 10 minutes. */
export const TOO_MANY_TRIES = 'Too many tries. Please wait 10 minutes and try again.';

export const START_REFUSED_WORDS: Record<StartRefusedWhy, string> = {
  too_few: 'Start needs one more player who is ready, or computer players in the empty places.',
  busy: 'Many games are running, so this one cannot start yet. Try again in a minute.',
  closed: 'Play is closed for now, so no new game can start. Please come back later.',
  failed: 'The game could not start. Please try again.',
  restarting: 'The site is being updated, so no new game can start. You can make a new group in a few minutes.',
};

/** Start was refused because the games from this network are at their limit. */
export const START_REFUSED_ADDRESS = 'Many games are running from your network now. A new one can start when one of them ends.';

/** Why a lobby closed, in the words of the landing page. */
export function lobbyClosedMessage(why: LobbyClosedWhy, code: string, limits: Pick<PlayLimits, 'lobbyIdleMinutes' | 'lobbyHours'>): string {
  const group = `The group ${formatCode(code)}`;
  switch (why) {
    case 'idle':
      return `${group} closed because nobody started a game for ${count(limits.lobbyIdleMinutes, 'minute')}.`;
    case 'expired':
      return `${group} closed after ${count(limits.lobbyHours, 'hour')}.`;
    case 'restarting':
      return 'The group closed because the site was updated. You can make a new one.';
    case 'empty':
      return `${group} closed because everyone left.`;
  }
}

/** Why a member was taken out of a lobby, in the words of the landing page. */
export function removedMessage(why: RemovedWhy, code: string): string {
  return why === 'away'
    ? `You were away for more than ${count(LOBBY_AWAY_MINUTES, 'minute')}, so you left the group ${formatCode(code)}.`
    : `The person who made the group ${formatCode(code)} took you out of it.`;
}

/** After leaving a lobby that is still open ("Join it again"). */
export function leftMessage(code: string): string {
  return `You left the group ${formatCode(code)}.`;
}

/** A lobby the browser knew is gone, with no reason given (the server forgot it in a restart). */
export function goneMessage(code: string): string {
  return `The group ${formatCode(code)} is no longer open. The site may have been updated.`;
}
