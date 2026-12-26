// What the browser keeps between page loads: the session token per study (localStorage), this
// tab's id and when it last showed each study (sessionStorage, so a refresh keeps them and a new
// tab starts without), when each step was first shown, and drafts of answers per session and step.
// Drafts are in localStorage, or in sessionStorage for a lab study (a shared computer: they go
// with the tab), and a session that starts here removes the drafts other sessions left (the
// person before at a lab computer). Storage can be missing or full (private windows, strict
// settings); everything here then works for the life of the page only.

const PREFIX = 'river:';

function store(kind: 'local' | 'session'): Storage | null {
  try {
    return kind === 'local' ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

/** Values that could not be stored (no storage, or it is full), kept for the life of the page. */
const memory = new Map<string, string>();

function read(kind: 'local' | 'session', key: string): string | null {
  try {
    const stored = store(kind)?.getItem(PREFIX + key);
    if (stored !== undefined && stored !== null) return stored;
  } catch {
    // Blocked: fall back to memory.
  }
  return memory.get(kind + key) ?? null;
}

function write(kind: 'local' | 'session', key: string, value: string): void {
  try {
    const target = store(kind);
    if (target) {
      target.setItem(PREFIX + key, value);
      memory.delete(kind + key);
      return;
    }
  } catch {
    // Full or blocked: keep it in memory instead.
  }
  memory.set(kind + key, value);
}

function remove(kind: 'local' | 'session', key: string): void {
  memory.delete(kind + key);
  try {
    store(kind)?.removeItem(PREFIX + key);
  } catch {
    // Nothing to do.
  }
}

// ---------------------------------------------------------------- for other parts of the client

/** A value kept under `river:<key>` (localStorage, or this tab's sessionStorage), or null. */
export function readKept(kind: 'local' | 'session', key: string): string | null {
  return read(kind, key);
}

export function writeKept(kind: 'local' | 'session', key: string, value: string): void {
  write(kind, key, value);
}

export function removeKept(kind: 'local' | 'session', key: string): void {
  remove(kind, key);
}

// ---------------------------------------------------------------- token and tab

export function loadToken(studyId: string): string | null {
  return read('local', `token:${studyId}`);
}

export function saveToken(studyId: string, token: string): void {
  write('local', `token:${studyId}`, token);
}

export function clearToken(studyId: string): void {
  remove('local', `token:${studyId}`);
}

/** Says to the study's other tabs in this browser that this tab has just opened it. */
export function markOpened(studyId: string, tab: string, now: number): void {
  write('local', `opened:${studyId}`, `${tab} ${now}`);
}

/**
 * Calls `onOpened` when another tab of this browser opens the study (it may have taken the session
 * over). The browser tells every other tab when local storage changes; this tab's own writes are
 * not told to it.
 */
export function onOpenedElsewhere(studyId: string, onOpened: () => void): () => void {
  const key = `${PREFIX}opened:${studyId}`;
  const listener = (event: StorageEvent) => {
    if (event.key === key && event.newValue) onOpened();
  };
  window.addEventListener('storage', listener);
  return () => window.removeEventListener('storage', listener);
}

/** This tab's id, made once per tab. */
export function tabId(): string {
  const existing = read('session', 'tab');
  if (existing) return existing;
  const id = randomId();
  write('session', 'tab', id);
  return id;
}

/** When this tab last showed the study (ms since 1970), or null in a new tab or browser. */
export function lastShown(studyId: string): number | null {
  const saved = Number(read('session', `shown-at:${studyId}`));
  return Number.isFinite(saved) && saved > 0 ? saved : null;
}

const shownBeforeLoad = new Map<string, number | null>();

/**
 * lastShown as it was when this page loaded, before the page marked itself: read once, so an
 * effect that runs twice (React's StrictMode) does not take the page's own mark for a visit before.
 */
export function lastShownBeforeLoad(studyId: string): number | null {
  if (!shownBeforeLoad.has(studyId)) shownBeforeLoad.set(studyId, lastShown(studyId));
  return shownBeforeLoad.get(studyId)!;
}

export function markShown(studyId: string, now: number): void {
  write('session', `shown-at:${studyId}`, String(now));
}

function randomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

// ---------------------------------------------------------------- per step

/**
 * Keys are per session and step. A step may add a part after a colon (the quiz uses one per try),
 * and clearing a step clears all its parts.
 */
const draftKey = (sessionId: string, stepKey: string) => `draft:${sessionId}:${stepKey}`;
const shownKey = (sessionId: string, stepKey: string) => `shown:${sessionId}:${stepKey}`;
const DRAFT_PREFIX = 'draft:';
/** The session whose drafts this browser keeps. */
const DRAFTS_OWNER = 'drafts-of';

export type DraftPlace = 'local' | 'session';

/** Where each session's drafts go; localStorage unless the session said otherwise. */
const draftPlaces = new Map<string, DraftPlace>();

/**
 * A session has started (or resumed) in this tab: its drafts go to `place`, and if the drafts kept
 * in this browser were another session's, they are removed, so the next person at a shared
 * computer cannot read what the last one typed and did not send.
 */
export function startDrafts(sessionId: string, place: DraftPlace): void {
  draftPlaces.set(sessionId, place);
  if (read('local', DRAFTS_OWNER) === sessionId) return;
  removeKeys((key) => key.startsWith(DRAFT_PREFIX) && !key.startsWith(`${DRAFT_PREFIX}${sessionId}:`));
  write('local', DRAFTS_OWNER, sessionId);
}

export function loadDraft<T>(sessionId: string, stepKey: string): T | null {
  const raw = read(draftPlaces.get(sessionId) ?? 'local', draftKey(sessionId, stepKey));
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function saveDraft(sessionId: string, stepKey: string, value: unknown): void {
  write(draftPlaces.get(sessionId) ?? 'local', draftKey(sessionId, stepKey), JSON.stringify(value));
}

/** When the step was first shown in this browser, recorded now if it was not yet. */
export function firstShown(sessionId: string, stepKey: string, now: number): number {
  const saved = Number(read('local', shownKey(sessionId, stepKey)));
  if (Number.isFinite(saved) && saved > 0) return saved;
  write('local', shownKey(sessionId, stepKey), String(now));
  return now;
}

/** Forgets the drafts and shown times of a step and all its parts, once the server has it. */
export function clearStep(sessionId: string, step: string): void {
  const prefixes = [draftKey(sessionId, step), shownKey(sessionId, step)];
  removeKeys((key) => prefixes.some((p) => key === p || key.startsWith(`${p}:`)));
}

/** Removes every kept value whose key (without the prefix) matches, from both stores and from memory. */
function removeKeys(matches: (key: string) => boolean): void {
  for (const key of [...memory.keys()]) {
    const bare = key.replace(/^(local|session)/, '');
    if (matches(bare)) memory.delete(key);
  }
  for (const kind of ['local', 'session'] as const) {
    const target = store(kind);
    if (!target) continue;
    try {
      const keys = Array.from({ length: target.length }, (_, i) => target.key(i)).filter((k): k is string => k !== null);
      for (const key of keys) if (key.startsWith(PREFIX) && matches(key.slice(PREFIX.length))) target.removeItem(key);
    } catch {
      // Nothing to do.
    }
  }
}
