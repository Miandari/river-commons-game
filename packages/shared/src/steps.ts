// The steps of a study session and the ways a session can end: the one list everything uses.

/** Every step a session can be on, in the order a participant meets them. */
export const STEP_NAMES = ['consent', 'pre', 'instructions', 'quiz', 'practice', 'waiting', 'game', 'post', 'done'] as const;
export type StepName = (typeof STEP_NAMES)[number];

/** The steps a study file can switch off (`steps:`). Waiting, game and done always happen. */
export const OPTIONAL_STEPS = ['consent', 'pre', 'instructions', 'quiz', 'practice', 'post'] as const;
export type OptionalStep = (typeof OPTIONAL_STEPS)[number];
export type StepFlags = Readonly<Record<OptionalStep, boolean>>;

/**
 * How a session ended. Every session that ends has exactly one of these. Nothing sets `device`
 * any more (a device problem never ends a session); it stays for sessions saved before that.
 */
export const OUTCOMES = ['completed', 'no_group', 'dropped', 'failed_quiz', 'declined', 'device', 'interrupted'] as const;
export type Outcome = (typeof OUTCOMES)[number];

/**
 * Why a session ended with no_group. left: the participant chose to leave the waiting room (also
 * after a missed ready check); timed_out: the wait limit came; released: any other server reason.
 */
export const NO_GROUP_REASONS = ['left', 'timed_out', 'released'] as const;
export type NoGroupReason = (typeof NO_GROUP_REASONS)[number];

/**
 * The outcomes that have their own completion code or redirect. `device` and `interrupted` are
 * shown as one of these, chosen by the study's `onDevice` and `onInterrupted`.
 */
export const CODE_OUTCOMES = ['completed', 'no_group', 'dropped', 'failed_quiz', 'declined'] as const;
export type CodeOutcome = (typeof CODE_OUTCOMES)[number];

/** Sessions ended this way do not count toward balanced condition assignment (SPEC 9). */
export const UNCOUNTED_FOR_BALANCE: readonly Outcome[] = ['declined', 'failed_quiz', 'device'];

export function isStepName(value: unknown): value is StepName {
  return typeof value === 'string' && (STEP_NAMES as readonly string[]).includes(value);
}

export function isOutcome(value: unknown): value is Outcome {
  return typeof value === 'string' && (OUTCOMES as readonly string[]).includes(value);
}

export function isNoGroupReason(value: unknown): value is NoGroupReason {
  return typeof value === 'string' && (NO_GROUP_REASONS as readonly string[]).includes(value);
}

/** The steps this study uses, in order. */
export function activeSteps(flags: StepFlags): StepName[] {
  return STEP_NAMES.filter((step) => !isOptional(step) || flags[step]);
}

/** The step after `current` in this study, or null after `done`. */
export function nextStep(flags: StepFlags, current: StepName): StepName | null {
  const steps = activeSteps(flags);
  const at = steps.indexOf(current);
  if (at < 0) throw new Error(`The step "${current}" is switched off in this study.`);
  return steps[at + 1] ?? null;
}

/** The first step of a new session. */
export function firstStep(flags: StepFlags): StepName {
  return activeSteps(flags)[0]!;
}

/** The outcome whose code and words a participant gets for how their session ended. */
export function shownOutcome(outcome: Outcome, rules: { onDevice: CodeOutcome; onInterrupted: CodeOutcome }): CodeOutcome {
  if (outcome === 'device') return rules.onDevice;
  if (outcome === 'interrupted') return rules.onInterrupted;
  return outcome;
}

function isOptional(step: StepName): step is OptionalStep {
  return (OPTIONAL_STEPS as readonly string[]).includes(step);
}
