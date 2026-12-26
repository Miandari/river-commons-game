// The play site's screens (docs/PLAY.md section 1), checked like the study's: every size (360 px,
// 1280, 1920, 200% zoom), light and dark, reduced motion; layout, contrast, structure, the words and
// the tab title; the Tab order walked both ways on the main screens, and the way to a game with
// computer players done with the keyboard alone. The play site runs beside the research server
// (playwright.config.ts). A few answers that need a full site or a restart (busy, being updated)
// are given by the test in the server's words, so their screens can be looked at; the flows suite
// (tests/e2e/play) reaches them for real.
import { expect, test, type Browser, type Page, type TestInfo } from '@playwright/test';
import { auditScreen, Findings } from './lib/audit.js';
import { Capture, FLOW_VARIANTS, GAME_VARIANTS, type Variant } from './lib/capture.js';
import { admin, outDir, PLAY_BASE } from './lib/env.js';
import { noteTitle } from './lib/flow.js';
import { active, focusAfter, tabTo, walkTabs } from './lib/keyboard.js';
import { peekLiveEvents, recordLiveRegions, takeLiveEvents } from './lib/live.js';
import { newPerson, waitForH1, type Person } from './lib/people.js';

const byId = (ids: string[]) => FLOW_VARIANTS.filter((v) => ids.includes(v.id));
/** For the screens that are variations of one already checked in full. */
const FEW = byId(['w360-light', 'w1280-dark', 'zoom200-light']);
const GAME_FEW = GAME_VARIANTS.filter((v) => v.id === 'w1280-light' || v.id === 'w1280-dark' || v.id === 'zoom200-light');
/** The play file's name (the test play file keeps the default); the studies keep "The orchard game". */
const SITE = 'Clean Up';
/** The credit line on the first page and the phone page (the test play file keeps the default). */
const CREDIT = 'Clean Up was first made at DeepMind to study cooperation between AI agents. This version is for people, and its code is open.';
/** The play site's growth cue while the river holds too much trash (docs/PLAY.md section 1). */
const GROWTH_CUE = 'The oranges have stopped growing. The river holds more than 5 pieces of trash.';
/** A laptop window of 1280 by 720: Ready's Start must be in it without scrolling. */
const W1280X720: Variant = { id: 'w1280x720-light', width: 1280, height: 720, dpr: 1, scheme: 'light' };

async function setUp(browser: Browser, name: string, options: Parameters<typeof newPerson>[1] = {}) {
  const findings = new Findings(name, outDir(name));
  const person = await newPerson(browser, options);
  await recordLiveRegions(person.context);
  const cap = await Capture.open(person.page);
  /** Checks the screen as it is now; walks the Tab order unless `walk` is false. */
  const check = async (screen: string, variants: readonly Variant[] = FLOW_VARIANTS, walk = true, field = false) => {
    await auditScreen(cap, findings, screen, { variants, field });
    await noteTitle(person.page, findings, screen);
    if (walk) await walkTabs(person.page, cap, findings, screen);
  };
  const wrapUp = async (testInfo: TestInfo, ...others: Person[]) => {
    const events = await takeLiveEvents(person.page).catch(() => []);
    for (const e of events.filter((x) => x.kind === 'inserted' && x.role !== 'alert')) {
      findings.add({ screen: name, variant: '', check: 'live', level: 'advice', detail: `a status region was added with its words already in it, so it may not be read out: "${e.text.slice(0, 100)}"` });
    }
    for (const e of [person, ...others].flatMap((p) => p.errors).filter((e) => !/Failed to load resource/.test(e))) findings.add({ screen: name, variant: '', check: 'look', level: 'advice', detail: e });
    // Every title follows its screen: "<heading>: Clean Up"; a heading that starts with the name (the
    // first page, the phone page) is the title alone.
    const plain = (text: string) => text.replace(/\s+/g, ' ').trim();
    for (const t of findings.titles) {
      const want = plain(t.h1).startsWith(SITE) ? plain(t.h1) : `${plain(t.h1)}: ${SITE}`;
      if (t.h1 && plain(t.title) !== want) findings.add({ screen: t.screen, variant: '', check: 'title', level: 'fail', detail: `the tab title is "${t.title}", expected "${want}"` });
    }
    findings.finish(testInfo);
    await cap.detach();
    for (const p of [person, ...others]) await p.context.close();
  };
  /** After a key press that changes the screen, focus must be on something (the new heading). */
  const landed = async (screen: string) => {
    const stop = await focusAfter(person.page, 2500);
    if (!stop) findings.add({ screen, variant: cap.variant.id, check: 'focus', level: 'fail', detail: 'focus is lost after the key press (it is on the page itself)' });
    else if (stop.tag !== 'h1') findings.add({ screen, variant: cap.variant.id, check: 'focus', level: 'advice', detail: `after the key press focus is on ${stop.role} "${stop.name}", not the new heading` });
  };
  return { findings, person, cap, check, wrapUp, landed, page: person.page };
}

