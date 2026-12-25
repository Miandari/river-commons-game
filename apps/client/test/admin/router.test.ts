// Addresses of the admin pages: every page and filter has one, and an address read back gives the
// same page.
import { describe, expect, it } from 'vitest';
import { historySource, parseRoute, pathFor, type AdminRoute } from '../../src/admin/router.js';

describe('admin addresses', () => {
  it('read every page', () => {
    expect(parseRoute('/')).toEqual({ page: 'overview' });
    expect(parseRoute('/games/')).toEqual({ page: 'games', query: {} });
    expect(parseRoute('/games/pilot-prolific-0013')).toEqual({ page: 'game', id: 'pilot-prolific-0013' });
    expect(parseRoute('/sessions/s-0123456789abcdef')).toEqual({ page: 'session', id: 's-0123456789abcdef' });
    expect(parseRoute('/elsewhere')).toEqual({ page: 'missing', path: '/elsewhere' });
  });

  it('keep the filters they know and drop values that cannot be right', () => {
    expect(parseRoute('/sessions?study=pilot&step=waiting&outcome=lost&offset=-3&extra=1')).toEqual({ page: 'sessions', query: { study: 'pilot', step: 'waiting' } });
    expect(parseRoute('/games?status=ended&offset=200')).toEqual({ page: 'games', query: { status: 'ended', offset: 200 } });
  });

  it('come back the same after being written', () => {
    const routes: AdminRoute[] = [
      { page: 'overview' },
      { page: 'games', query: { study: 'pilot-prolific', status: 'running' } },
      { page: 'game', id: 'a/b c' },
      { page: 'sessions', query: { condition: 'points-2023', outcome: 'no_group', game: 'pilot-prolific-0002', offset: 100 } },
      { page: 'session', id: 's-1' },
    ];
    for (const route of routes) expect(parseRoute(pathFor(route))).toEqual(route);
  });

  it('live under /admin in the address bar', () => {
    window.history.replaceState(null, '', '/admin/sessions?step=quiz');
    const source = historySource('/admin');
    expect(source.current()).toBe('/sessions?step=quiz');
    let heard = 0;
    const stop = source.subscribe(() => (heard += 1));
    source.push('/games/g-1');
    expect(window.location.pathname).toBe('/admin/games/g-1');
    expect(heard).toBe(1);
    expect(source.href('/')).toBe('/admin');
    stop();
  });
});
