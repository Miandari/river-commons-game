// `--play-site`: the smoke test of a running play site (docs/PLAY.md section 9, docs/DEPLOY.md).
// Read-only, so safe while people play: the health route, the play pages at / and /j/<code> with
// the play file's name in their title, a visit (which never makes a visitor), the link preview tags
// (whole addresses on the site's own host, and the picture they name), the security headers (the
// Content-Security-Policy must name the play site's own address), caching, for https the
// certificate and the redirect from http, a WebSocket, and with the admin token the Play site card. With `--solo` also one scripted game with
// computer players in headless Chromium, left after a few seconds (play games are 3 minutes), and
// with the admin token a check that the play database saved it.
import { chromium, type Page } from '@playwright/test';
import { ADMIN_PATHS, PLAY_PATHS, TAB_HEADER, type AdminGameDetail, type AdminGameList, type AdminOverview, type AdminPlaySite, type VisitResponse } from '@river/shared';
import { admin, asset, certificate, entryScript, fail, get, guarded, health, json, ok, redirectsToHttps, securityHeaders, snippet, text, warn, websocket, type Result, type Target } from './checks.js';
import { header, NetworkError, request } from './probe.js';

/**
 * The shipped play file's name (config/play/play.yaml `name`), used only when the visit does not
 * answer: the site's own name comes with every visit answer, and is the play page's title and the
 * first page's heading.
 */
const SHIPPED_NAME = 'Clean Up';
const DESKTOP = { width: 1280, height: 800, mobile: false, pointer: 'fine' as const };
/** The link preview's picture (apps/client/public/play-preview.png), 1200 by 630. */
const PREVIEW = { path: '/play-preview.png', width: 1200, height: 630 };

export async function playSiteChecks(target: Target): Promise<Result[]> {
  const results: Result[] = [];
  try {
    results.push(await health(target));
  } catch (error) {
    if (error instanceof NetworkError) return [fail('connection', error.message)];
    results.push(fail('health', error instanceof Error ? error.message : String(error)));
  }
  // The visit tells the play file's name, which the play page's title must be.
  let name = SHIPPED_NAME;
  const visited = await guarded('visit', async () => {
    const answer = await visit(target);
    if (answer.name) name = answer.name;
    return answer.result;
  });
  const landing = await get(target, '/').catch((error: Error) => {
    results.push(fail('landing', error.message));
    return null;
  });
  if (landing) {
    results.push(...(await guarded('landing', () => playPages(target, landing, name))));
    results.push(...(await guarded('link preview', () => preview(target, landing, name))));
    results.push(securityHeaders(landing, target));
    results.push(...(await guarded('assets', () => asset(target, entryScript(landing)))));
    if (target.base.protocol === 'https:') {
      results.push(certificate(landing, target));
      results.push(...(await guarded('http', () => redirectsToHttps(target))));
    }
  }
  results.push(...visited);
  results.push(...(await guarded('websocket', () => websocket(target))));
  if (target.adminToken) results.push(...(await guarded('play card', () => playCard(target))));
  return results;
}