const click = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();

/** A new visitor in the lobby of `code`, by the invite link, with a name. */
async function joiner(browser: Browser, code: string, name?: string): Promise<Person> {
  const p = await newPerson(browser);
  await p.page.goto(`${PLAY_BASE}/j/${code}`);
  await waitForH1(p.page, 'Join a group');
  if (name) await p.page.getByLabel('Your name').fill(name);
  await click(p.page, 'Join the group');
  await waitForH1(p.page, /^(Waiting for friends|Everyone is here|A game is under way)$/);
  return p;
}

async function createLobby(page: Page, size: string, fill: boolean): Promise<string> {
  await page.goto(`${PLAY_BASE}/`);
  await waitForH1(page, SITE);
  await click(page, 'Play with friends');
  await waitForH1(page, 'Play with friends');
  await page.getByRole('group', { name: 'Players' }).getByRole('radio', { name: size, exact: true }).check();
  if (!fill) await page.getByRole('radio', { name: /^Leave them empty/ }).check();
  await click(page, 'Make the group');
  await waitForH1(page, /^(Waiting for friends|Everyone is here)$/);
  return ((await page.locator('.play-link').textContent()) ?? '').trim().split('/j/')[1]!;
}

/** Answers the next call to `path` the way the server would when it refuses one (play_busy, play_closed). */
async function refuseOnce(page: Page, path: string, status: number, body: Record<string, unknown>): Promise<void> {
  await page.route(`**${path}`, (route) => route.fulfill({ status, contentType: 'application/json', headers: { 'retry-after': '60' }, body: JSON.stringify(body) }), { times: 1 });
}

/** Ready at 1280 by 720, from the top of the page: Start the game is whole in the window without scrolling. */
async function startFits(page: Page, cap: Capture, findings: Findings, screen: string): Promise<void> {
  const back = cap.variant;
  await cap.setVariant(W1280X720);
  try {
    await page.evaluate(() => window.scrollTo(0, 0));
    const box = await page.getByRole('button', { name: 'Start the game', exact: true }).evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, window: innerHeight, scrolled: scrollY };
    });
    if (box.scrolled !== 0 || box.top < 0 || box.bottom > box.window) {
      findings.add({ screen, variant: W1280X720.id, check: 'layout', level: 'fail', detail: `Start the game is at ${Math.round(box.top)} to ${Math.round(box.bottom)} px, not whole in the ${box.window} px window without scrolling` });
    }
  } finally {
    await cap.setVariant(back);
  }
}

