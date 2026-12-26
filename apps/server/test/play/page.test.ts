// The play site's page head (docs/PLAY.md section 1, "Link previews"): play.html with the play
// file's name in its <title>, and the description and preview tags, whose addresses are whole
// ones from PUBLIC_URL; and a play site that serves them so.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { escapeHtml, HEAD_MARK, playHeadTags, PREVIEW_IMAGE, previewAlt, renderPlayPage } from '../../src/http/play-page.js';
import { tempDir } from '../helpers/config.js';
import { PLAY_HTML, playClientDir, playConfigDir, playFile, startPlayServer, type PlayServer } from './helpers.js';

const head = { name: 'Clean Up', description: 'A short game.', publicUrl: 'https://play.example.org' };

describe('the play page head', () => {
  it('puts the name in the title and the tags where play.html marks them', () => {
    const html = renderPlayPage(PLAY_HTML, head);
    expect(html).toContain('<title>Clean Up</title>');
    expect(html).not.toContain(HEAD_MARK);
    expect(html.indexOf('<meta name="description"')).toBeGreaterThan(html.indexOf('<title>'));
    expect(html.indexOf('<meta name="twitter:description"')).toBeLessThan(html.indexOf('</head>'));
  });

  it('has the description and a large picture preview, with whole addresses from PUBLIC_URL', () => {
    expect(playHeadTags(head)).toEqual([
      '<meta name="description" content="A short game." />',
      '<meta property="og:type" content="website" />',
      '<meta property="og:site_name" content="Clean Up" />',
      '<meta property="og:title" content="Clean Up" />',
      '<meta property="og:description" content="A short game." />',
      '<meta property="og:url" content="https://play.example.org/" />',
      '<meta property="og:image" content="https://play.example.org/play-preview.png" />',
      '<meta property="og:image:type" content="image/png" />',
      '<meta property="og:image:width" content="1200" />',
      '<meta property="og:image:height" content="630" />',
      '<meta property="og:image:alt" content="Clean Up, beside an orchard with oranges and a river with trash, seen from above, with three players in it." />',
      '<meta name="twitter:card" content="summary_large_image" />',
      `<meta name="twitter:image:alt" content="${previewAlt('Clean Up')}" />`,
      '<meta name="twitter:title" content="Clean Up" />',
      '<meta name="twitter:description" content="A short game." />',
    ]);
    expect(PREVIEW_IMAGE).toBe('/play-preview.png');
  });

  it('leaves out the address and the picture without PUBLIC_URL', () => {
    const tags = playHeadTags({ ...head, publicUrl: null }).join('\n');
    expect(tags).not.toContain('og:url');
    expect(tags).not.toContain('og:image');
    expect(tags).toContain('<meta name="twitter:card" content="summary" />');
  });

  it('escapes what the play file says, and keeps the page\'s noindex', () => {
    const html = renderPlayPage('<head><meta name="robots" content="noindex, nofollow" /><title>x</title></head>', { name: 'Tom & "Jo" <b>', description: "It's $& fun", publicUrl: null });
    expect(html).toContain('<title>Tom &amp; &quot;Jo&quot; &lt;b&gt;</title>');
    expect(html).toContain('content="It&#39;s $&amp; fun"');
    expect(html).toContain('<meta name="robots" content="noindex, nofollow" />');
    expect(escapeHtml('<&>"\'')).toBe('&lt;&amp;&gt;&quot;&#39;');
  });

  it('still makes a whole head of a page built without the mark or a title', () => {
    const html = renderPlayPage('<html><head><meta charset="utf-8" /></head><body></body></html>', head);
    expect(html).toMatch(/<title>Clean Up<\/title>[\s\S]*<meta property="og:image"[\s\S]*<\/head>/);
  });
});

describe('a play site with PUBLIC_URL and a name of its own', () => {
  let server: PlayServer;
  beforeAll(async () => {
    const config = playConfigDir(playFile({ name: 'Orchard & River', description: 'Eat, and keep the river clean.' }));
    server = await startPlayServer({ dirs: { config, data: tempDir('play-data'), client: playClientDir() }, env: { PUBLIC_URL: 'https://play.example.org/' } });
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('serves play.html with them', async () => {
    const html = await (await fetch(`${server.url}/j/K7RW3F9M`)).text();
    expect(html).toContain('<title>Orchard &amp; River</title>');
    expect(html).toContain('<meta property="og:title" content="Orchard &amp; River" />');
    expect(html).toContain('<meta property="og:description" content="Eat, and keep the river clean." />');
    expect(html).toContain('<meta property="og:url" content="https://play.example.org/" />');
    expect(html).toContain('<meta property="og:image" content="https://play.example.org/play-preview.png" />');
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image" />');
  });
});
