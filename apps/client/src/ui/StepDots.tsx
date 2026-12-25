// The row of hollow dots on a thin line that shows where the participant is in the study: one dot
// per step, the current one filled. The one decorative element of the flow screens.
import type { StepName } from '@river/shared';

export const STEP_LABELS: Record<StepName, string> = {
  consent: 'Consent',
  pre: 'Questions',
  instructions: 'Instructions',
  quiz: 'Quiz',
  practice: 'Practice',
  waiting: 'Waiting for others',
  game: 'Game',
  post: 'Questions',
  done: 'Done',
};

export interface StepDotsProps {
  steps: readonly StepName[];
  current: StepName;
}

export function StepDots({ steps, current }: StepDotsProps) {
  const at = steps.indexOf(current);
  return (
    // A group, not a navigation landmark: the dots show the way, they do not lead anywhere.
    <div className="dots" role="group" aria-label="Progress">
      {at >= 0 && <p className="visually-hidden">{`Step ${at + 1} of ${steps.length}: ${STEP_LABELS[current]}`}</p>}
      <ol>
        {steps.map((step, i) => (
          <li key={step} aria-current={i === at ? 'step' : undefined}>
            <span className="visually-hidden">{STEP_LABELS[step]}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
