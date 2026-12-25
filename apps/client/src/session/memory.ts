// React hooks over storage.ts: when a step was first shown, and drafts that survive a refresh.
import { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from 'react';
import { firstShown, loadDraft, saveDraft } from './storage.js';

/** When this step (or part of it) was first shown in this browser, for the step's timing. */
export function useShownAt(sessionId: string, stepKey: string): number {
  return useMemo(() => firstShown(sessionId, stepKey, Date.now()), [sessionId, stepKey]);
}

/**
 * State that is also kept as a draft for this session and step, so a refresh does not lose it.
 * Only what the participant changes is saved; the session clears the draft once the step is sent.
 */
export function useDraft<T>(sessionId: string, stepKey: string, initial: () => T): [T, (next: SetStateAction<T>) => void] {
  const [value, setValue] = useState<T>(() => loadDraft<T>(sessionId, stepKey) ?? initial());
  const changed = useRef(false);
  const update = useCallback((next: SetStateAction<T>) => {
    changed.current = true;
    setValue(next);
  }, []);
  useEffect(() => {
    if (changed.current) saveDraft(sessionId, stepKey, value);
  }, [sessionId, stepKey, value]);
  return [value, update];
}
