// SPEC 13: four browsers go through the whole Prolific flow (consent, a question, the instructions,
// the quiz, the practice round, waiting with the ready check, a 25-second game, the questions
// after) and reach the completion redirect with the right code. Then the database rows, and the
// bonus file of an export.
import { join } from 'node:path';
import { csvRecords, csvRows, downloadExport, exportRoot, filesIn } from '../support/admin.js';
import { answersOf, gameOf, playersOf, rowCounts, sessionOf, stepsOf } from '../support/db.js';
import { expect, expectNoPageErrors, test } from '../support/fixtures.js';
import type { Person } from '../support/person.js';
import {
  agreeToConsent,
  answerAfter,
  answerBefore,
  answerQuiz,
  expectHeading,
  followDoneButton,
  joinedGame,
  playToTheEnd,
  practise,
  pressStart,
  readInstructions,
  shownCode,
} from '../support/screens.js';
import type { E2EServer } from '../support/server.js';
import { quizKey } from '../support/study.js';

const STUDY = 'e2e-prolific';

test('four people go through the whole Prolific flow to the completion code', async ({ servers, people }) => {
  const server = await servers.start();
  const quiz = quizKey(STUDY, server.configDir);
  const four = await Promise.all(['A', 'B', 'C', 'D'].map((name) => people.add(name)));

  const letters = await Promise.all(four.map((person) => wholeFlow(server, person, quiz.right)));

  // Every session: completed, seated in the same game, every step recorded.
  const sessions = four.map((p) => sessionOf(server.dataDir, STUDY, p.participantId)!);
  for (const session of sessions) {
    expect(session).toMatchObject({ step: 'done', outcome: 'completed', outcome_reason: null, condition_id: 'e2e-four', quiz_attempts: 1, opens: 1 });
    expect(stepsOf(server.dataDir, session.id).map((s) => `${s.step}:${s.result}`)).toEqual([
      'consent:agreed',
      'pre:answered',
      'instructions:read',
      'quiz:passed',
      'practice:played',
      'waiting:seated',
      'game:completed',
      'post:answered',
      'done:completed',
    ]);
    const answers = Object.fromEntries(answersOf(server.dataDir, session.id).map((a) => [`${a.part}.${a.question_id}`, JSON.parse(a.value_json ?? 'null')]));
    expect(answers).toEqual({ 'pre.ready': 'yes', 'post.easy': 4, 'post.notes': expect.stringMatching(/^Notes from [ABCD]\.$/) });
  }
  const gameId = sessions[0]!.game_id!;
  expect(new Set(sessions.map((s) => s.game_id))).toEqual(new Set([gameId]));
  expect(sessions.map((s) => s.seat).sort()).toEqual([1, 2, 3, 4]);
  for (const s of sessions) expect(s.player_id).toBe(`${gameId}-p${s.seat}`);

  expect(gameOf(server.dataDir, gameId)).toMatchObject({ study_id: STUDY, condition_id: 'e2e-four', status: 'ended', end_reason: 'time', humans: 4, bots: 0 });
  const players = playersOf(server.dataDir, gameId);
  expect(players.map((p) => [p.seat, p.letter, p.is_bot])).toEqual([
    [1, 'A', 0],
    [2, 'B', 0],
    [3, 'C', 0],
    [4, 'D', 0],
  ]);
  // The letter each person saw in the bar is the letter of their seat.
  four.forEach((person, i) => {
    const seat = sessions[i]!.seat!;
    expect(players.find((p) => p.seat === seat)!.letter).toBe(letters[i]);
    expect(players.find((p) => p.seat === seat)!.session_id).toBe(sessions[i]!.id);
  });
  for (const p of players) expect(p.total).not.toBeNull();
  const rows = rowCounts(server.dataDir, gameId);
  expect(rows.events).toBeGreaterThan(30);
  // 10 samples a second for 27 seconds (countdown and play), for four players.
  expect(rows.positions).toBeGreaterThan(4 * 10 * 25);

  // The export: the bonus file has a line for each person who scored, with the SESSION_ID.
  const exported = exportRoot(await downloadExport(server, STUDY, true));
  expect(filesIn(exported)).toEqual(expect.arrayContaining(['private/id_map.csv', 'private/prolific_bonus.csv', 'players.csv', 'sessions.csv']));
  const bonus = csvRows(join(exported, 'private', 'prolific_bonus.csv')).filter((r) => r.length > 1);
  const expected = players
    .filter((p) => (p.total ?? 0) > 0)
    .map((p) => {
      const person = four[sessions.findIndex((s) => s.id === p.session_id)]!;
      return [person.ids.SESSION_ID, ((p.total ?? 0) * 0.01).toFixed(2)];
    });
  // Thirty oranges lie on the field from the start, so somebody scored.
  expect(expected.length).toBeGreaterThan(0);
  expect(bonus.map((r) => [r[0], Number(r[1]).toFixed(2)]).sort()).toEqual(expected.sort());
  // No platform id outside private/.
  const exportedSessions = csvRecords(join(exported, 'sessions.csv'));
  expect(exportedSessions.map((r) => r.outcome)).toEqual(['completed', 'completed', 'completed', 'completed']);
  expect(JSON.stringify(exportedSessions)).not.toContain(four[0]!.participantId);

  expectNoPageErrors(four);
  for (const person of four) expect(person.externalTo('app.prolific.com')).toEqual([`https://app.prolific.com/submissions/complete?cc=E2EDONE`]);
});

/** One person's way from the link to the completion redirect. Returns the letter shown in the game. */
async function wholeFlow(server: E2EServer, person: Person, rightAnswers: Parameters<typeof answerQuiz>[1]): Promise<string> {
  const { page } = person;
  await person.open(server, STUDY);
  await agreeToConsent(page);
  await answerBefore(page);
  await readInstructions(page);
  await answerQuiz(page, rightAnswers);
  await practise(page);
  await pressStart(page, 120_000);
  const letter = await joinedGame(page);
  await playToTheEnd(page);
  await answerAfter(page, `Notes from ${person.name}.`);
  await expectHeading(page, 'Thank you');
  await expect(page.getByText('You have finished the study.')).toBeVisible();
  expect(await shownCode(page)).toBe('E2EDONE');
  const redirect = await followDoneButton(page, 'Back to Prolific', 'app.prolific.com');
  expect(redirect.href).toBe('https://app.prolific.com/submissions/complete?cc=E2EDONE');
  return letter;
}
