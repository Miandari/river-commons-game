// Two readings of the play site the suites share. The a11y suite's word rules (a11y/lib/words.ts):
// a loaded word fails on every screen, except "cooperation" in the play site's credit line
// (`.play-credit`), which says what the original game was made to study. And the smoke test's
// reading of play.html's link preview tags and of the preview picture's size (smoke/play-site.ts).
import { describe, expect, it } from 'vitest';
import { wordProblems } from '../a11y/lib/words.js';
import { pngSize, previewTags } from '../smoke/play-site.js';

const CREDIT = 'Clean Up was first made at DeepMind to study cooperation between AI agents. This version is for people, and';
const IN_CREDIT = 'main > div.page > p.quiet.play-credit';

describe('the word rules on the play site', () => {
  it('let the credit line say what the original game was made to study', () => {
    expect(wordProblems(CREDIT, IN_CREDIT)).toEqual([]);
    expect(wordProblems('its code is open', `${IN_CREDIT} > a`)).toEqual([]);
    expect(wordProblems(CREDIT, 'main > p.play-credit.quiet')).toEqual([]);
  });

  it('fail the same word anywhere else, and a class that only starts the same', () => {
    expect(wordProblems(CREDIT, 'main > div.screen-body > p.lead')).toEqual([{ rule: 'loaded word', match: 'cooperation' }]);
    expect(wordProblems(CREDIT, 'main > p.play-credits')).toEqual([{ rule: 'loaded word', match: 'cooperation' }]);
    expect(wordProblems(CREDIT, 'document.title')).toEqual([{ rule: 'loaded word', match: 'cooperation' }]);
  });

  it('fail every other loaded word, and the other rules, in the credit line too', () => {
    expect(wordProblems('Made to study cooperation and fairness.', IN_CREDIT)).toEqual([{ rule: 'loaded word', match: 'fairness' }]);
    expect(wordProblems('Players cooperate here.', IN_CREDIT)).toEqual([{ rule: 'loaded word', match: 'cooperate' }]);
    expect(wordProblems('Made at DeepMind, and open!', IN_CREDIT)).toEqual([{ rule: 'exclamation mark', match: '!' }]);
  });
});

describe("the smoke test's reading of the link preview", () => {
  const head = [
    '<title>Clean &amp; Up</title>',
    '<meta name="robots" content="noindex, nofollow" />',
    '<meta name="description" content="A short game: eat oranges &amp; take out trash." />',
    '<meta property="og:title" content="Clean &amp; Up" />',
    '<meta property="og:image" content="https://play.example.org/play-preview.png" />',
    '<meta property="og:image" content="https://elsewhere.example/second.png" />',
    '<meta name="twitter:card" content="summary_large_image" />',
  ].join('\n');

  it('reads the description, Open Graph and Twitter tags, unescaped, the first of each, and nothing else', () => {
    const tags = previewTags(head);
    expect(Object.fromEntries(tags)).toEqual({
      description: 'A short game: eat oranges & take out trash.',
      'og:title': 'Clean & Up',
      'og:image': 'https://play.example.org/play-preview.png',
      'twitter:card': 'summary_large_image',
    });
  });

  it("reads a PNG's size from its header, and nothing from other bytes", () => {
    const png = Buffer.alloc(33);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
    png.writeUInt32BE(13, 8);
    png.write('IHDR', 12, 'latin1');
    png.writeUInt32BE(1200, 16);
    png.writeUInt32BE(630, 20);
    expect(pngSize(png)).toEqual({ width: 1200, height: 630 });
    expect(pngSize(Buffer.from('<!doctype html><title>Not found</title>'))).toBeNull();
    expect(pngSize(png.subarray(0, 20))).toBeNull();
  });
});
