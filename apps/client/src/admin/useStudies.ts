// The studies on the server, loaded once, for the study and condition filters.
import type { AdminStudy } from '@river/shared';
import type { Choice } from './common/Filters.js';
import { usePoll } from './usePoll.js';

export function useStudies(): AdminStudy[] {
  return usePoll((api, signal) => api.overview(signal), 'studies', null).value?.studies ?? [];
}

export function studyChoices(studies: AdminStudy[]): Choice[] {
  return studies.map((s) => ({ value: s.id, label: s.id }));
}

/** The chosen study's conditions, or every study's when none is chosen. */
export function conditionChoices(studies: AdminStudy[], studyId: string | undefined): Choice[] {
  const from = studyId ? studies.filter((s) => s.id === studyId) : studies;
  return [...new Set(from.flatMap((s) => s.conditions))].sort().map((c) => ({ value: c, label: c }));
}
