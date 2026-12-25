// What every admin page reads from the signed-in shell: the API with the token, the outside world,
// how to move between pages, and how to sign out when the server stops accepting the token.
import { createContext, useContext } from 'react';
import type { AdminApi } from './api.js';
import type { AdminDeps } from './deps.js';
import type { AdminRoute } from './router.js';

export interface Admin {
  api: AdminApi;
  deps: AdminDeps;
  token: string;
  navigate(route: AdminRoute): void;
  href(route: AdminRoute): string;
  /** Back to the sign-in screen; `message` says why when it was not the researcher's choice. */
  signOut(message?: string): void;
  /**
   * The researcher has moved to another page since opening these pages: a new page's title takes
   * focus, so screen readers start there. On the first page focus stays at the top.
   */
  moved: boolean;
}

export const AdminContext = createContext<Admin | null>(null);

export function useAdmin(): Admin {
  const admin = useContext(AdminContext);
  if (!admin) throw new Error('Admin pages must be inside the signed-in shell.');
  return admin;
}
