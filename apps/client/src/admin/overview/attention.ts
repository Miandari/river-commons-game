// What on the overview needs the researcher's attention now, in plain sentences, most urgent first.
// Everything else on the page is for looking things up; this list is for a glance.
import type { AdminOverview } from '@river/shared';
import { ago } from '../format.js';
import type { AdminRoute } from '../router.js';

export interface Look {
  id: string;
  text: string;
  link?: { to: AdminRoute; text: string };
}

/** A backup this many intervals late is worth a line. */
const BACKUP_LATE_INTERVALS = 2.5;

export function needsLook(overview: AdminOverview): Look[] {
  const looks: Look[] = [];
  const { serverTime: now, storage } = overview;

  if (!overview.accepting) {
    looks.push({ id: 'closing', text: 'The server is shutting down. New participants are turned away, and running games may finish.' });
  }

  for (const game of overview.games) {
    const away = game.seats.filter((s) => !s.isBot && !s.connected).map((s) => s.letter);
    if (away.length === 0) continue;
    const who = away.length === 1 ? `${away[0]} is` : `${away.slice(0, -1).join(', ')} and ${away.at(-1)} are`;
    looks.push({ id: `away-${game.gameId}`, text: `In game ${game.gameId}, ${who} away.`, link: { to: { page: 'game', id: game.gameId }, text: 'Watch the game' } });
  }

  for (const study of overview.studies) {
    if (study.paused) looks.push({ id: `paused-${study.id}`, text: `${study.title} (${study.id}) is paused. New participants are turned away.` });
  }

  const { uploads, backups } = storage;
  if (uploads.failing > 0) {
    const files = uploads.failing === 1 ? '1 upload to the bucket has' : `${uploads.failing} uploads to the bucket have`;
    looks.push({ id: 'uploads', text: `${files} failed and will be tried again.${uploads.lastError ? ` The last error: ${uploads.lastError}` : ''}` });
  }

  const latest = backups.latest;
  if (backups.everyMinutes > 0 && latest && now - latest.at > BACKUP_LATE_INTERVALS * backups.everyMinutes * 60_000) {
    looks.push({ id: 'backup', text: `The last backup of the database was taken ${ago(latest.at, now)}, but one is due every ${backups.everyMinutes} minutes.` });
  }

  return looks;
}
