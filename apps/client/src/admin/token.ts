// The admin token lives in this tab's sessionStorage only: it is gone when the tab closes, and
// nothing else in the client can read it by accident.

const KEY = 'river-admin-token';

export function loadToken(storage: Storage): string | null {
  try {
    return storage.getItem(KEY) || null;
  } catch {
    return null;
  }
}

export function saveToken(storage: Storage, token: string): void {
  try {
    storage.setItem(KEY, token);
  } catch {
    // Storage refused (private mode): the token still works until the page is reloaded.
  }
}

export function clearToken(storage: Storage): void {
  try {
    storage.removeItem(KEY);
  } catch {
    // Nothing was kept.
  }
}
