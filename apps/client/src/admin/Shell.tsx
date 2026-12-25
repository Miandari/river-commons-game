// The frame of every signed-in page: the name, the three places (overview, games, sessions) and
// signing out, then the page.
import type { MouseEvent, ReactNode } from 'react';
import { TextButton } from '../ui/Button.js';
import { AdminLink } from './common/AdminLink.js';
import { useAdmin } from './context.js';
import type { AdminRoute } from './router.js';

const PLACES: { name: string; to: AdminRoute; owns: AdminRoute['page'][] }[] = [
  { name: 'Overview', to: { page: 'overview' }, owns: ['overview'] },
  { name: 'Games', to: { page: 'games', query: {} }, owns: ['games', 'game'] },
  { name: 'Sessions', to: { page: 'sessions', query: {} }, owns: ['sessions', 'session'] },
];

export function Shell({ route, children }: { route: AdminRoute; children: ReactNode }) {
  const { signOut } = useAdmin();
  return (
    <div className="admin">
      <a className="admin-skip" href="#admin-main" onClick={skipToPage}>
        Skip to the page
      </a>
      <header className="admin-bar">
        <div className="admin-width admin-bar-row">
          <AdminLink className="admin-brand" to={{ page: 'overview' }}>
            River commons <span>admin</span>
          </AdminLink>
          <nav aria-label="Admin pages">
            <ul className="admin-places">
              {PLACES.map((place) => (
                <li key={place.name}>
                  <AdminLink to={place.to} aria-current={place.owns.includes(route.page) ? 'page' : undefined}>
                    {place.name}
                  </AdminLink>
                </li>
              ))}
            </ul>
          </nav>
          <TextButton className="admin-signout" onClick={() => signOut()}>
            Sign out
          </TextButton>
        </div>
      </header>
      <main id="admin-main" className="admin-width admin-main" tabIndex={-1}>
        {children}
      </main>
    </div>
  );
}

/** Focus the page itself, without touching the address (the dev harness keeps its page in the hash). */
function skipToPage(event: MouseEvent<HTMLAnchorElement>) {
  event.preventDefault();
  document.getElementById('admin-main')?.focus();
}
