// The paused screen: a study paused by the researcher may stay closed for a while, so a Prolific or
// SONA participant is told how to stop waiting; a restarting server is back in minutes.
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ERROR_MESSAGES } from '@river/shared';
import { fixtureConfig } from '../../dev/screens-fixtures.js';
import { PausedScreen } from '../../src/screens/StatusScreens.js';

const prolific = fixtureConfig('pilot-prolific').platform;
const sona = fixtureConfig('pilot-sona').platform;
const lab = fixtureConfig('lab').platform;
const message = ERROR_MESSAGES.study_paused;

describe('the paused screen', () => {
  it('tells a Prolific participant that they may return the study when it is paused', () => {
    render(<PausedScreen message={message} why="paused" platform={prolific} onRetry={() => {}} />);
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.getByText(/which may not be soon/)).toBeTruthy();
    expect(screen.getByText('If you cannot wait, please return the study on Prolific. Nothing has been recorded.')).toBeTruthy();
  });

  it('tells a SONA participant they may come back later', () => {
    render(<PausedScreen message={message} why="paused" platform={sona} onRetry={() => {}} />);
    expect(screen.getByText(/If you cannot wait, you can close this page and open the study again later from SONA\. Nothing has been recorded\./)).toBeTruthy();
  });

  it('offers no way out in a lab, where a researcher is there', () => {
    render(<PausedScreen message={message} why="paused" platform={lab} onRetry={() => {}} />);
    expect(screen.queryByText(/If you cannot wait/)).toBeNull();
  });

  it('says a restart goes on by itself in a few minutes, with no way out', () => {
    render(<PausedScreen message={message} why="restarting" platform={prolific} onRetry={() => {}} />);
    expect(screen.getByText('You can leave this page open. It goes on by itself in a few minutes.')).toBeTruthy();
    expect(screen.queryByText(/return the study/)).toBeNull();
  });

  it('keeps the plain words when the server does not say why', () => {
    render(<PausedScreen message={message} onRetry={() => {}} />);
    expect(screen.getByText('You can leave this page open. It goes on by itself when the study starts again.')).toBeTruthy();
    expect(screen.queryByText(/If you cannot wait/)).toBeNull();
  });
});