test('play: the first page, how to play, Ready with its choice, a game and its result, with the keyboard', async ({ browser }, testInfo) => {
  test.setTimeout(900_000);
  const { findings, cap, check, wrapUp, landed, page } = await setUp(browser, 'play-solo');
  await page.goto(`${PLAY_BASE}/`);
  await waitForH1(page, SITE);
  // The credit, one quiet line whose link is a part of the sentence, and the notice's link.
  await expect(page.locator('main p.play-credit')).toHaveText(CREDIT);
  await expect(page.locator('main p.play-credit').getByRole('link', { name: 'its code is open', exact: true })).toHaveAttribute('href', 'https://github.com/Miandari/river-commons-game');
  await expect(page.getByRole('link', { name: 'About this project', exact: true })).toHaveAttribute('href', 'https://miandari.dev/#clean-up-game');
  await check('play-landing');

  // To a game with the keyboard alone.
  await tabTo(page, 'Play with computer players');
  await page.keyboard.press('Enter');
  await expect(page.locator('.page-count')).toHaveText(/^Page 1 of \d+$/);
  await landed('play-pages-1');
  await check('play-pages-1');
  await tabTo(page, 'Next');
  await page.keyboard.press('Enter');
  await expect(page.locator('.page-count')).toHaveText(/^Page 2 of \d+$/);
  await landed('play-pages-2');
  for (let i = 2; i < 12 && !(await page.locator('.rc-demo-field').count()); i++) {
    await click(page, 'Next');
    await expect(page.locator('.page-count')).toHaveText(new RegExp(`^Page ${i + 1} of`));
  }
  await check('play-pages-demo', FEW, false);
  await tabTo(page, 'Skip the rest');
  await page.keyboard.press('Enter');
  await waitForH1(page, 'Ready to play');
  await landed('play-ready');
  await check('play-ready');
  await startFits(page, cap, findings, 'play-ready');

  // The choice is on Ready: two radio groups by name, the arrow keys move within each, and the
  // chosen one's description changes in its one place, said with the radio.
  const groups = page.getByRole('group', { name: 'Computer players', exact: true });
  const rules = page.getByRole('group', { name: 'Rules', exact: true });
  await expect(groups.getByRole('radio')).toHaveCount(6);
  await expect(rules.getByRole('radio')).toHaveCount(2);
  const aboutGroup = groups.locator('.play-option-about p');
  const placeBefore = await aboutGroup.boundingBox();
  await tabTo(page, 'People-like', { role: 'radio' });
  await page.keyboard.press('ArrowDown');
  const chosen = await active(page);
  if (!chosen || chosen.name !== 'Only eaters') findings.add({ screen: 'play-ready', variant: '', check: 'keyboard', level: 'fail', detail: `ArrowDown in the group goes to "${chosen?.name}", not the next group` });
  await expect(groups.getByRole('radio', { name: 'Only eaters', exact: true })).toBeChecked();
  await expect(aboutGroup).toHaveText('They only eat oranges. The oranges soon stop growing unless you take out trash.');
  await expect(groups.getByRole('radio', { name: 'Only eaters', exact: true })).toHaveAccessibleDescription('They only eat oranges. The oranges soon stop growing unless you take out trash.');
  const placeAfter = await aboutGroup.boundingBox();
  if (placeBefore && placeAfter && Math.abs(placeBefore.y - placeAfter.y) > 0.5) findings.add({ screen: 'play-ready', variant: '', check: 'layout', level: 'fail', detail: `the description moved from y ${placeBefore.y} to ${placeAfter.y} when the choice changed` });
  await check('play-ready-eaters', FEW, false);
  // The rules: With health, then back to Points for this game.
  await tabTo(page, 'Points', { role: 'radio' });
  await page.keyboard.press('ArrowDown');
  await expect(rules.getByRole('radio', { name: 'With health', exact: true })).toBeChecked();
  await expect(page.locator('.play-ready-length p')).toHaveText(/^The game lasts up to 1\sminute\. It ends early if everyone runs out of health\. /);
  await check('play-ready-health', FEW, false);
  await startFits(page, cap, findings, 'play-ready-health');
  await page.keyboard.press('ArrowUp');
  await expect(rules.getByRole('radio', { name: 'Points', exact: true })).toBeChecked();

  await tabTo(page, 'Start the game');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.rc-game .rc-hud', { timeout: 60_000 });
  await page.waitForFunction(() => !document.querySelector('.rc-count'), null, { timeout: 30_000 });
  await page.keyboard.press('ArrowUp');
  await auditScreen(cap, findings, 'play-game', { variants: GAME_FEW, field: true });
  await noteTitle(page, findings, 'play-game');
  const leave = page.locator('.rc-hud').getByRole('button', { name: 'Leave the game' });
  await expect(leave, 'the bar has Leave the game').toBeVisible();
  const end = page.locator('.rc-card').getByRole('button', { name: 'See what each player did' });
  await end.waitFor({ timeout: 90_000 });
  await auditScreen(cap, findings, 'play-game-end', { variants: GAME_FEW, field: true });
  await end.focus();
  await page.keyboard.press('Enter');
  await waitForH1(page, /^You ate /, 30_000);
  await landed('play-result');
  await check('play-result');

  // Play again, then Leave the game during it: the result of a game left early.
  await tabTo(page, 'Play again');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.rc-game .rc-hud', { timeout: 60_000 });
  await page.waitForFunction(() => !document.querySelector('.rc-count'), null, { timeout: 30_000 });
  await page.waitForTimeout(1500);
  await leave.click();
  await waitForH1(page, /^You ate /, 30_000);
  await expect(page.getByText(/^You left the game after/)).toBeVisible();
  await check('play-result-left', FEW, false);
  await wrapUp(testInfo);
});

