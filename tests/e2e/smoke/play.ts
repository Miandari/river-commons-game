// `--play`: two scripted participants go through the local-test study on the target in headless
// Chromium, from the link to the completion code: consent, the question before, the instructions,
// the quiz, the practice round, the waiting room and its ready check, the 30-second game, the
// questions after, and the done screen's button back to Prolific. Requests to any other host are
// answered here, so nothing reaches Prolific. Only for a test deployment, or before a study starts:
// it adds two sessions and a game to the local-test study.
import { chromium, type Browser, type Page } from '@playwright/test';
import { loadStudy } from '@river/shared/node';
import { prolificIds } from '../support/person.js';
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
import { quizKey } from '../support/study.js';
import type { Result, Target } from './checks.js';

/** The study the scripted participants take (config/studies/local-test.yaml: two seats, 30 s). */
export const PLAY_STUDY = 'local-test';

interface Player {
  name: string;
  page: Page;
  /** The screen it was on, for a failure. */
  at: string;
  /** Addresses on other hosts it tried to open (each answered here). */
  external: string[];
  pageErrors: string[];
}

/** Plays the study with two participants. `configDir` holds the same study files as the server. */
export async function play(target: Target, configDir: string): Promise<Result[]> {
  const loaded = loadStudy(PLAY_STUDY, configDir);
  const platform = loaded.study.platform;
  if (platform.kind !== 'prolific') return [{ level: 'fail', name: 'play', detail: `${PLAY_STUDY} is not a Prolific study in ${configDir}` }];
  const code = platform.completion.completed.code;
  const quiz = quizKey(PLAY_STUDY, configDir).right;

  const browser = await chromium.launch({ headless: true });
  try {
    const players = await Promise.all(['A', 'B'].map((name) => newPlayer(browser, name, target)));
    const runs = await Promise.allSettled(
      players.map(async (player) => {
        const step = <T>(at: string, action: () => Promise<T>): Promise<T> => {
          player.at = at;
          return action();
        };
        const query = new URLSearchParams(prolificIds()).toString();
        await step('the link', () => player.page.goto(new URL(`/s/${PLAY_STUDY}?${query}`, target.base).href));
        await step('consent', () => agreeToConsent(player.page));
        await step('the question before', () => answerBefore(player.page));
        await step('the instructions', () => readInstructions(player.page));
        await step('the quiz', () => answerQuiz(player.page, quiz));
        await step('the practice round', () => practise(player.page));
        await step('the waiting room', () => pressStart(player.page, 120_000));
        const letter = await step('joining the game', () => joinedGame(player.page));
        await step('the game', () => playToTheEnd(player.page));
        await step('the questions after', () => answerAfter(player.page, 'Smoke test.'));
        await step('the done screen', () => expectHeading(player.page, 'Thank you'));
        const shown = await shownCode(player.page);
        const redirect = await step('the button back to Prolific', () => followDoneButton(player.page, 'Back to Prolific', 'app.prolific.com'));
        const sent = redirect.searchParams.get('cc');
        if (shown !== code || sent !== code) throw new Error(`the done screen showed ${shown} and sent ${sent} to Prolific; ${code} was expected`);
        return letter;
      }),
    );
    const results: Result[] = runs.map((run, i) => {
      const player = players[i]!;
      if (run.status === 'fulfilled') return { level: 'ok', name: `play ${player.name}`, detail: `played as ${run.value} and finished with code ${code}, sent back to Prolific` };
      const reason = run.reason instanceof Error ? run.reason.message : String(run.reason);
      return { level: 'fail', name: `play ${player.name}`, detail: `stopped at ${player.at}: ${reason.split('\n').find((line) => line.trim()) ?? reason}` };
    });
    for (const player of players) {
      if (player.pageErrors.length) results.push({ level: 'fail', name: `play ${player.name}`, detail: `errors in the page: ${player.pageErrors.join('; ')}` });
      const elsewhere = player.external.filter((url) => new URL(url).hostname !== 'app.prolific.com');
      if (elsewhere.length) results.push({ level: 'warn', name: `play ${player.name}`, detail: `the page tried to load from other hosts: ${elsewhere.join(' ')}` });
    }
    return results;
  } finally {
    await browser.close();
  }
}

async function newPlayer(browser: Browser, name: string, target: Target): Promise<Player> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce', ignoreHTTPSErrors: target.insecure });
  const page = await context.newPage();
  const player: Player = { name, page, at: 'the start', external: [], pageErrors: [] };
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.host === target.base.host) return route.continue();
    player.external.push(url.href);
    return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Stand-in</title><p>Stand-in for an outside page.</p>' });
  });
  page.on('pageerror', (error) => player.pageErrors.push(error.message));
  return player;
}
