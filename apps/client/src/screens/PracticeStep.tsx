// The practice round: a short introduction, then the round itself (played in the browser by the
// engine), then its summary goes to the server.
import { useState } from 'react';
import type { AnswerProblem, PracticeSummary } from '@river/shared';
import { PracticeScreen } from '../field/index.js';
import { keyName } from '../game/input.js';
import { useShownAt } from '../session/memory.js';
import { Button } from '../ui/Button.js';
import { Page, Title } from '../ui/Page.js';
import { duration } from '../ui/words.js';
import type { StepScreenProps } from './types.js';

export function PracticeStep({ session, submit }: StepScreenProps<'practice'>) {
  const { config, sessionId } = session;
  const shownAt = useShownAt(sessionId, 'practice');
  const [playing, setPlaying] = useState(false);
  const [finished, setFinished] = useState<PracticeSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<AnswerProblem[]>([]);

  const send = async (summary: PracticeSummary) => {
    setFinished(summary);
    setBusy(true);
    const result = await submit({ step: 'practice', summary, timing: { shownAt, doneAt: Date.now() } });
    setBusy(false);
    setProblems(result.ok ? [] : result.problems);
  };

  if (finished) {
    // Only seen while the summary is on its way, or when the server could not take it.
    return (
      <Page steps={config.steps} step="practice">
        <Title>The practice round is over</Title>
        <div className="form-problems" role="status">
          {problems.map((p) => (
            <p key={p.message} className="problem">
              {p.message}
            </p>
          ))}
        </div>
        <div className="actions">
          <Button kind="primary" busy={busy} onClick={() => void send(finished)}>
            {busy ? 'Sending' : 'Send again'}
          </Button>
        </div>
      </Page>
    );
  }

  if (playing) {
    // The round fills the window with its own frame, like the game.
    return <PracticeScreen config={config} onDone={(summary) => void send(summary)} />;
  }

  const practice = config.practice;
  const bots = practice?.seats.filter((seat) => seat.bot).length ?? 0;
  const length = practice ? duration(practice.durationSeconds) : null;
  // Alone, the key reaches nobody, so pressing it shows nothing: say so before it looks broken.
  const punishKey = practice?.settings.punishment.enabled && bots === 0 ? keyName(practice.settings.punishment.key) : null;
  return (
    <Page steps={config.steps} step="practice">
      <Title>Practice round</Title>
      <div className="screen-body">
        <p className="lead">
          {bots === 0 ? 'You can try the game on your own' : `You can try the game with ${bots === 1 ? 'one computer player' : `${bots} computer players`}`}
          {length ? ` for ${length}.` : '.'}
        </p>
        <p className="lead">The rules are the same as in the game. Nothing you do here counts toward your score or your pay.</p>
        <p>Use the arrow keys or the W, A, S and D keys to move.</p>
        {punishKey && <p>{`Nobody else is in this practice round, so ${punishKey} does nothing here.`}</p>}
      </div>
      <div className="actions">
        <Button kind="primary" onClick={() => setPlaying(true)}>
          Start the practice round
        </Button>
      </div>
    </Page>
  );
}
