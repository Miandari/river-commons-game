// The questions before the game (pre) and after it (post).
import type { Answers } from '@river/shared';
import { QuestionsForm } from '../questions/QuestionsForm.js';
import { useShownAt } from '../session/memory.js';
import { Page, Title } from '../ui/Page.js';
import type { StepScreenProps } from './types.js';

const TITLES = { pre: 'Before the game', post: 'After the game' } as const;

export function QuestionsScreen({ session, submit }: StepScreenProps<'pre' | 'post'>) {
  const { config, sessionId, step } = session;
  const shownAt = useShownAt(sessionId, step);
  const finish = (answers: Answers) => submit({ step, answers, timing: { shownAt, doneAt: Date.now() } });
  // Each page before the last is saved by the server as it is done; the step stays where it is.
  const sendPage = (answers: Answers, page: number) => submit({ step, answers, page, timing: { shownAt, doneAt: Date.now() } });
  return (
    <Page steps={config.steps} step={step}>
      <Title>{TITLES[step]}</Title>
      <div className="screen-body">
        <p className="lead">{step === 'pre' ? 'Please answer a few questions first.' : 'Please answer a few questions about the game.'}</p>
      </div>
      <QuestionsForm
        sessionId={sessionId}
        stepKey={step}
        questions={config.questions[step]}
        saved={session.saved}
        finishLabel="Continue"
        onFinish={finish}
        onPage={sendPage}
      />
    </Page>
  );
}
