// The done screen: what a participant reads at the end, the code to show, and where they go next.
import { deviceNeeds } from './device.js';
import { platformDestination, platformWords, type ParticipantIds } from './platforms/index.js';
import { shownOutcome, type CodeOutcome, type NoGroupReason, type Outcome } from './steps.js';
import type { Study } from './study/schema.js';
import { fillTemplate } from './templates.js';

export interface Finish {
  /** How the session ended. */
  outcome: Outcome;
  /** The outcome whose code and words are used (device and interrupted follow the study). */
  shownAs: CodeOutcome;
  /** Why a no_group session ended, when the server recorded it; null for every other outcome. */
  reason: NoGroupReason | null;
  title: string;
  /** Plain sentences: what happened, then what to do next. */
  lines: string[];
  /** The completion code to show, or null. */
  code: string | null;
  /** Where the button goes, or null when there is nowhere to go. */
  redirect: string | null;
  /** The button's label, or null for no button. */
  button: string | null;
}

/** Values for the study's `after.redirect` link ('' where not known, e.g. no game yet). */
export interface AfterContext {
  participant_id: string;
  player_id: string;
  game_id: string;
  condition: string;
  session_id: string;
}

const TITLES: Record<Outcome, string> = {
  completed: 'Thank you',
  no_group: 'No group this time',
  dropped: 'The game has ended',
  failed_quiz: 'Thank you for your time',
  declined: 'You chose not to take part',
  device: 'This device cannot be used',
  interrupted: 'The game had to stop',
};

/** What happened in the waiting room, by why it ended. A session saved without a reason timed out. */
const NO_GROUP_LINES: Record<NoGroupReason, string> = {
  left: 'You chose to leave the waiting room, so the study ends here.',
  timed_out: 'Not enough players joined in time, so the game could not start.',
  released: 'The waiting room closed before a group could form.',
};

/** What happened, in plain words. */
function whatHappened(study: Study, outcome: Outcome, reason: NoGroupReason | null): string[] {
  switch (outcome) {
    case 'completed':
      return ['You have finished the study.'];
    case 'no_group': {
      const note = waitedNote(study.pay.waitingNote);
      return [NO_GROUP_LINES[reason ?? 'timed_out'], ...(note ? [note] : [])];
    }
    case 'dropped':
      return ['The game ended while you were away.'];
    case 'failed_quiz':
      return ['Some quiz answers were still not right on the last try, so the study ends here.'];
    case 'declined':
      return ['Nothing more will be recorded.'];
    case 'device':
      return [deviceNeeds(study.device)];
    case 'interrupted':
      return ['The game stopped because of a problem on our side. It was not caused by anything you did.'];
  }
}

/**
 * The study's pay note for waiting, said after the wait: "You are paid for the time you wait."
 * becomes "You are paid for the time you waited." A note that does not say "you wait" is kept.
 */
export function waitedNote(note: string): string {
  return note.replace(/\b([Yy]ou) wait\b/g, '$1 waited');
}

/**
 * The done screen for a session that ended with `outcome`. `reason` says why a no_group session
 * ended (the participant left, the wait limit came, or the server let them go); without one, a
 * no_group session reads as timed out.
 */
export function finishFor(study: Study, outcome: Outcome, ids: ParticipantIds, after: AfterContext, reason: NoGroupReason | null = null): Finish {
  const shownAs = shownOutcome(outcome, study);
  const why = outcome === 'no_group' ? reason : null;
  const title = why === 'left' ? 'You left the waiting room' : TITLES[outcome];
  const happened = whatHappened(study, outcome, why);
  const destination = platformDestination(study.platform, shownAs, ids);
  if (shownAs === 'completed' && study.after.redirect) {
    // The other page finishes the study, so it gets the code to pass on.
    const redirect = fillTemplate(study.after.redirect, { ...after, code: destination.code ?? '' });
    const lines = [...(outcome === 'completed' ? ['You have finished this part of the study.'] : happened), 'One more short part follows on another page.'];
    return { outcome, shownAs, reason: why, title, lines, code: null, redirect, button: 'Continue' };
  }
  const next = platformWords(study.platform, shownAs, destination);
  return { outcome, shownAs, reason: why, title, lines: [...happened, ...next.lines], code: destination.code, redirect: destination.redirect, button: next.button };
}
