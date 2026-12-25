// What the admin pages need from the outside world, so tests and the dev harness can stand in for
// the server, the spectator connection, storage and the address bar.
import type { Room } from '@colyseus/sdk';
import type { SpectatorJoinOptions } from '@river/shared';
import { colyseus } from '../net/client.js';
import { historySource, type RouteSource } from './router.js';

export interface AdminDeps {
  fetch: typeof fetch;
  /** Joins a live game's room as a spectator. */
  watchGame(roomId: string, adminToken: string): Promise<Room>;
  /** Where the token is kept (sessionStorage). */
  storage: Storage;
  routes: RouteSource;
  /** Hands a downloaded file to the browser to save. */
  save(file: Blob, name: string): void;
}

export function browserDeps(): AdminDeps {
  return {
    fetch: (...args) => fetch(...args),
    watchGame: (roomId, adminToken) => {
      const options: SpectatorJoinOptions = { adminToken };
      return colyseus().joinById(roomId, options);
    },
    storage: window.sessionStorage,
    routes: historySource('/admin'),
    save: saveFile,
  };
}

function saveFile(file: Blob, name: string): void {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  // The browser has taken the file once the click is handled; a minute is far more than enough.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
