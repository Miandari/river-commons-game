// Where the researcher is in the admin pages. Every page has its own address under /admin, filters
// included, so Back undoes a filter, a refresh lands on the same page and an address can be shared.
import { useSyncExternalStore } from 'react';
import { OUTCOMES, STEP_NAMES, type AdminGameStatus, type AdminGamesQuery, type AdminSessionsQuery } from '@river/shared';
import { queryString } from './api.js';

export type AdminRoute =
  | { page: 'overview' }
  | { page: 'games'; query: AdminGamesQuery }
  | { page: 'game'; id: string }
  | { page: 'sessions'; query: AdminSessionsQuery }
  | { page: 'session'; id: string }
  | { page: 'missing'; path: string };

/** Where the address lives: the real path (/admin/...) in the app, the hash in the dev harness. */
export interface RouteSource {
  /** The path and query inside the admin pages, for example "/games?status=running". */
  current(): string;
  /** The href of a path, for real links (a new tab opens the same page). */
  href(path: string): string;
  push(path: string): void;
  subscribe(onChange: () => void): () => void;
}

export function historySource(base = '/admin'): RouteSource {
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  return {
    current() {
      const { pathname, search } = window.location;
      const inside = pathname.startsWith(base) ? pathname.slice(base.length) : pathname;
      return (inside || '/') + search;
    },
    href: (path) => (path === '/' ? base : base + path),
    push(path) {
      window.history.pushState(null, '', path === '/' ? base : base + path);
      notify();
    },
    subscribe(onChange) {
      listeners.add(onChange);
      window.addEventListener('popstate', onChange);
      return () => {
        listeners.delete(onChange);
        window.removeEventListener('popstate', onChange);
      };
    },
  };
}

export function hashSource(): RouteSource {
  return {
    current: () => window.location.hash.slice(1) || '/',
    href: (path) => `#${path}`,
    push(path) {
      window.location.hash = path;
    },
    subscribe(onChange) {
      window.addEventListener('hashchange', onChange);
      return () => window.removeEventListener('hashchange', onChange);
    },
  };
}

/** The address inside the admin pages, kept up to date. */
export function useAddress(source: RouteSource): string {
  return useSyncExternalStore(source.subscribe, source.current);
}

export function parseRoute(address: string): AdminRoute {
  const [rawPath = '/', search = ''] = address.split('?', 2);
  const path = rawPath.replace(/\/+$/, '') || '/';
  const params = new URLSearchParams(search);
  if (path === '/') return { page: 'overview' };
  if (path === '/games') return { page: 'games', query: gamesQuery(params) };
  if (path === '/sessions') return { page: 'sessions', query: sessionsQuery(params) };
  const one = /^\/(games|sessions)\/([^/]+)$/.exec(path);
  const id = one ? safeDecode(one[2]!) : null;
  if (one && id) return { page: one[1] === 'games' ? 'game' : 'session', id };
  return { page: 'missing', path };
}

export function pathFor(route: AdminRoute): string {
  switch (route.page) {
    case 'overview':
      return '/';
    case 'games':
      return `/games${queryString(route.query)}`;
    case 'game':
      return `/games/${encodeURIComponent(route.id)}`;
    case 'sessions':
      return `/sessions${queryString(route.query)}`;
    case 'session':
      return `/sessions/${encodeURIComponent(route.id)}`;
    case 'missing':
      return route.path;
  }
}

const STATUSES: readonly AdminGameStatus[] = ['running', 'ended', 'interrupted'];

function gamesQuery(params: URLSearchParams): AdminGamesQuery {
  return clean({
    study: text(params, 'study'),
    condition: text(params, 'condition'),
    status: oneOf(params, 'status', STATUSES),
    offset: whole(params, 'offset'),
  });
}

function sessionsQuery(params: URLSearchParams): AdminSessionsQuery {
  return clean({
    study: text(params, 'study'),
    condition: text(params, 'condition'),
    step: oneOf(params, 'step', STEP_NAMES),
    outcome: oneOf(params, 'outcome', OUTCOMES),
    game: text(params, 'game'),
    offset: whole(params, 'offset'),
  });
}

function text(params: URLSearchParams, key: string): string | undefined {
  const value = params.get(key)?.trim();
  return value ? value.slice(0, 200) : undefined;
}

function oneOf<T extends string>(params: URLSearchParams, key: string, allowed: readonly T[]): T | undefined {
  const value = params.get(key);
  return (allowed as readonly (string | null)[]).includes(value) ? (value as T) : undefined;
}

function whole(params: URLSearchParams, key: string): number | undefined {
  const value = Number(params.get(key));
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

/** The same query without the keys that are not set, so equal filters give equal addresses. */
function clean<T extends object>(query: T): T {
  return Object.fromEntries(Object.entries(query).filter(([, value]) => value !== undefined)) as T;
}

function safeDecode(segment: string): string | null {
  try {
    return decodeURIComponent(segment) || null;
  } catch {
    return null;
  }
}
