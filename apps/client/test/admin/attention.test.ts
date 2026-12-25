// The "needs a look" lines at the top of the overview.
import { describe, expect, it } from 'vitest';
import type { AdminOverview } from '@river/shared';
import { adminFixtures } from '../../dev/admin-fixtures.js';
import { needsLook } from '../../src/admin/overview/attention.js';

const NOW = Date.UTC(2026, 11, 23, 14, 0);

function overview(change: (o: AdminOverview) => void = () => {}): AdminOverview {
  const o = structuredClone(adminFixtures(NOW, NOW).overview);
  change(o);
  return o;
}

describe('what needs a look', () => {
  it('names away players and paused studies', () => {
    expect(needsLook(overview()).map((l) => l.text)).toEqual([
      'In game pilot-prolific-0011, B is away.',
      'River commons (pilot-sona) is paused. New participants are turned away.',
    ]);
  });

  it('puts a server that is shutting down first', () => {
    expect(needsLook(overview((o) => (o.accepting = false)))[0]!.text).toMatch(/^The server is shutting down/);
  });

  it('joins several away players into one sentence', () => {
    const looks = needsLook(overview((o) => o.games[0]!.seats.forEach((s) => (s.connected = s.isBot))));
    expect(looks[0]!.text).toBe('In game pilot-prolific-0011, A, B and C are away.');
    expect(looks[0]!.link).toEqual({ to: { page: 'game', id: 'pilot-prolific-0011' }, text: 'Watch the game' });
  });

  it('tells of failing uploads and a late backup', () => {
    const texts = needsLook(
      overview((o) => {
        o.storage.uploads = { ...o.storage.uploads, failing: 2, lastError: 'The bucket refused the upload (403).' };
        o.storage.backups.latest!.at = NOW - 60 * 60_000;
      }),
    ).map((l) => l.text);
    expect(texts).toContain('2 uploads to the bucket have failed and will be tried again. The last error: The bucket refused the upload (403).');
    expect(texts).toContain('The last backup of the database was taken 1 h ago, but one is due every 15 minutes.');
  });

  it('is empty when all is well', () => {
    expect(needsLook(overview((o) => {
      o.studies.forEach((s) => (s.paused = false));
      o.games.forEach((g) => g.seats.forEach((s) => (s.connected = true)));
    }))).toEqual([]);
  });
});
