// Stand-ins for the field's components (src/field/index.tsx draws with PixiJS, which jsdom cannot).
// Each keeps the contract's props and lets a test act as the real one would.
import type { DemoProps, GameScreenProps, OrchardPictureProps, PracticeScreenProps, SpectatorFieldProps } from '../../src/field/index.js';

export type { SessionAuth } from '../../src/field/index.js';

export function GameScreen({ ticket, onEnd, onNotice, onRefused, continueLabel, names, leave, outLeave, growthNote, playLabels, startNote }: GameScreenProps) {
  return (
    <div data-testid="game">
      <p>{`Game ${ticket.gameId}, seat ${ticket.seat}`}</p>
      <p data-testid="play-props">{JSON.stringify({ outLeave, growthNote, playLabels, startNote })}</p>
      {names && <p data-testid="names">{Object.entries(names).map(([seat, name]) => `${seat}: ${name}`).join(', ')}</p>}
      {leave && (
        <button type="button" onClick={leave}>
          Leave the game
        </button>
      )}
      <button type="button" onClick={() => onEnd({ reason: 'time', next: 'post' })}>
        {continueLabel ?? 'End the game'}
      </button>
      <button type="button" onClick={() => onNotice({ kind: 'taken_over' })}>
        Take over
      </button>
      <button type="button" onClick={() => onNotice({ kind: 'interrupted' })}>
        Interrupt
      </button>
      <button type="button" onClick={() => onRefused()}>
        Refuse the join
      </button>
    </div>
  );
}

export const PRACTICE_SUMMARY = { secondsPlayed: 60, score: 4, eaten: 4, cleaned: 2, out: false, presses: 31, endedEarly: false };

export function PracticeScreen({ onDone, growthNote, playLabels }: PracticeScreenProps) {
  return (
    <button type="button" data-testid="practice" data-growth-note={String(growthNote ?? false)} data-play-labels={String(playLabels ?? false)} onClick={() => onDone(PRACTICE_SUMMARY)}>
      Finish practice
    </button>
  );
}

export function Demo({ scene, playing = true, playLabels = false }: DemoProps) {
  return <div data-testid="demo" data-scene={scene.id} data-playing={String(playing)} data-play-labels={String(playLabels)} />;
}

export function OrchardPicture({ players = 0, oranges, trash, playLabels = false }: OrchardPictureProps) {
  return <div data-testid="orchard" data-players={players} data-oranges={oranges ?? 'share'} data-trash={trash ?? 'share'} data-play-labels={String(playLabels)} />;
}

export function SpectatorField(_props: SpectatorFieldProps) {
  return null;
}

/** The real one starts loading the field's chunk; there is none here. */
export function prefetchField(): Promise<void> {
  return Promise.resolve();
}
