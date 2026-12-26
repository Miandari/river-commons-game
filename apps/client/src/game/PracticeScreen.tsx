// The practice round: the condition's rules on its map, run by the engine in the browser, with the
// practice bots, the same field, keys and HUD as the game. Nothing goes to the server until onDone.
import type { PracticeSummary } from '@river/shared';
import type { PracticeScreenProps } from '../field/index.js';
import { useScreenTitle } from '../ui/Page.js';
import { Card } from './hud/Overlays.js';
import { LocalPlayView } from './LocalPlayView.js';
import './game.css';

const TITLE = 'Practice round';

export function PracticeScreen({ config, onDone, growthNote = false, playLabels = false }: PracticeScreenProps) {
  const practice = config.practice;
  if (!practice) return <NoPractice onDone={onDone} />;
  return (
    <LocalPlayView
      settings={practice.settings}
      map={config.condition.map}
      seats={practice.seats}
      audio={config.audio.enabled}
      title={TITLE}
      resultTitle="The practice round is over"
      endLabel="End practice"
      footer="This is a practice round. Nothing you do here counts."
      onDone={onDone}
      growthNote={growthNote}
      playLabels={playLabels}
    />
  );
}

function NoPractice({ onDone }: Pick<PracticeScreenProps, 'onDone'>) {
  useScreenTitle(TITLE);
  return (
    <main className="rc-game">
      <h1 className="rc-sr">{TITLE}</h1>
      <Card title="There is no practice round in this study">
        <button type="button" className="rc-button rc-button-filled" onClick={() => onDone(NO_PRACTICE)} autoFocus>
          Continue
        </button>
      </Card>
    </main>
  );
}

const NO_PRACTICE: PracticeSummary = { secondsPlayed: 0, score: 0, eaten: 0, cleaned: 0, out: false, presses: 0, endedEarly: true };
