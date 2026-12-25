// Where a session is, in words: the step it is on, or how it ended (and the code it was shown,
// when that differs).
import type { AdminSession } from '@river/shared';
import { OUTCOME_WORDS, STEP_WORDS } from '../format.js';

export function whereNow(session: AdminSession): string {
  if (session.step !== 'done' || session.outcome === null) return STEP_WORDS[session.step];
  const outcome = OUTCOME_WORDS[session.outcome];
  return session.shownAs && session.shownAs !== session.outcome ? `${outcome}, shown as ${OUTCOME_WORDS[session.shownAs].toLowerCase()}` : outcome;
}

export function deviceWords(session: AdminSession): string {
  const { width, height, mobile, pointer } = session.device;
  const kind = mobile ? 'phone or tablet' : pointer === 'fine' ? 'mouse or trackpad' : pointer === 'coarse' ? 'touch' : 'no pointer';
  return `${Math.round(width)} by ${Math.round(height)}, ${kind}`;
}

/** "1280 by 800", or "390 by 844, phone or tablet": short enough for the sessions table. */
export function windowWords(session: AdminSession): string {
  const { width, height, mobile } = session.device;
  return `${Math.round(width)} by ${Math.round(height)}${mobile ? ', phone or tablet' : ''}`;
}
