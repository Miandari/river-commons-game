// The consent text, rendered safely from Markdown, with a choice to agree or not.
import { useState } from 'react';
import type { AnswerProblem } from '@river/shared';
import { useShownAt } from '../session/memory.js';
import { Button } from '../ui/Button.js';
import { Markdown, splitTitle } from '../ui/Markdown.js';
import { Page, Title } from '../ui/Page.js';
import type { StepScreenProps } from './types.js';

export function ConsentScreen({ session, submit }: StepScreenProps<'consent'>) {
  const { config, sessionId } = session;
  const shownAt = useShownAt(sessionId, 'consent');
  const [busy, setBusy] = useState<'agree' | 'decline' | null>(null);
  const [problems, setProblems] = useState<AnswerProblem[]>([]);
  const { title, body } = splitTitle(config.consent ?? '');

  const answer = async (agreed: boolean) => {
    setBusy(agreed ? 'agree' : 'decline');
    const result = await submit({ step: 'consent', agreed, timing: { shownAt, doneAt: Date.now() } });
    setBusy(null);
    setProblems(result.ok ? [] : result.problems);
  };

  return (
    <Page steps={config.steps} step="consent">
      <Title>{title ?? 'Consent to take part'}</Title>
      <Markdown source={body} className="prose consent screen-body" />
      <p className="consent-note quiet">If you do not agree, the study ends here. Nothing more is recorded.</p>
      <div className="form-problems" role="status">
        {problems.map((p) => (
          <p key={p.message} className="problem">
            {p.message}
          </p>
        ))}
      </div>
      <div className="actions actions--near">
        <Button kind="primary" busy={busy === 'agree'} disabled={busy !== null} onClick={() => void answer(true)}>
          I agree
        </Button>
        <Button busy={busy === 'decline'} disabled={busy !== null} onClick={() => void answer(false)}>
          I do not agree
        </Button>
      </div>
    </Page>
  );
}
