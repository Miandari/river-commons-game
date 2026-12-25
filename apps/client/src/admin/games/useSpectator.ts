// Watching a live game: joins its room as a spectator with the admin token, follows the public
// state (once a second is enough for the words around the field; the field takes every message
// itself), and says plainly when the view stops or cannot start. The server keeps a spectator's
// place for 30 seconds after a drop, so the SDK's own reconnection brings a short drop back.
import { useCallback, useEffect, useState } from 'react';
import type { Room } from '@colyseus/sdk';
import type { GameNotice, GameSnapshot } from '@river/shared';
import { useAdmin } from '../context.js';

export type SpectatorView =
  | { kind: 'joining' }
  /** `dropped`: the connection dropped and the SDK is getting it back; the field waits meanwhile. */
  | { kind: 'watching'; room: Room; snapshot: GameSnapshot | null; dropped: boolean }
  /** The view stopped: the game ended or was stopped, or this browser's connection was lost. */
  | { kind: 'ended'; message: string; canWatchAgain: boolean }
  | { kind: 'failed'; message: string };

/** The words around the field change at most this often. */
const WORDS_EVERY_MS = 1000;

export function useSpectator(roomId: string): { view: SpectatorView; retry(): void } {
  const { deps, token } = useAdmin();
  const [view, setView] = useState<SpectatorView>({ kind: 'joining' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    let joined: Room | null = null;
    setView({ kind: 'joining' });
    deps.watchGame(roomId, token).then(
      (room) => {
        if (!active) {
          void room.leave(true);
          return;
        }
        joined = room;
        // The SDK does not reconnect a room joined less than minUptime ago (5 s by default); a drop
        // right after opening the page matters as much as any other.
        if (room.reconnection) room.reconnection.minUptime = 0;
        let shownAt = -Infinity;
        room.onMessage('state', (snapshot: GameSnapshot) => {
          const now = performance.now();
          if (!active || (now - shownAt < WORDS_EVERY_MS && snapshot.phase !== 'ended')) return;
          shownAt = now;
          setView({ kind: 'watching', room, snapshot, dropped: false });
        });
        // The field listens for effects once it is drawn; until then they are not needed.
        room.onMessage('fx', () => {});
        room.onMessage('notice', (notice: GameNotice) => {
          if (active && notice.kind === 'interrupted') setView({ kind: 'ended', message: 'The server stopped this game before its end.', canWatchAgain: false });
        });
        room.onDrop(() => {
          if (active) setView((v) => (v.kind === 'watching' ? { ...v, dropped: true } : v));
        });
        // The server sends a state at once on coming back; until then the last one stays.
        room.onReconnect(() => {
          if (active) setView((v) => (v.kind === 'watching' ? { ...v, dropped: false } : v));
        });
        // Left for good: the game is over (its room closed), or the connection stayed away longer
        // than the server keeps a spectator's place. The page's next refresh says which.
        room.onLeave(() => {
          if (active) setView((v) => (v.kind === 'ended' ? v : { kind: 'ended', message: 'The live view stopped.', canWatchAgain: true }));
        });
        setView({ kind: 'watching', room, snapshot: null, dropped: false });
      },
      (error: unknown) => {
        if (active) setView({ kind: 'failed', message: joinProblem(error) });
      },
    );
    return () => {
      active = false;
      if (joined) void joined.leave(true);
    };
  }, [deps, token, roomId, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { view, retry };
}

/** Matchmaking codes meaning the room is not there any more (ErrorCode in @colyseus/shared-types). */
const ROOM_GONE = [522, 524];

function joinProblem(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'number' && ROOM_GONE.includes(code)) return 'The game’s room is no longer on the server. The game may have just ended.';
  const message = error instanceof Error && error.message ? error.message : 'The game server did not answer.';
  return `The live view could not start. ${message}`;
}