test('play: with friends, Create, the join page, the lobby as creator and member, and the result', async ({ browser }, testInfo) => {
  test.setTimeout(900_000);
  const { findings, check, wrapUp, page } = await setUp(browser, 'play-friends');
  await page.goto(`${PLAY_BASE}/`);
  await waitForH1(page, SITE);
  await click(page, 'Play with friends');
  await waitForH1(page, 'Play with friends');
  await check('play-create');
  await page.getByRole('group', { name: 'Players' }).getByRole('radio', { name: '3', exact: true }).check();
  await click(page, 'Make the group');
  await waitForH1(page, 'Waiting for friends');
  const code = ((await page.locator('.play-link').textContent()) ?? '').trim().split('/j/')[1]!;
  await check('play-lobby-creator');

  // The invite link's page, with a name that breaks the rule, then the member's lobby.
  const member = await setUp(browser, 'play-friends-member');
  await member.page.goto(`${PLAY_BASE}/j/${code}`);
  await waitForH1(member.page, 'Join a group');
  await expect(member.page.getByText(/^You have the code of a group: [2-9FKMRTWY]{4} [2-9FKMRTWY]{4}\.$/)).toBeVisible();
  await member.check('play-join');
  await member.page.getByLabel('Your name').fill('<Sam>');
  await click(member.page, 'Join the group');
  await expect(member.page.getByRole('alert')).toHaveText('A name can have only letters, numbers, spaces, apostrophes, hyphens and full stops, up to 16 characters.');
  const focus = await active(member.page);
  if (focus?.name !== 'Your name') findings.add({ screen: 'play-join-name-problem', variant: '', check: 'focus', level: 'fail', detail: `after a name that breaks the rule, focus is on "${focus?.name}", not the name field` });
  await member.check('play-join-name-problem', FEW, false);
  await member.page.getByLabel('Your name').fill('Samira');
  await click(member.page, 'Join the group');
  await waitForH1(member.page, 'Waiting for friends');
  await member.check('play-lobby-member');
  await tabTo(member.page, 'I am ready');
  await member.page.keyboard.press('Space');
  await expect(member.page.getByRole('button', { name: 'I am ready' })).toHaveAttribute('aria-pressed', 'true');
  await member.check('play-lobby-member-ready', FEW, false);

  // The creator: Samira is ready; the settings form; a Start refused while play is paused.
  await expect(page.getByText('Samira, ready')).toBeVisible();
  await check('play-lobby-creator-ready', FEW, false);
  await page.getByRole('button', { name: 'Change', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Change the settings' })).toBeVisible();
  await check('play-lobby-change', FEW);
  await click(page, 'Keep them as they are');
  await admin('POST', '/studies/play/pause', PLAY_BASE);
  try {
    await click(page, 'Start the game');
    await expect(page.getByRole('alert')).toHaveText('Play is closed for now, so no new game can start. Please come back later.');
    await check('play-lobby-refused', FEW, false);
  } finally {
    await admin('POST', '/studies/play/resume', PLAY_BASE);
  }

  await click(page, 'Start the game');
  await page.waitForSelector('.rc-game .rc-hud', { timeout: 60_000 });
  await member.page.waitForSelector('.rc-game .rc-hud', { timeout: 60_000 });
  await member.page.waitForFunction(() => !document.querySelector('.rc-count'), null, { timeout: 30_000 });
  await member.page.locator('.rc-hud').getByRole('button', { name: 'Leave the game' }).click();
  await waitForH1(member.page, 'A game is under way');
  await expect(member.page.getByText(/ starts the next game when this one is over\.$/)).toBeVisible();
  await member.check('play-lobby-playing', FEW, false);

  const end = page.locator('.rc-card').getByRole('button', { name: 'See the results' });
  await end.waitFor({ timeout: 90_000 });
  await end.click();
  await waitForH1(page, /^You ate /, 30_000);
  await check('play-result-friends');
  await click(page, 'Play again together');
  await waitForH1(page, /^(Waiting for friends|Everyone is here)$/);
  await expect(page.getByRole('heading', { name: 'Last game' })).toBeVisible();
  await check('play-lobby-last-game', FEW, false);

  // The join page of another group, opened in this tab by someone already in a group: it says
  // joining takes them out of theirs. Nothing is sent until Join, so their group is left as it is.
  await member.page.goto(`${PLAY_BASE}/j/K7RW3F9M`);
  await waitForH1(member.page, 'Join a group');
  await expect(member.page.getByText(`Joining takes you out of the group ${code.slice(0, 4)} ${code.slice(4)}.`, { exact: true })).toBeVisible();
  await member.check('play-join-other-group', FEW);
  await expect(page.locator('.play-places').getByText(/Samira, (ready|not ready yet)/), 'the member is still in the group').toBeVisible();
  await member.wrapUp(testInfo);
  await wrapUp(testInfo);
});

test('play: the first page after leaving or being taken out, and each code that does not work', async ({ browser }, testInfo) => {
  test.setTimeout(600_000);
  const { check, wrapUp, page } = await setUp(browser, 'play-landing-lines');
  const maker = await newPerson(browser);
  const code = await createLobby(maker.page, '2', false);
  await page.goto(`${PLAY_BASE}/`);
  await waitForH1(page, SITE);
  const typeCode = async (value: string) => {
    await page.getByRole('textbox', { name: 'Group code', exact: true }).fill(value);
    await click(page, 'Join');
  };
  await typeCode('HELLO');
  await expect(page.getByRole('alert')).toContainText('A code has 8 characters');
  await check('play-landing-bad-code', FEW, false);
  await typeCode('2222 3333');
  await expect(page.getByRole('alert')).toContainText('There is no open group with this code.');
  await check('play-landing-no-lobby', FEW, false);

  // In the group, then leave it: "You left the group ..." with Join it again.
  await typeCode(code);
  await waitForH1(page, 'Everyone is here');
  await click(page, 'Leave this group');
  await waitForH1(page, SITE);
  await expect(page.getByText(/^You left the group /)).toBeVisible();
  await check('play-landing-left');
  // Someone else takes the place: the group is full.
  const other = await joiner(browser, code);
  await typeCode(code);
  await expect(page.getByRole('alert')).toContainText('This group is full.');
  await check('play-landing-full', FEW, false);
  await click(other.page, 'Leave this group');
  await waitForH1(other.page, SITE);
  await other.context.close();

  // Back in with Join it again, then taken out by the person who made the group.
  await click(page, 'Join it again');
  await waitForH1(page, 'Everyone is here');
  await maker.page.getByRole('button', { name: /^Remove / }).click();
  await waitForH1(page, SITE);
  await expect(page.getByText(/took you out of it\./)).toBeVisible();
  await check('play-landing-removed', FEW, false);
  await wrapUp(testInfo, maker);
});

const PHONE = {
  viewport: { width: 360, height: 740 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 3,
  userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
};

test('play: busy, closed, being updated, another tab, a phone and a narrow window', async ({ browser }, testInfo) => {
  test.setTimeout(600_000);
  const { check, wrapUp, landed, page, findings } = await setUp(browser, 'play-states');
  await page.goto(`${PLAY_BASE}/`);
  await waitForH1(page, SITE);
  await click(page, 'Play with computer players');
  await page.locator('.page-count').waitFor();
  await click(page, 'Skip the rest');
  await waitForH1(page, 'Ready to play');

  await refuseOnce(page, '/api/play/solo', 503, { error: 'play_busy', busy: 'site', message: 'Lots of games are running. A new game can start as soon as one ends. This usually takes a few minutes.' });
  await tabTo(page, 'Start the game');
  await page.keyboard.press('Enter');
  await waitForH1(page, 'Lots of games are running');
  await landed('play-busy-site');
  await check('play-busy-site');
  await refuseOnce(page, '/api/play/solo', 503, { error: 'play_busy', busy: 'address', message: 'Many games are running from your network now. A new one can start when one of them ends.' });
  await click(page, 'Try again');
  await waitForH1(page, 'Many games from your network');
  await check('play-busy-address', FEW, false);

  // Paused by the owner (for real), then the site being updated.
  await admin('POST', '/studies/play/pause', PLAY_BASE);
  try {
    await click(page, 'Try again');
    await waitForH1(page, 'Play is closed for now');
    await check('play-closed', FEW);
  } finally {
    await admin('POST', '/studies/play/resume', PLAY_BASE);
  }
  await click(page, 'Try again');
  await waitForH1(page, 'Many games from your network');
  // Every visit is refused while the screen is looked at: it asks again by itself every 30 seconds.
  await page.route('**/api/play/visit', (route) =>
    route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'play_closed', why: 'restarting', message: 'The game is being updated. This page goes on by itself in a few minutes.' }) }),
  );
  await page.reload();
  await waitForH1(page, 'The game is being updated');
  await check('play-restarting', FEW, false);
  await page.unroute('**/api/play/visit');

  // A game in this tab (the busy screen came back with the tab's view; now there is room), then
  // the same site in a second tab.
  await page.reload();
  await waitForH1(page, 'Many games from your network');
  await click(page, 'Try again');
  await page.waitForSelector('.rc-game .rc-hud', { timeout: 60_000 });
  const second = await page.context().newPage();
  const secondCap = await Capture.open(second);
  await second.goto(`${PLAY_BASE}/`);
  await waitForH1(second, 'The game is open in another tab');
  await auditScreen(secondCap, findings, 'play-other-tab', { variants: FLOW_VARIANTS });
  await noteTitle(second, findings, 'play-other-tab');
  await walkTabs(second, secondCap, findings, 'play-other-tab');
  await secondCap.detach();
  await second.close();
  await page.locator('.rc-hud').getByRole('button', { name: 'Leave the game' }).click().catch(() => undefined);

  // A phone: what the game is, and to come back on a computer; with an invite code too.
  const phone = await setUp(browser, 'play-phone', PHONE);
  const phoneVariants = FLOW_VARIANTS.filter((v) => v.id.startsWith('w360')).map((v) => ({ ...v, dpr: 3, mobile: true }));
  await phone.page.goto(`${PLAY_BASE}/`);
  await waitForH1(phone.page, `${SITE} needs a keyboard`);
  // The picture, what the game is, the address written out, and one filled button that passes it on.
  await expect(phone.page.locator('.play-picture canvas')).toBeVisible();
  await expect(phone.page.getByText('Please open this page on a computer.')).toBeVisible();
  await expect(phone.page.locator('.play-phone-link')).toHaveText(`${PLAY_BASE}/`);
  const shares = await phone.page.evaluate(() => typeof navigator.share === 'function');
  await expect(phone.page.locator('main button.button--primary')).toHaveText(shares ? 'Send yourself the link' : 'Copy the link');
  await expect(phone.page.locator('main p.play-credit'), 'the credit, as on the first page').toHaveText(CREDIT);
  await auditScreen(phone.cap, phone.findings, 'play-phone', { variants: phoneVariants, restore: false });
  await noteTitle(phone.page, phone.findings, 'play-phone');
  await phone.page.goto(`${PLAY_BASE}/j/K7RW3F9M`);
  await waitForH1(phone.page, `${SITE} needs a keyboard`);
  await expect(phone.page.getByText('Please open the address below on a computer. Your code is K7RW 3F9M, if you need to type it.')).toBeVisible();
  await auditScreen(phone.cap, phone.findings, 'play-phone-code', { variants: phoneVariants, restore: false });
  await phone.wrapUp(testInfo);

  // A window too narrow to play (200% zoom on a laptop): the pages read, a game asks for room.
  const narrow = await setUp(browser, 'play-narrow', { viewport: { width: 640, height: 400 }, deviceScaleFactor: 2 });
  const zoomed = FLOW_VARIANTS.filter((v) => v.id.startsWith('zoom200'));
  await narrow.cap.setVariant(zoomed[0]!);
  await narrow.page.goto(`${PLAY_BASE}/`);
  await waitForH1(narrow.page, SITE);
  await click(narrow.page, 'Play with computer players');
  await narrow.page.locator('.page-count').waitFor();
  await click(narrow.page, 'Skip the rest');
  await waitForH1(narrow.page, 'Ready to play');
  await click(narrow.page, 'Start the game');
  await waitForH1(narrow.page, 'Please make the window wider');
  await auditScreen(narrow.cap, narrow.findings, 'play-narrow', { variants: zoomed, restore: false });
  await noteTitle(narrow.page, narrow.findings, 'play-narrow');
  await narrow.wrapUp(testInfo);
  await wrapUp(testInfo);
});

