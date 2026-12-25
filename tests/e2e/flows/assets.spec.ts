// The field's files (Pixi's renderer, the label font) are loaded by the page when they are first
// needed. A server restart or a network blip at that moment must not throw uncaught errors or
// leave the field blank for good: C7 says loading is retried and then says it could not be loaded.
// Found by the restart tests, where the waiting room is the first screen with a field.
import { expect, expectNoPageErrors, test } from '../support/fixtures.js';
import { expectWaiting } from '../support/screens.js';

const STUDY = 'e2e-pair';

test('Pixi\'s renderer file failing once: the waiting picture is still drawn and nothing is thrown', async ({ servers, people }) => {
  const server = await servers.start();
  const a = await people.add('A');
  let failures = 0;
  await a.context.route(/\/assets\/WebGLRenderer-[^/]+\.js$/, (route) => (failures++ === 0 ? route.abort('connectionrefused') : route.continue()));
  await a.open(server, STUDY);
  await expectWaiting(a.page);
  // Drawn after a retry, or at least saying it could not be loaded; never a blank space.
  await expect(a.page.locator('.field-picture canvas').or(a.page.getByText('This part of the page could not be loaded.'))).toBeVisible({ timeout: 15_000 });
  expect(failures).toBeGreaterThan(0);
  expectNoPageErrors([a]);
});

test('the label font failing to load throws nothing', async ({ servers, people }) => {
  const server = await servers.start();
  const a = await people.add('A');
  await a.context.route(/plex-sans-latin-600-normal/, (route) => route.abort('connectionrefused'));
  await a.open(server, STUDY);
  await expectWaiting(a.page);
  await expect(a.page.locator('.field-picture canvas')).toBeVisible();
  // FieldCanvas asks for the font, to draw the labels again once it is there. Once every font load
  // has settled, one more round trip lets an unhandled rejection reach the test first.
  await a.page.waitForFunction(`document.fonts.status === 'loaded'`);
  await a.page.evaluate('0');
  expectNoPageErrors([a]);
});
