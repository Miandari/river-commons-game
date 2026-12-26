// The play site's page (play.html) as it is served: the site's name from the play file in its
// <title>, and in its head the description and the link preview tags (Open Graph and Twitter), so a
// link pasted into a chat shows the name, one sentence and the preview card (the name beside the
// field). The addresses in them are absolute, from PUBLIC_URL; without it they are left out, since a
// preview needs a whole address and the server does not trust the Host header to make one.

/** The preview picture in the client build (apps/client/public/), served by the play site only. */
export const PREVIEW_IMAGE = '/play-preview.png';
export const PREVIEW_SIZE = { width: 1200, height: 630 } as const;
/**
 * What the preview picture shows, for those who cannot see it: the card that scripts/preview-image.mjs
 * makes, the site's name beside a close view of the field.
 */
export function previewAlt(name: string): string {
  return `${name}, beside an orchard with oranges and a river with trash, seen from above, with three players in it.`;
}

/** Where play.html marks the place for the head's tags. */
export const HEAD_MARK = '<!-- play-head -->';

export interface PlayHead {
  /** play.yaml `name`. */
  name: string;
  /** play.yaml `description`. */
  description: string;
  /** PUBLIC_URL without its trailing slash, or null. */
  publicUrl: string | null;
}

/** The tags the head gets: the description, then the link preview. */
export function playHeadTags(head: PlayHead): string[] {
  const meta = (key: 'name' | 'property', id: string, content: string) => `<meta ${key}="${id}" content="${escapeHtml(content)}" />`;
  const tags = [
    meta('name', 'description', head.description),
    meta('property', 'og:type', 'website'),
    meta('property', 'og:site_name', head.name),
    meta('property', 'og:title', head.name),
    meta('property', 'og:description', head.description),
  ];
  if (head.publicUrl) {
    tags.push(
      meta('property', 'og:url', `${head.publicUrl}/`),
      meta('property', 'og:image', `${head.publicUrl}${PREVIEW_IMAGE}`),
      meta('property', 'og:image:type', 'image/png'),
      meta('property', 'og:image:width', String(PREVIEW_SIZE.width)),
      meta('property', 'og:image:height', String(PREVIEW_SIZE.height)),
      meta('property', 'og:image:alt', previewAlt(head.name)),
      meta('name', 'twitter:card', 'summary_large_image'),
      meta('name', 'twitter:image:alt', previewAlt(head.name)),
    );
  } else {
    tags.push(meta('name', 'twitter:card', 'summary'));
  }
  tags.push(meta('name', 'twitter:title', head.name), meta('name', 'twitter:description', head.description));
  return tags;
}

/** play.html with the name in its <title> and the head's tags where it marks them (or before </head>). */
export function renderPlayPage(html: string, head: PlayHead): string {
  const title = `<title>${escapeHtml(head.name)}</title>`;
  const withTitle = /<title>[^<]*<\/title>/.test(html) ? html.replace(/<title>[^<]*<\/title>/, () => title) : html.replace('</head>', () => `${title}\n</head>`);
  const tags = playHeadTags(head).join('\n    ');
  if (withTitle.includes(HEAD_MARK)) return withTitle.replace(HEAD_MARK, () => tags);
  return withTitle.includes('</head>') ? withTitle.replace('</head>', () => `    ${tags}\n  </head>`) : withTitle.replace(title, () => `${title}\n${tags}`);
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
