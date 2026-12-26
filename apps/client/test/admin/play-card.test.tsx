// The play site's card on its admin overview: the limits, why new games are turned away, the
// games by mode, rules and group, and the data kept; never a name or a code.
import type { AdminPlayCounts, AdminPlaySite } from '@river/shared';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PlaySiteCard } from '../../src/admin/overview/PlaySiteCard.js';

const none: AdminPlayCounts = { games: 0, solo: 0, friends: 0, abandoned: 0, left: 0, byRules: {}, byGroup: {} };
const NOW = Date.UTC(2026, 11, 25, 12);

function site(change: Partial<AdminPlaySite> = {}): AdminPlaySite {
  return {
    accepting: true,
    paused: false,
    running: { withPeople: 3, all: 4, limitWithPeople: 10, limitAll: 15 },
    lobbies: { open: 2, limit: 200 },
    refusing: null,
    loopDelay: { p99Ms: 12.55, limitMs: 40 },
    disk: { freeMegabytes: 21_500.4, minFreeMegabytes: 5000 },
    busyToday: { site: 1, address: 0, lobbies: 0 },
    games: { today: { ...none, games: 5, solo: 4, friends: 1, left: 1, byRules: { points: 5 }, byGroup: { helpers: 3, none: 1 } }, last7Days: none, last30Days: { ...none, games: 9, solo: 7, friends: 2, byRules: { points: 6, health: 3 }, byGroup: { helpers: 5, people_like: 4 } } },
    visitorsToday: 6,
    data: { keepDays: 30, keepGames: 3000, fullRecord: 9, rowsOnly: 0, databaseBytes: 2_400_000, bundleBytes: 9_000_000, oldestGameAt: NOW - 3 * 3_600_000 },
    ...change,
  };
}

const fact = (label: string) => screen.getByText(label).nextElementSibling?.textContent;

describe('the play site card', () => {
  it('says how the play site stands against its limits', () => {
    render(<PlaySiteCard play={site()} serverTime={NOW} />);
    expect(screen.getByRole('heading', { name: 'Play site' })).toBeTruthy();
    expect(fact('Play')).toBe('Open.');
    expect(fact('New games')).toBe('Taken.');
    expect(fact('Games running')).toBe('3 of 10 with a person in them, 4 of 15 in all.');
    expect(fact('Free disk')).toBe('21,500 MB. New games wait below 5,000 MB.');
    expect(fact('Loop delay')).toBe('13 ms (the slowest 1% over 10 s). New games wait above 40 ms.');
    expect(fact('Games today')).toBe('5: 4 with computer players, 1 with friends; 1 left early.');
    expect(fact('By rules, 30 days')).toBe('points 6, health 3.');
    expect(fact('Data kept')).toMatch(/^Games keep their full record for 30 days, at most 3,000 of them: 9 have it, 0 are kept as rows only\. Database 2\.4 MB, bundles 9\.0 MB\. The oldest full record is from .* \(3 h ago\)\.$/);
  });

  it('says why new games are turned away, and when play is paused', () => {
    render(<PlaySiteCard play={site({ paused: true, refusing: 'paused' })} serverTime={NOW} />);
    expect(fact('Play')).toBe('Paused: new games, lobbies and joins are turned away; running games finish.');
    expect(fact('New games')).toBe('Turned away now: play is paused.');
  });
});