/** / and /j/<code> are the play page (play.html), not the studies' page that /admin keeps. */
async function playPages(target: Target, landing: Awaited<ReturnType<typeof get>>, name: string): Promise<Result> {
  if (landing.status !== 200) return fail('landing', `/ answered ${landing.status}${snippet(landing)}`);
  const html = text(landing);
  if (!html.includes(`<title>${escapeHtml(name)}</title>`)) return fail('landing', `/ is not the game's page (no "${name}" title)`);
  if (!/<meta name="robots" content="noindex/.test(html)) return warn('landing', '/ does not ask search engines to leave it out (noindex)');
  const script = entryScript(landing);
  if (!script) return fail('landing', '/ loads no script from /assets/');
  const invite = await get(target, '/j/K7RW3F9M');
  if (invite.status !== 200 || entryScript(invite) !== script) return fail('landing', `/j/<code> is not the play page (${invite.status})`);
  const adminPage = await get(target, '/admin');
  if (entryScript(adminPage) === script) return fail('landing', '/ is the studies\' page, not the play page: is this server started with SITE=play?');
  return ok('landing', '/ and /j/<code> are the play page; /admin is the admin page');
}

/**
 * The link preview tags of play.html (docs/PLAY.md, "Link previews"): the name and a description,
 * and whole addresses on this site's own host for the page and its picture (the server makes them
 * from PUBLIC_URL), and the picture they name is there. Without PUBLIC_URL the server leaves the
 * addresses out, which is a warning: a pasted link then shows no picture.
 */
async function preview(target: Target, landing: Awaited<ReturnType<typeof get>>, name: string): Promise<Result> {
  const tags = previewTags(text(landing));
  const missing = ['description', 'og:title', 'og:description', 'twitter:card'].filter((key) => !tags.has(key));
  if (missing.length) return fail('link preview', `play.html has no ${missing.join(', ')}`);
  if (tags.get('og:title') !== name) return fail('link preview', `og:title is "${tags.get('og:title')}", not the play file's name "${name}"`);
  const image = tags.get('og:image');
  const url = tags.get('og:url');
  if (!image || !url) return warn('link preview', 'play.html has no og:image or og:url, so a pasted link shows no picture: set PUBLIC_URL');
  const foreign = [image, url].filter((address) => !URL.canParse(address) || new URL(address).host !== target.base.host);
  if (foreign.length) return fail('link preview', `the preview names ${foreign.join(' and ')}, not addresses on ${target.base.host}: PUBLIC_URL (PLAY_DOMAIN in deploy/.env) must be the play site's address`);
  if (tags.get('twitter:card') !== 'summary_large_image') return warn('link preview', `twitter:card is "${tags.get('twitter:card')}", not summary_large_image`);
  const picture = await request(new URL(image), { insecure: target.insecure, headers: {} });
  if (picture.status !== 200) return fail('link preview', `the preview picture ${new URL(image).pathname} answered ${picture.status}`);
  const size = pngSize(picture.body);
  if (!size) return fail('link preview', `the preview picture ${new URL(image).pathname} is not a PNG (${header(picture, 'content-type') ?? 'no type'})`);
  if (size.width !== PREVIEW.width || size.height !== PREVIEW.height) return warn('link preview', `the preview picture is ${size.width} by ${size.height}, not ${PREVIEW.width} by ${PREVIEW.height}`);
  return ok('link preview', `"${name}", its description and the picture (${Math.round(picture.body.length / 1000)} kB) at ${new URL(image).origin}`);
}

/** The meta tags of a page that previews read (description, Open Graph, Twitter), by name or property. */
export function previewTags(html: string): Map<string, string> {
  const tags = new Map<string, string>();
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    const key = /\s(?:property|name)="([^"]+)"/i.exec(tag)?.[1];
    const content = /\scontent="([^"]*)"/i.exec(tag)?.[1];
    if (key && content !== undefined && /^(description|og:|twitter:)/.test(key) && !tags.has(key)) tags.set(key, unescapeHtml(content));
  }
  return tags;
}

/** A PNG's size from its header, or null when the bytes are not a PNG. */
export function pngSize(bytes: Buffer): { width: number; height: number } | null {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(signature) || bytes.subarray(12, 16).toString('latin1') !== 'IHDR') return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function unescapeHtml(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[e]!);
}

/** A visit as the first page makes it: the play file's choices, and no visitor made. Also the site's name. */
async function visit(target: Target): Promise<{ result: Result; name: string | null }> {
  const body = JSON.stringify({ tab: 'smoke-test', device: DESKTOP });
  const reply = await request(new URL(PLAY_PATHS.visit, target.base), {
    method: 'POST',
    insecure: target.insecure,
    headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)), [TAB_HEADER]: 'smoke-test' },
    body,
  });
  if (reply.status === 404) return { result: fail('visit', `${PLAY_PATHS.visit} answered 404: is this server started with SITE=play?`), name: null };
  if (reply.status !== 200) return { result: fail('visit', `${PLAY_PATHS.visit} answered ${reply.status}${snippet(reply)}`), name: null };
  const answer = json<VisitResponse>(reply);
  const name = answer.config.name;
  if (answer.token !== null || answer.place.at !== 'home') return { result: fail('visit', `a visit without a token should make no visitor and answer home, not ${JSON.stringify({ token: answer.token, place: answer.place.at })}`), name };
  const { rules, presets, friends } = answer.config;
  const minutes = rules.map((r) => `${r.label} ${Math.round(r.minutes * 60)} s, ${r.condition.settings.oranges.initial} oranges at the start`).join('; ');
  return { result: ok('visit', `"${name}": ${rules.length} rules (${minutes}), ${presets.length} groups of computer players, friends' games of ${friends.sizes.join(', ')}`), name };
}

/** The admin overview's Play site card: open or paused, games against the caps, the guards. */
async function playCard(target: Target): Promise<Result[]> {
  const card = await admin<AdminPlaySite>(target, ADMIN_PATHS.play);
  const overview = await admin<AdminOverview>(target, ADMIN_PATHS.overview);
  const results: Result[] = [];
  const studies = overview.studies.map((s) => s.id);
  if (studies.join() !== 'play') results.push(fail('studies', `the play site should have only the study play, not ${studies.join(', ')}: is CONFIG_DIR the play site's?`));
  const running = `${card.running.withPeople} of ${card.running.limitWithPeople} games with people, ${card.running.all} of ${card.running.limitAll} in all; ${card.lobbies.open} of ${card.lobbies.limit} lobbies open`;
  if (card.paused) results.push(warn('play', `paused in the admin pages, so no new game starts (${running})`));
  else if (!card.accepting) results.push(warn('play', `shutting down (${running})`));
  else if (card.refusing) results.push(warn('play', `refusing new games now (${card.refusing}): loop delay ${card.loopDelay.p99Ms ?? '?'} ms of ${card.loopDelay.limitMs}, ${card.disk.freeMegabytes ?? '?'} MB free of ${card.disk.minFreeMegabytes} needed (${running})`));
  else results.push(ok('play', `open: ${running}`));
  results.push(ok('play data', `${card.data.fullRecord} games with their full record, ${card.data.rowsOnly} as rows only, kept ${card.data.keepDays} days; ${card.games.today.games} games today`));
  return results;
}

