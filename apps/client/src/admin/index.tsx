// The researcher pages at /admin (SPEC 11). CONTRACT: the flow screens route every /admin path to
// <AdminApp />. Sign in with the admin token, then the overview (studies, queues, live games,
// storage), the games with a live view of a running one, and the sessions.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { httpAdminApi } from './api.js';
import { AdminContext, type Admin } from './context.js';
import { browserDeps, type AdminDeps } from './deps.js';
import { GamePage } from './games/GamePage.js';
import { GamesPage } from './games/GamesPage.js';
import { MissingPage } from './MissingPage.js';
import { OverviewPage } from './overview/OverviewPage.js';
import { parseRoute, pathFor, useAddress, type AdminRoute } from './router.js';
import { SessionPage } from './sessions/SessionPage.js';
import { SessionsPage } from './sessions/SessionsPage.js';
import { Shell } from './Shell.js';
import { SignIn } from './SignIn.js';
import { clearToken, loadToken, saveToken } from './token.js';
import './admin.css';

export interface AdminAppProps {
  /** Stand-ins for the browser and the server (tests and the dev harness). */
  deps?: AdminDeps;
}

export function AdminApp({ deps: given }: AdminAppProps) {
  const deps = useMemo(() => given ?? browserDeps(), [given]);
  const [token, setToken] = useState(() => loadToken(deps.storage));
  const [why, setWhy] = useState<string | null>(null);

  const signIn = useCallback(
    (next: string) => {
      saveToken(deps.storage, next);
      setWhy(null);
      setToken(next);
    },
    [deps],
  );
  const signOut = useCallback(
    (message?: string) => {
      clearToken(deps.storage);
      setWhy(message ? `${message} Please sign in again.` : null);
      setToken(null);
    },
    [deps],
  );

  if (!token) return <SignIn fetch={deps.fetch} message={why} onSignedIn={signIn} />;
  return <SignedIn token={token} deps={deps} signOut={signOut} />;
}

function SignedIn({ token, deps, signOut }: { token: string; deps: AdminDeps; signOut(message?: string): void }) {
  const address = useAddress(deps.routes);
  const route = parseRoute(address);
  const [first] = useState(address);
  const [moved, setMoved] = useState(false);
  if (!moved && address !== first) setMoved(true);
  const api = useMemo(() => httpAdminApi(token, deps.fetch), [token, deps]);
  const admin = useMemo<Admin>(
    () => ({
      api,
      deps,
      token,
      navigate: (to: AdminRoute) => deps.routes.push(pathFor(to)),
      href: (to: AdminRoute) => deps.routes.href(pathFor(to)),
      signOut,
      moved,
    }),
    [api, token, deps, signOut, moved],
  );
  useEffect(() => {
    document.title = `${TITLES[route.page]}: River commons admin`;
  }, [route.page]);
  return (
    <AdminContext.Provider value={admin}>
      <Shell route={route}>
        <Page route={route} />
      </Shell>
    </AdminContext.Provider>
  );
}

const TITLES: Record<AdminRoute['page'], string> = {
  overview: 'Overview',
  games: 'Games',
  game: 'Game',
  sessions: 'Sessions',
  session: 'Session',
  missing: 'Not found',
};

function Page({ route }: { route: AdminRoute }) {
  switch (route.page) {
    case 'overview':
      return <OverviewPage />;
    case 'games':
      return <GamesPage query={route.query} />;
    case 'game':
      return <GamePage key={route.id} id={route.id} />;
    case 'sessions':
      return <SessionsPage query={route.query} />;
    case 'session':
      return <SessionPage key={route.id} id={route.id} />;
    case 'missing':
      return <MissingPage path={route.path} />;
  }
}
