// Longer stretches of a participant's way that several tests share: into a game from a study that
// starts at the waiting step, and from the end of a game to the completion redirect.
import { expect } from '@playwright/test';
import type { Person } from './person.js';
import { answerAfter, expectHeading, expectPlainWords, followDoneButton, joinedGame, pressStart, shownCode } from './screens.js';
import type { E2EServer } from './server.js';

/**
 * Opens the link for each person (the study starts at the waiting step), waits for the ready
 * check, presses Start and waits for the field. Returns each person's letter.
 */
export async function intoGame(server: E2EServer, studyId: string, group: readonly Person[]): Promise<string[]> {
  for (const person of group) await person.open(server, studyId);
  return Promise.all(
    group.map(async (person) => {
      await pressStart(person.page);
      return joinedGame(person.page);
    }),
  );
}

export interface DoneScreen {
  title: string;
  /** Lines that must be on the screen. */
  lines?: string[];
  code: string | null;
  /** The button and the host it goes to; null when there is no button. */
  button: { label: string; host: string } | null;
}

/** Checks the done screen and follows its button. Returns where the button went (or null). */
export async function expectDone(person: Person, done: DoneScreen): Promise<URL | null> {
  const { page } = person;
  await expectHeading(page, done.title, 60_000);
  for (const line of done.lines ?? []) await expect(page.getByText(line, { exact: true })).toBeVisible();
  expect(await shownCode(page)).toBe(done.code);
  await expectPlainWords(page);
  if (!done.button) {
    await expect(page.getByRole('link')).toHaveCount(0);
    return null;
  }
  return followDoneButton(page, done.button.label, done.button.host);
}

/**
 * Stays away (tab closed) for `ms`. The length of an absence is what such a test is about, so this
 * is a real wait and not a stand-in for a condition.
 */
export function stayAway(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The Prolific completion redirect for a code. */
export function prolificDone(code: string): string {
  return `https://app.prolific.com/submissions/complete?cc=${code}`;
}

/** After the result card: the question after the game, then the Prolific done screen and redirect. */
export async function afterGameToProlific(person: Person, code: string, title = 'Thank you'): Promise<void> {
  await answerAfter(person.page);
  const went = await expectDone(person, { title, code, button: { label: 'Back to Prolific', host: 'app.prolific.com' } });
  expect(went?.href).toBe(prolificDone(code));
}
