// The researcher pages (SPEC 11, Admin pages), checked like the flow screens at 1280 x 800,
// 1920 x 1080 and 200% zoom, light and dark: sign in with the keyboard, the overview with a game
// running, the live game with its spectator field, the ended game, and the sessions. Two
// participants play a short game meanwhile so every page has something to show.
import { expect, test } from '@playwright/test';
import { auditScreen, Findings } from './lib/audit.js';
import { Capture, GAME_VARIANTS } from './lib/capture.js';
import { ADMIN_TOKEN, admin, BASE, outDir, prolificLink } from './lib/env.js';
import { noteTitle } from './lib/flow.js';
import { tabTo, walkTabs } from './lib/keyboard.js';
import { newPerson, partner } from './lib/people.js';

// Two rounds of 50 s: time enough to check the overview and the live game while it runs.
const STUDY = 'a11y-look';

interface Overview {
  games: Array<{ gameId: string }>;
}
interface Sessions {
  sessions: Array<{ id: string; studyId: string; gameId: string | null; outcome: string | null }>;
}

test('the researcher pages at every size, light and dark, with the keyboard', async ({ browser }, testInfo) => {
  test.setTimeout(420_000);
  const findings = new Findings('admin', outDir('admin'));
  const a = await newPerson(browser);
  const b = await newPerson(browser);
  const r = await newPerson(browser);
  const page = r.page;
  const cap = await Capture.open(page);
  const players = Promise.all([
    partner(a.page, prolificLink(STUDY), { studyId: STUDY, play: true }),
    partner(b.page, prolificLink(STUDY), { studyId: STUDY, play: true }),
  ]);
  players.catch(() => undefined);
  const check = async (screen: string, walk = true) => {
    await auditScreen(cap, findings, screen, { variants: GAME_VARIANTS });
    await noteTitle(page, findings, screen);
    if (walk) await walkTabs(page, cap, findings, screen, { limit: 80 });
  };

  // Sign in: one wrong token, then the right one, with the keyboard.
  await page.goto(`${BASE}/admin`);
  await page.getByRole('heading', { name: 'Researcher pages' }).waitFor();
  await check('admin-signin');
  await tabTo(page, 'Admin token');
  await page.keyboard.type('not-the-token-at-all');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toContainText('did not accept');
  await check('admin-signin-error', false);
  await page.getByLabel('Admin token').fill('');
  await tabTo(page, 'Admin token');
  await page.keyboard.type(ADMIN_TOKEN);
  await page.keyboard.press('Enter');

  // The overview and the live game with its spectator view, while the game runs.
  await expect.poll(async () => ((await admin('GET', '/overview')) as Overview).games.length, { timeout: 180_000 }).toBeGreaterThan(0);
  const gameId = ((await admin('GET', '/overview')) as Overview).games[0]!.gameId;
  await page.goto(`${BASE}/admin`);
  await page.waitForTimeout(1500);
  await check('admin-overview');
  await page.goto(`${BASE}/admin/games/${encodeURIComponent(gameId)}`);
  await page.waitForTimeout(2000);
  await check('admin-game-live');
  // The check ends back at 1280 x 800 after 1920 and 200%: the spectator field must have shrunk with its column.
  const fit = await page.evaluate(() => {
    const cell = document.querySelector('.admin-watch-field')?.getBoundingClientRect();
    const canvas = document.querySelector('.admin-watch-field canvas')?.getBoundingClientRect();
    return cell && canvas ? { cell: Math.round(cell.width), canvas: Math.round(canvas.width) } : null;
  });
  if (fit && fit.canvas > fit.cell + 1) {
    findings.add({
      screen: 'admin-game-live',
      variant: 'w1280-light',
      check: 'layout',
      level: 'fail',
      detail: `after the window narrows (1920 to 1280 px) the spectator field stays ${fit.canvas} px wide in a ${fit.cell} px column and covers "Players now"; a reload fixes it`,
    });
  }

  await players;
  await page.goto(`${BASE}/admin/games/${encodeURIComponent(gameId)}`);
  await page.waitForTimeout(1500);
  await check('admin-game-ended');
  await page.goto(`${BASE}/admin/games`);
  await page.waitForTimeout(1000);
  await check('admin-games');
  await page.goto(`${BASE}/admin/sessions`);
  await page.waitForTimeout(1000);
  await check('admin-sessions');
  const session = ((await admin('GET', '/sessions')) as Sessions).sessions.find((s) => s.gameId === gameId)!;
  await page.goto(`${BASE}/admin/sessions/${encodeURIComponent(session.id)}`);
  await page.waitForTimeout(1000);
  await check('admin-session');

  // The participant word rules are for participants; on researcher pages, condition names may name what is studied.
  for (const f of findings.all) if (f.check === 'words' && /loaded word/.test(f.detail)) f.level = 'advice';
  for (const e of r.errors) findings.add({ screen: 'console', variant: '', check: 'look', level: 'advice', detail: e });
  findings.finish(testInfo);
  await cap.detach();
  for (const p of [a, b, r]) await p.context.close();
});