test('play: a game with health, its growth note, out of health with See the results now, and its result', async ({ browser }, testInfo) => {
  test.setTimeout(600_000);
  const { cap, findings, check, wrapUp, page } = await setUp(browser, 'play-health');
  await page.goto(`${PLAY_BASE}/`);
  await waitForH1(page, SITE);
  await click(page, 'Play with computer players');
  await page.locator('.page-count').waitFor();
  await click(page, 'Skip the rest');
  await waitForH1(page, 'Ready to play');
  // Chosen on Ready itself; rules not read yet do not force their pages first.
  await page.getByRole('group', { name: 'Computer players', exact: true }).getByRole('radio', { name: 'Only eaters', exact: true }).check();
  await page.getByRole('group', { name: 'Rules', exact: true }).getByRole('radio', { name: 'With health', exact: true }).check();
  await expect(page.locator('.page-count')).toHaveCount(0);
  await check('play-ready-chosen', FEW, false);
  await click(page, 'Start the game');
  await page.waitForSelector('.rc-game .rc-hud', { timeout: 60_000 });
  await page.waitForFunction(() => !document.querySelector('.rc-count'), null, { timeout: 30_000 });

  // The river is full from the start and only eaters play (the a11y play file), so the oranges
  // never grow; the person stands still and runs out of health after 30 seconds.
  const line = page.locator('.rc-banner');
  await expect(line).toHaveText(GROWTH_CUE, { timeout: 20_000 });
  // Said once, politely, in the screen's one live region (not an alert), and not at every state.
  await expect(page.locator('.rc-game p.rc-sr[role="status"][aria-live="polite"]')).toHaveText(GROWTH_CUE);
  await expect(page.locator('.rc-game [role="alert"]')).toHaveCount(0);
  await page.waitForTimeout(2000);
  const said = (await peekLiveEvents(page)).filter((e) => e.text === GROWTH_CUE);
  if (said.length !== 1 || said[0]!.kind !== 'changed' || said[0]!.live !== 'polite') {
    findings.add({ screen: 'play-game-growth-note', variant: '', check: 'live', level: 'fail', detail: `the growth cue should be said once in the polite live region while it shows, not ${JSON.stringify(said)}` });
  }
  await auditScreen(cap, findings, 'play-game-growth-note', { variants: GAME_FEW, field: true });
  await noteTitle(page, findings, 'play-game-growth-note');
  const now = line.getByRole('button', { name: 'See the results now', exact: true });
  await now.waitFor({ timeout: 60_000 });
  await expect(line).toContainText('You ran out of health.');
  await auditScreen(cap, findings, 'play-game-out', { variants: GAME_FEW, field: true });
  await now.click();
  await waitForH1(page, /^You ate /, 30_000);
  await expect(page.getByText(/^You ran out of health and left the game after /)).toBeVisible();
  await expect(page.getByText(/^The oranges stopped growing for about /)).toBeVisible();
  // The eaters may have eaten every orange and run out too by now; the line under the list says the rest.
  const out = await page.getByRole('list', { name: 'Players' }).getByText(/^Ran out of health at /).count();
  expect(out, 'the person ran out of health').toBeGreaterThanOrEqual(1);
  if (out < 4) await expect(page.locator('.play-players-after')).toHaveText('Nobody else ran out of health.');
  await check('play-result-health');
  await wrapUp(testInfo);
});

