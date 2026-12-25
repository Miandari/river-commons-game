// What the admin tests share: the app against the mock admin server, an address bar in memory, and
// a spectator room that records how it was joined.
import { act, render } from '@testing-library/react';
import type { Room } from '@colyseus/sdk';
import { MockAdminServer } from '../../dev/admin-mock-server.js';
import type { AdminDeps } from '../../src/admin/deps.js';
import { AdminApp } from '../../src/admin/index.js';
import type { RouteSource } from '../../src/admin/router.js';
import { saveToken } from '../../src/admin/token.js';

/** The address bar of the admin pages, in memory. */
export class MemoryRoutes implements RouteSource {
  readonly history: string[];
  private readonly listeners = new Set<() => void>();

  constructor(start = '/') {
    this.history = [start];
  }

  current = () => this.history.at(-1)!;
  href = (path: string) => `/admin${path === '/' ? '' : path}`;
  push = (path: string) => {
    this.history.push(path);
    this.listeners.forEach((l) => l());
  };
  back = () => {
    this.history.pop();
    this.listeners.forEach((l) => l());
  };
  subscribe = (onChange: () => void) => {
    this.listeners.add(onChange);
    return () => this.listeners.delete(onChange);
  };
}

/** A spectator room: enough of a Colyseus Room for the admin pages, driven by the test. */
export class FakeRoom {
  readonly handlers = new Map<string, Set<(payload: unknown) => void>>();
  readonly leaveHandlers = new Set<(code: number) => void>();
  readonly dropHandlers = new Set<() => void>();
  readonly reconnectHandlers = new Set<() => void>();
  readonly reconnection = { minUptime: 5000, maxRetries: 15, maxDelay: 5000 };
  left = false;

  constructor(readonly roomId: string) {}

  onDrop(callback: () => void) {
    this.dropHandlers.add(callback);
  }

  onReconnect(callback: () => void) {
    this.reconnectHandlers.add(callback);
  }

  /** The connection dropped; the SDK is trying to get it back. */
  drop() {
    this.dropHandlers.forEach((cb) => cb());
  }

  /** The SDK got the connection back. */
  reconnect() {
    this.reconnectHandlers.forEach((cb) => cb());
  }

  onMessage(type: string, callback: (payload: unknown) => void) {
    let set = this.handlers.get(type);
    if (!set) this.handlers.set(type, (set = new Set()));
    set.add(callback);
    return () => set.delete(callback);
  }

  onLeave(callback: (code: number) => void) {
    this.leaveHandlers.add(callback);
  }

  leave() {
    this.left = true;
    return Promise.resolve(4000);
  }

  /** A message from the game room. */
  emit(type: string, payload: unknown) {
    this.handlers.get(type)?.forEach((cb) => cb(payload));
  }

  /** The server closed the room. */
  close(code = 1000) {
    this.leaveHandlers.forEach((cb) => cb(code));
  }
}

export interface Opened {
  server: MockAdminServer;
  routes: MemoryRoutes;
  saved: { name: string; size: number }[];
  joins: { roomId: string; adminToken: string; room: FakeRoom }[];
  deps: AdminDeps;
}

export interface OpenOptions {
  at?: string;
  signedIn?: boolean;
  /** Makes joining a game room fail with this error. */
  joinFails?: Error;
  /** The server cannot be reached at first. */
  down?: boolean;
}

export async function openAdmin({ at = '/', signedIn = true, joinFails, down = false }: OpenOptions = {}): Promise<Opened> {
  const server = new MockAdminServer();
  server.down = down;
  const routes = new MemoryRoutes(at);
  const saved: Opened['saved'] = [];
  const joins: Opened['joins'] = [];
  const deps: AdminDeps = {
    fetch: server.fetch,
    watchGame: (roomId, adminToken) => {
      if (joinFails) return Promise.reject(joinFails);
      const room = new FakeRoom(roomId);
      joins.push({ roomId, adminToken, room });
      return Promise.resolve(room as unknown as Room);
    },
    storage: sessionStorage,
    routes,
    save: (file, name) => saved.push({ name, size: file.size }),
  };
  if (signedIn) saveToken(sessionStorage, server.token);
  await act(async () => {
    render(<AdminApp deps={deps} />);
  });
  return { server, routes, saved, joins, deps };
}
