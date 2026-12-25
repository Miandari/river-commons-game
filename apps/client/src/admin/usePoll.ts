// Keeps a page's data fresh: loads it, loads it again every few seconds while the tab is in view,
// and keeps showing the last answer (with what went wrong) when a refresh fails.
import { useCallback, useEffect, useRef, useState } from 'react';
import { usePageVisible } from '../ui/hooks.js';
import type { AdminApi, AdminResult } from './api.js';
import { useAdmin } from './context.js';

export interface Polled<T> {
  value: T | null;
  /** When the value came, on this browser's clock. */
  at: number | null;
  /** What went wrong with the last try; the value, if any, is from before it. */
  problem: string | null;
  /** The server said there is nothing at this address (not_found): it is not asked again. */
  missing: boolean;
  /** The value belongs to an earlier key (other filters) while the new one loads. */
  stale: boolean;
  refresh(): void;
  /** Changes the value in place, after an action that returned the new state. */
  update(change: (value: T) => T): void;
}

interface Held<T> {
  key: string;
  value: T | null;
  at: number | null;
  problem: string | null;
  missing: boolean;
}

export type Load<T> = (api: AdminApi, signal: AbortSignal) => Promise<AdminResult<T>>;

/** How long to wait before loading again (null: not again), or a rule that looks at the last answer. */
export type Every<T> = number | null | ((value: T) => number | null);

/**
 * `key` names what is loaded (a page and its filters): a new key loads at once. Nothing is loaded
 * while the tab is hidden; it catches up when shown.
 */
export function usePoll<T>(load: Load<T>, key: string, every: Every<T>): Polled<T> {
  const { api, signOut } = useAdmin();
  const visible = usePageVisible();
  const [held, setHeld] = useState<Held<T>>({ key, value: null, at: null, problem: null, missing: false });
  const [asked, setAsked] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const everyRef = useRef(every);
  everyRef.current = every;

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      let result: AdminResult<T>;
      try {
        result = await loadRef.current(api, controller.signal);
      } catch (error) {
        if (controller.signal.aborted) return;
        result = { ok: false, kind: 'network', message: String(error) };
      }
      if (controller.signal.aborted) return;
      if (!result.ok && result.kind === 'auth') {
        signOut(result.message);
        return;
      }
      setHeld((before) =>
        result.ok
          ? { key, value: result.value, at: Date.now(), problem: null, missing: false }
          : { ...before, problem: result.message, missing: isMissing(result) },
      );
      const wait = nextWait(everyRef.current, result);
      if (wait !== null) timer = setTimeout(run, wait);
    };
    void run();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [api, signOut, key, visible, asked]);

  const refresh = useCallback(() => setAsked((n) => n + 1), []);
  const update = useCallback((change: (value: T) => T) => setHeld((h) => (h.value === null ? h : { ...h, value: change(h.value) })), []);

  return { value: held.value, at: held.at, problem: held.problem, missing: held.missing, stale: held.key !== key, refresh, update };
}

function isMissing(result: AdminResult<unknown>): boolean {
  return !result.ok && result.kind === 'api' && result.error === 'not_found';
}

/** After a failure, the plain interval (or a few seconds); never again for an address that is not there. */
function nextWait<T>(every: Every<T>, result: AdminResult<T>): number | null {
  if (isMissing(result)) return null;
  if (typeof every !== 'function') return every;
  return result.ok ? every(result.value) : RETRY_MS;
}

const RETRY_MS = 3000;
