import { describe, expect, it } from 'vitest';
import { finishFor, OUTCOMES, waitedNote, type AfterContext } from '../src/index.js';
import { loadStudy } from '../src/node.js';
import { PID, study } from './helpers.js';

const ids = { participantId: PID, extra: {} };
const after: AfterContext = { participant_id: PID, player_id: 'g7-p2', game_id: 'g7', condition: 'starvation-2024', session_id: 's-1' };

describe('the done screen', () => {
  it('gives every outcome a title, plain words and a way on, on every platform', () => {
    for (const id of ['pilot-prolific', 'pilot-sona', 'lab', 'local-test']) {
      const s = loadStudy(id).study;
      for (const outcome of OUTCOMES) {
        const done = finishFor(s, outcome, { participantId: '12345', extra: {} }, after);
        expect(done.title.length, `${id} ${outcome}`).toBeGreaterThan(0);
        expect(done.lines.length, `${id} ${outcome}`).toBeGreaterThanOrEqual(2);
        for (const line of [done.title, ...done.lines]) expect(line).not.toMatch(/[—!]/);
        expect(done.redirect === null, `${id} ${outcome}`).toBe(done.button === null);
      }
    }
  });

  it('shows the Prolific code for the outcome and sends it back', () => {
    const s = loadStudy('pilot-prolific').study;
    expect(finishFor(s, 'completed', ids, after)).toEqual({
      outcome: 'completed',
      shownAs: 'completed',
      reason: null,
      title: 'Thank you',
      lines: ['You have finished the study.', 'Your completion code is C1RIVER.', 'The button takes you back to Prolific and sends the code for you.'],
      code: 'C1RIVER',
      redirect: 'https://app.prolific.com/submissions/complete?cc=C1RIVER',
      button: 'Back to Prolific',
    });
    expect(finishFor(s, 'no_group', ids, after, 'timed_out')).toMatchObject({
      code: 'C2NOGRP',
      reason: 'timed_out',
      title: 'No group this time',
      lines: ['Not enough players joined in time, so the game could not start.', 'You are paid for the time you waited.', 'Your completion code is C2NOGRP.', expect.any(String)],
    });
  });

  it('says why a no_group session ended, with the pay note after the wait', () => {
    const s = loadStudy('pilot-prolific').study;
    expect(finishFor(s, 'no_group', ids, after, 'left')).toMatchObject({
      outcome: 'no_group',
      reason: 'left',
      title: 'You left the waiting room',
      code: 'C2NOGRP',
      lines: ['You chose to leave the waiting room, so the study ends here.', 'You are paid for the time you waited.', 'Your completion code is C2NOGRP.', expect.any(String)],
    });
    expect(finishFor(s, 'no_group', ids, after, 'released').lines.slice(0, 2)).toEqual([
      'The waiting room closed before a group could form.',
      'You are paid for the time you waited.',
    ]);
    // A session saved before the reason was recorded reads as timed out.
    expect(finishFor(s, 'no_group', ids, after)).toMatchObject({ reason: null, lines: expect.arrayContaining(['Not enough players joined in time, so the game could not start.']) });
    // The reason belongs to no_group only.
    expect(finishFor(s, 'completed', ids, after, 'left')).toMatchObject({ reason: null, title: 'Thank you' });
    // No pay note, no line for it.
    expect(finishFor(study({ pay: { waitingNote: '' } }), 'no_group', ids, after, 'left').lines[1]).not.toMatch(/paid/);
  });

  it('puts the pay note for waiting in the past tense where it fits', () => {
    expect(waitedNote('You are paid for the time you wait.')).toBe('You are paid for the time you waited.');
    expect(waitedNote('If you wait the full time, you get £1.')).toBe('If you waited the full time, you get £1.');
    expect(waitedNote('Waiting is paid at £8 an hour.')).toBe('Waiting is paid at £8 an hour.');
    expect(waitedNote('You are paid for the time you waited.')).toBe('You are paid for the time you waited.');
  });

  it('shows device and interrupted sessions with the outcome the study chose', () => {
    const s = loadStudy('pilot-prolific').study;
    expect(finishFor(s, 'interrupted', ids, after)).toMatchObject({ shownAs: 'completed', code: 'C1RIVER', title: 'The game had to stop' });
    expect(finishFor(s, 'device', ids, after)).toMatchObject({
      shownAs: 'declined',
      code: 'C5DECL',
      lines: ['This study needs a computer with a keyboard and a window at least 900 pixels wide.', expect.any(String), expect.any(String)],
    });
    const other = study({ onDevice: 'no_group', onInterrupted: 'dropped' });
    expect(finishFor(other, 'device', ids, after).code).toBe('NOGRP1');
    expect(finishFor(other, 'interrupted', ids, after).code).toBe('DROP1');
  });

  it('goes on to the after link for completed sessions, which gets the code to pass on', () => {
    const s = study({ after: { redirect: 'https://survey.example.org/s?pid={participant_id}&player={player_id}&cond={condition}&cc={code}' } });
    expect(finishFor(s, 'completed', ids, after)).toEqual({
      outcome: 'completed',
      shownAs: 'completed',
      reason: null,
      title: 'Thank you',
      lines: ['You have finished this part of the study.', 'One more short part follows on another page.'],
      code: null,
      redirect: `https://survey.example.org/s?pid=${PID}&player=g7-p2&cond=starvation-2024&cc=DONE1`,
      button: 'Continue',
    });
    expect(finishFor(s, 'no_group', ids, after).redirect).toBe('https://app.prolific.com/submissions/complete?cc=NOGRP1');
  });

  it('sends nobody anywhere from the lab', () => {
    const done = finishFor(loadStudy('lab').study, 'completed', { participantId: 'L-1', extra: {} }, after);
    expect(done).toMatchObject({ code: null, redirect: null, button: null });
    expect(done.lines).toEqual(['You have finished the study.', 'Please let the researcher know that you have finished.']);
  });
});
