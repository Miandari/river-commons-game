// The practice round's introduction: what it is, how long, and in a punishment condition played
// alone, that the key does nothing there (nobody is in reach, so pressing it shows nothing).
import { expandSettings, type SeatSpec } from '@river/engine';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { fixtureConfig } from '../../dev/screens-fixtures.js';
import { PracticeStep } from '../../src/screens/PracticeStep.js';
import type { StepSession } from '../../src/screens/types.js';

vi.mock('../../src/field/index.js', () => import('../stubs/field.js'));

function practiceWith(punishment: { enabled: boolean; key?: string }, seats: SeatSpec[]) {
  const base = fixtureConfig('pilot-prolific');
  const settings = expandSettings({ punishment });
  const config = { ...base, practice: { durationSeconds: 15, settings, seats } };
  const session = { sessionId: 's-1', config, step: 'practice' } as StepSession<'practice'>;
  render(<PracticeStep session={session} submit={vi.fn()} />);
}

const alone: SeatSpec[] = [{ seat: 1, connected: true }];
const withBot: SeatSpec[] = [{ seat: 1, connected: true }, { seat: 2, bot: { policy: 'greedy' } }];

describe('the practice introduction', () => {
  it('says the key does nothing in a punishment condition played alone, naming the key', () => {
    practiceWith({ enabled: true }, alone);
    expect(screen.getByText('Nobody else is in this practice round, so the space bar does nothing here.')).toBeTruthy();
  });

  it('names another key by its letter', () => {
    practiceWith({ enabled: true, key: 'KeyX' }, alone);
    expect(screen.getByText('Nobody else is in this practice round, so the X key does nothing here.')).toBeTruthy();
  });

  it('says nothing of it with a computer player to try it on', () => {
    practiceWith({ enabled: true }, withBot);
    expect(screen.queryByText(/does nothing here/)).toBeNull();
    expect(screen.getByText(/You can try the game with one computer player/)).toBeTruthy();
  });

  it('says nothing of it when the rule is off', () => {
    practiceWith({ enabled: false }, alone);
    expect(screen.queryByText(/does nothing here/)).toBeNull();
  });
});
