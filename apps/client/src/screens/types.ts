import type { SessionView, StepName, StepRequest } from '@river/shared';
import type { SubmitResult } from '../session/controller.js';

/** The session while it is on one step, with what that step needs. */
export type StepSession<S extends StepName> = Extract<SessionView, { step: S }>;

/** Sends a finished step; problems come back for the screen to show. */
export type Submit = (request: StepRequest) => Promise<SubmitResult>;

export interface StepScreenProps<S extends StepName> {
  session: StepSession<S>;
  submit: Submit;
}