test('play: a lobby with the longest names in several scripts, at 900 px and at 200% zoom', async ({ browser }, testInfo) => {
  test.setTimeout(600_000);
  const { cap, findings, wrapUp, page } = await setUp(browser, 'play-long-names');
  const code = await createLobby(page, '4', false);
  await page.locator('form.play-your-name').getByLabel('Your name').fill('Maximiliana Rosa');
  await page.locator('form.play-your-name').getByRole('button', { name: 'Save the name' }).click();
  const names = ['عبدالرحمن المحمد', 'अनुष्का श्रीवास्तव', '山田太郎山田太郎山田太郎山田太郎'];
  const others: Person[] = [];
  for (const name of names) others.push(await joiner(browser, code, name));
  await waitForH1(page, 'Everyone is here');
  for (const name of names) await expect(page.locator('.play-places bdi', { hasText: name })).toBeVisible();
  const w900 = (['light', 'dark'] as const).map((scheme): Variant => ({ id: `w900-${scheme}`, width: 900, height: 700, dpr: 1, scheme }));
  await auditScreen(cap, findings, 'play-lobby-long-names', { variants: [...w900, ...FLOW_VARIANTS.filter((v) => v.id.startsWith('zoom200') || v.id === 'w360-light')] });
  await noteTitle(page, findings, 'play-lobby-long-names');
  await wrapUp(testInfo, ...others);
});
