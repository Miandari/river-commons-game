// Status lines are put on the page empty and filled right after, because screen readers often do
// not read a live region that arrives with its words already in it.
import { render, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { OpeningScreen } from '../../src/screens/StartScreens.js';
import { LiveText } from '../../src/ui/LiveText.js';

describe('a status line', () => {
  it('is empty when it is first put on the page', () => {
    expect(renderToStaticMarkup(<LiveText className="lead">Opening the study.</LiveText>)).toBe('<p class="lead" role="status"></p>');
    expect(renderToStaticMarkup(<OpeningScreen />)).not.toContain('Opening the study.');
  });

  it('then says its words, and later changes as usual', () => {
    const { rerender } = render(<LiveText>Joining the waiting room</LiveText>);
    expect(screen.getByRole('status').textContent).toBe('Joining the waiting room');
    rerender(<LiveText>2 of 4 players are here</LiveText>);
    expect(screen.getByRole('status').textContent).toBe('2 of 4 players are here');
  });
});
