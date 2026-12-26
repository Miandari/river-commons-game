// What the play pages keep in the browser (docs/PLAY.md sections 1 and 4), under the studies'
// `river:` prefix: the visitor token and the pages read (localStorage, for every tab), the last
// name typed, and in this tab's sessionStorage the game token, the last lobby's code, the choices
// for a game with computer players and the screen open now, so a refresh keeps them (only a
// reload: the site's address opened again starts on the first page).
import { readKept, removeKept, writeKept } from '../session/storage.js';

const VISITOR = 'play:visitor';
const NAME = 'play:name';
const readKey = (rules: string) => `play:read:${rules}`;
const gameKey = (gameId: string) => `play:game:${gameId}`;
/** The id of the game whose token this tab holds. */
const LAST_GAME = 'play:game';
const LOBBY = 'play:lobby';
const CHOICE = 'play:choice';
const VIEW = 'play:view';
/** The words the lobby sent when it closed, for the first page. */
const CLOSED = 'play:closed';

export const playStorage = {
  visitor: (): string | null => readKept('local', VISITOR),
  saveVisitor: (token: string) => writeKept('local', VISITOR, token),
  forgetVisitor: () => removeKept('local', VISITOR),

  /** The game token this tab holds (for its last game), if any. */
  gameToken(): string | null {
    const gameId = readKept('session', LAST_GAME);
    return gameId ? readKept('session', gameKey(gameId)) : null;
  },
  saveGameToken(gameId: string, token: string): void {
    const before = readKept('session', LAST_GAME);
    if (before && before !== gameId) removeKept('session', gameKey(before));
    writeKept('session', LAST_GAME, gameId);
    writeKept('session', gameKey(gameId), token);
  },

  /** The instruction pages of these rules were read (or skipped) in this browser. */
  hasRead: (rules: string): boolean => readKept('local', readKey(rules)) === '1',
  markRead: (rules: string) => writeKept('local', readKey(rules), '1'),

  name: (): string => readKept('local', NAME) ?? '',
  saveName: (name: string) => (name ? writeKept('local', NAME, name) : removeKept('local', NAME)),

  lobbyCode: (): string | null => readKept('session', LOBBY),
  saveLobbyCode: (code: string) => writeKept('session', LOBBY, code),
  forgetLobbyCode: () => removeKept('session', LOBBY),

  closedWords(code: string): string | null {
    const kept = readJson<{ code: string; message: string }>(readKept('session', CLOSED));
    return kept?.code === code ? kept.message : null;
  },
  saveClosedWords: (code: string, message: string) => writeKept('session', CLOSED, JSON.stringify({ code, message })),

  choice: <T>(): T | null => readJson<T>(readKept('session', CHOICE)),
  saveChoice: (choice: unknown) => writeKept('session', CHOICE, JSON.stringify(choice)),

  view: <T>(): T | null => readJson<T>(readKept('session', VIEW)),
  saveView: (view: unknown) => writeKept('session', VIEW, JSON.stringify(view)),
  forgetView: () => removeKept('session', VIEW),
};

export type PlayStorage = typeof playStorage;

function readJson<T>(raw: string | null): T | null {
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}
