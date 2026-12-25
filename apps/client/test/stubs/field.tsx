// Stand-ins for the field's components (src/field/index.tsx draws with PixiJS, which jsdom cannot).
// Each keeps the contract's props and lets a test act as the real one would.
import type { DemoProps, GameScreenProps, OrchardPictureProps, PracticeScreenProps, SpectatorFieldProps } from '../../src/field/index.js';

export type { SessionAuth } from '../../src/field/index.js';

export function GameScreen({ ticket, onEnd, onNotice, onRefused }: GameScreenProps) {
  return (
    <div data-testid="game">
      <p>{`Game ${ticket.gameId}, seat ${ticket.seat}`}</p>
      <button type="button" onClick={() => onEnd({ reason: 'time', next: 'post' })}>
        End the game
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

export function PracticeScreen({ onDone }: PracticeScreenProps) {
  return (
    <button type="button" onClick={() => onDone(PRACTICE_SUMMARY)}>
      Finish practice
    </button>
  );
}

export function Demo({ scene, playing = true }: DemoProps) {
  return <div data-testid="demo" data-scene={scene.id} data-playing={String(playing)} />;
}

export function OrchardPicture(_props: OrchardPictureProps) {
  return <div data-testid="orchard" />;
}

export function SpectatorField(_props: SpectatorFieldProps) {
  return null;
}

/** The real one starts loading the field's chunk; there is none here. */
export function prefetchField(): Promise<void> {
  return Promise.resolve();
}
