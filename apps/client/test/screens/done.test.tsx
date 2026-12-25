// The done screen: title, every line, the code large with a copy button, the platform button.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Finish } from '@river/shared';
import { FIXTURES, fixtureConfig } from '../../dev/screens-fixtures.js';
import { DoneScreen } from '../../src/screens/DoneScreen.js';
import type { StepSession } from '../../src/screens/types.js';

function done(finish: Finish, study: keyof typeof FIXTURES = 'pilot-prolific') {
  const session = { sessionId: 's-1', config: fixtureConfig(study), step: 'done', finish } as StepSession<'done'>;
  return render(<DoneScreen session={session} />);
}

describe('the done screen', () => {
  const completed = FIXTURES['pilot-prolific'].finishes.completed;

  it('shows the title, the lines, the code and the button back to the platform', () => {
    done(completed);
    expect(screen.getByRole('heading', { level: 1, name: 'Thank you' })).toBeTruthy();
    // The code is in its own box, so the sentence spelling it out is left out.
    for (const line of completed.lines) {
      if (line.includes('C1RIVER')) expect(screen.queryByText(line)).toBeNull();
      else expect(screen.getByText(line)).toBeTruthy();
    }
    expect(screen.getByText('C1RIVER', { selector: '.code' })).toBeTruthy();
    expect(screen.getAllByText(/C1RIVER/)).toHaveLength(1);
    const link = screen.getByRole('link', { name: 'Back to Prolific' });
    expect(link.getAttribute('href')).toBe('https://app.prolific.com/submissions/complete?cc=C1RIVER');
    expect(screen.getByRole('group', { name: 'Progress' }).querySelector('[aria-current="step"]')?.textContent).toBe('Done');
  });

  it('copies the code and says so', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    done(completed);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Copy code' })));
    expect(writeText).toHaveBeenCalledWith('C1RIVER');
    expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy();
    expect(screen.getByText('The code is copied.')).toBeTruthy();
  });

  it('selects the code and says so when it cannot be copied', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('denied')) }, configurable: true });
    done(completed);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Copy code' })));
    expect(screen.getByText('The code could not be copied. It is selected, so you can copy it yourself.')).toBeTruthy();
    expect(window.getSelection()?.toString()).toBe('C1RIVER');
  });

  it('shows the SONA button without a code', () => {
    const finish = FIXTURES['pilot-sona'].finishes.no_group;
    done(finish, 'pilot-sona');
    expect(screen.getByRole('heading', { name: 'No group this time' })).toBeTruthy();
    expect(screen.queryByText('Completion code')).toBeNull();
    expect(screen.getByRole('link', { name: 'Back to SONA' }).getAttribute('href')).toContain('survey_code=48213');
  });

  it('has no button in a lab, only what to do next', () => {
    done(FIXTURES.lab.finishes.completed, 'lab');
    expect(screen.getByText('Please let the researcher know that you have finished.')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says why there was no group in the server’s words, on any device', () => {
    const { noGroup } = FIXTURES['pilot-prolific'];
    const { unmount } = done(noGroup.left);
    expect(screen.getByRole('heading', { level: 1, name: 'You left the waiting room' })).toBeTruthy();
    expect(screen.getByText('You chose to leave the waiting room, so the study ends here.')).toBeTruthy();
    expect(screen.getByText('You are paid for the time you waited.')).toBeTruthy();
    expect(screen.queryByText(/Not enough players/)).toBeNull();
    unmount();
    // Nothing kept in this browser changes what the screen says.
    localStorage.setItem('river:left:s-1', '1');
    done(noGroup.timed_out);
    expect(screen.getByRole('heading', { level: 1, name: 'No group this time' })).toBeTruthy();
    expect(screen.getByText('Not enough players joined in time, so the game could not start.')).toBeTruthy();
    expect(screen.queryByText(/chose to leave/)).toBeNull();
  });

  it('says plainly why the study ended for every outcome', () => {
    for (const finish of Object.values(FIXTURES['pilot-prolific'].finishes)) {
      const { unmount } = done(finish);
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(finish.title);
      expect(screen.getByText(finish.lines[0]!)).toBeTruthy();
      unmount();
    }
  });
});