/** `--solo`: one visitor plays a game with computer players for a few seconds, then leaves it. */
export async function playSolo(target: Target): Promise<Result[]> {
  const browser = await chromium.launch({ headless: true });
  let at = 'the start';
  const pageErrors: string[] = [];
  const external: string[] = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce', ignoreHTTPSErrors: target.insecure });
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.host === target.base.host) return route.continue();
      external.push(url.href);
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Stand-in</title>' });
    });
    const page = await context.newPage();
    page.on('pageerror', (error) => pageErrors.push(error.message));
    const step = async <T>(name: string, action: () => Promise<T>) => {
      at = name;
      return action();
    };
    await step('the first page', async () => {
      // The first page's heading is the play file's name, from the visit answer.
      const visited = page.waitForResponse((r) => new URL(r.url()).pathname === PLAY_PATHS.visit && r.request().method() === 'POST', { timeout: 30_000 });
      await page.goto(new URL('/', target.base).href);
      const answer = (await (await visited).json()) as VisitResponse;
      await heading(page, answer.config.name);
    });
    await step('How to play', async () => {
      await page.getByRole('button', { name: 'Play with computer players', exact: true }).click();
      await page.getByRole('button', { name: 'Skip the rest', exact: true }).click();
      await heading(page, 'Ready to play');
    });
    const letter = await step('joining the game', async () => {
      await page.getByRole('button', { name: 'Start the game', exact: true }).click();
      const own = page.locator('.rc-hud .rc-stat').filter({ has: page.locator('.rc-stat-label', { hasText: /^You$/ }) }).locator('.rc-letter');
      await own.waitFor({ timeout: 30_000 });
      return ((await own.textContent()) ?? '').trim();
    });
    await step('the game', async () => {
      await page.locator('.rc-count').waitFor({ state: 'detached', timeout: 15_000 });
      for (const key of ['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft']) {
        await page.keyboard.press(key);
        await page.waitForTimeout(500);
      }
      await page.locator('.rc-hud').getByRole('button', { name: 'Leave the game', exact: true }).click();
    });
    const players = await step('the result', async () => {
      await heading(page, /^You ate /);
      return page.getByRole('list', { name: 'Players' }).locator('li').count();
    });
    const results: Result[] = [ok('play solo', `played as ${letter} with ${players - 1} computer players, left the game and saw what each did`)];
    if (pageErrors.length) results.push(fail('play solo', `errors in the page: ${pageErrors.join('; ')}`));
    if (external.length) results.push(warn('play solo', `the page tried to load from other hosts: ${external.join(' ')}`));
    if (target.adminToken) results.push(...(await guarded('play saved', () => savedPlayGame(target))));
    return results;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return [fail('play solo', `stopped at ${at}: ${reason.split('\n').find((line) => line.trim()) ?? reason}`)];
  } finally {
    await browser.close();
  }
}

async function heading(page: Page, title: string | RegExp): Promise<void> {
  await page.locator('h1', { hasText: title }).first().waitFor({ timeout: 30_000 });
}

/** The newest play game is in the play database with its rows, its bundle written (a game left early ends interrupted). */
async function savedPlayGame(target: Target, waitMs = 60_000): Promise<Result> {
  const list = await admin<AdminGameList>(target, `${ADMIN_PATHS.games}?study=play&limit=1`);
  const game = list.games[0];
  if (!game) return fail('play saved', 'the play site has no game');
  const until = Date.now() + waitMs;
  let detail = await admin<AdminGameDetail>(target, ADMIN_PATHS.game(game.id));
  while ((detail.game.status === 'running' || !detail.archive) && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    detail = await admin<AdminGameDetail>(target, ADMIN_PATHS.game(game.id));
  }
  const people = detail.players.filter((p) => !p.isBot).length;
  const saved = `${game.id} ${detail.game.status} (${detail.game.endReason ?? 'no reason'}), ${people} person and ${detail.players.length - people} computer players, ${detail.rows.events} events and ${detail.rows.positions} positions saved`;
  if (detail.game.status === 'running') return fail('play saved', `${saved}: still running ${waitMs / 1000} s after it was left`);
  if (!detail.rows.events) return fail('play saved', `${saved}: no events`);
  if (!detail.archive) return fail('play saved', `${saved}, but no bundle was written within ${waitMs / 1000} s`);
  return ok('play saved', `${saved}, bundle written`);
}
