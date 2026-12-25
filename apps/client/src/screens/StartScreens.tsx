// The start of a study link: opening the session, the id a researcher types in a lab, and the
// device check (a narrow window can be fixed where the participant is; a phone cannot).
import { useEffect, useRef, useState } from 'react';
import type { DeviceProblem, PublicPlatform } from '@river/shared';
import type { TypedIdField } from '../session/controller.js';
import { Button } from '../ui/Button.js';
import { LiveText } from '../ui/LiveText.js';
import { Page, Title } from '../ui/Page.js';

export function OpeningScreen() {
  return (
    <Page>
      <LiveText className="lead quiet">Opening the study.</LiveText>
    </Page>
  );
}

export interface TypedIdScreenProps {
  field: TypedIdField;
  error: string | null;
  busy: boolean;
  onStart(id: string): void;
}

export function TypedIdScreen({ field, error, busy, onStart }: TypedIdScreenProps) {
  const [id, setId] = useState('');
  const [missing, setMissing] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const problem = missing ? `Please type the ${lowerFirst(field.label)}.` : error;
  return (
    <Page>
      <Title>Start a session</Title>
      <div className="screen-body">
        <p className="lead">This page is for the researcher. Type the participant&rsquo;s ID to begin.</p>
      </div>
      <form
        className="questions"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!id.trim()) {
            setMissing(true);
            // As on the question forms: to the place to fix, which reads the problem with it.
            input.current?.focus();
            return;
          }
          setMissing(false);
          onStart(id);
        }}
      >
        <div className="question">
          <label htmlFor="typed-id" className="question-text">
            {field.label}
          </label>
          {problem && (
            <p id="typed-id-problem" className="question-problem problem" role="alert">
              {problem}
            </p>
          )}
          <div className="question-answer">
            <input
              ref={input}
              id="typed-id"
              className="input"
              type="text"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              value={id}
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? 'typed-id-problem' : undefined}
              onChange={(event) => setId(event.target.value)}
            />
          </div>
        </div>
        <div className="actions">
          <Button kind="primary" type="submit" busy={busy}>
            Start
          </Button>
        </div>
      </form>
    </Page>
  );
}

export interface DeviceCheckScreenProps {
  problems: DeviceProblem[];
  /** Called when the window changes size, so the check can run again. */
  onResize(): void;
}

/** A problem the participant can fix where they are. The screen goes on by itself once it is fixed. */
export function DeviceCheckScreen({ problems, onResize }: DeviceCheckScreenProps) {
  useEffect(() => {
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [onResize]);
  return (
    <Page>
      <Title>Please make the window wider</Title>
      <LiveText as="div" className="screen-body">
        {problems.map((p) => (
          <p key={p.kind} className="lead">
            {p.message}
          </p>
        ))}
      </LiveText>
      <div className="screen-body">
        <p className="quiet">The study goes on by itself once the window is wide enough.</p>
      </div>
    </Page>
  );
}

export interface DeviceScreenProps {
  platform: PublicPlatform;
  /** The session is past its first step, so the computer goes on from there. */
  underWay: boolean;
}

/**
 * A phone or tablet. Nothing ends here: the session stays where it is, and the same link goes on
 * from this step on a computer.
 */
export function DeviceScreen({ platform, underWay }: DeviceScreenProps) {
  return (
    <Page>
      <Title>Please use a computer</Title>
      <div className="screen-body">
        <p className="lead">This study needs a computer with a keyboard.</p>
        <p className="lead">
          Please open the same link on a computer.{underWay ? ' You will go on from where you are now.' : ''}
        </p>
        {platform.kind === 'prolific' && <p>If you cannot, please return the study on {platform.name ?? 'Prolific'}.</p>}
      </div>
    </Page>
  );
}

/** "Participant ID" -> "participant ID": the first letter only, so abbreviations keep their capitals. */
function lowerFirst(words: string): string {
  return words.charAt(0).toLowerCase() + words.slice(1);
}
