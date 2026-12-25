// One game. While it runs: the live field and who is connected, refreshed every two seconds. After:
// the results, what was saved, and the rules it was played with, refreshed until every person's
// session has an outcome (they answer the questions after the game first).
import { useMemo, type ReactNode } from 'react';
import type { AdminGameDetail, AdminUpload } from '@river/shared';
import { AdminLink } from '../common/AdminLink.js';
import { Facts, type Fact } from '../common/Facts.js';
import { Freshness } from '../common/Freshness.js';
import { PageHead } from '../common/PageHead.js';
import { TableFrame } from '../common/TableFrame.js';
import { bytes, clockFace, count, END_WORDS, STATUS_WORDS, timeOf } from '../format.js';
import { usePoll } from '../usePoll.js';
import { LiveWatch } from './LiveWatch.js';
import { PlayersTable } from './PlayersTable.js';
import { SettingsFacts } from './SettingsFacts.js';

const LIVE_EVERY_MS = 2000;
/** After the end, while someone's outcome is still to come. */
const SETTLING_EVERY_MS = 5000;

/** How soon to load the game again: often while it runs, now and then until every outcome is in, then not again. */
export function gameRefreshMs(detail: AdminGameDetail): number | null {
  if (detail.game.status === 'running') return LIVE_EVERY_MS;
  return waitingForOutcomes(detail) ? SETTLING_EVERY_MS : null;
}

export function GamePage({ id }: { id: string }) {
  const polled = usePoll((api, signal) => api.game(id, signal), `game:${id}`, gameRefreshMs);
  const detail = polled.value;
  // An address that is not there is said once, in the page, not again as a failed refresh.
  const freshness = polled.missing ? null : <Freshness at={polled.at} problem={polled.problem} onRefresh={polled.refresh} />;

  if (!detail) {
    return (
      <>
        <PageHead title={`Game ${id}`} aside={freshness} />
        {polled.missing && <p className="admin-text">{`There is no game ${id} on this server.`}</p>}
      </>
    );
  }
  return <GameDetail detail={detail} freshness={freshness} onEnded={polled.refresh} />;
}

function GameDetail({ detail, freshness, onEnded }: { detail: AdminGameDetail; freshness: ReactNode; onEnded(): void }) {
  const { game, live } = detail;
  const connected = useMemo(() => new Map(live?.seats.map((s) => [s.seat, s.connected])), [live]);
  // Every refresh brings new copies of the map and settings, which would make the field start
  // over; a game's rules never change, so the first copy is kept.
  const rules = useMemo(() => ({ map: game.map, settings: game.settings }), [game.id, game.settingsHash]);
  const now = Date.now();
  return (
    <>
      <PageHead title={`Game ${game.id}`} sub={`${game.studyId}, ${game.conditionId}. ${statusLine(detail)}`} aside={freshness} />
      {live && <LiveWatch live={live} serverTime={now} map={rules.map} settings={rules.settings} onEnded={onEnded} />}

      <section className="admin-section" aria-labelledby="admin-players-title">
        <h2 id="admin-players-title">Players</h2>
        <PlayersTable players={detail.players} connected={connected} />
        <p className="admin-note">
          {game.status === 'running' ? 'Scores appear here when the game ends. ' : ''}
          {game.status !== 'running' && waitingForOutcomes(detail) ? 'Outcomes appear when each person finishes the study. ' : ''}
          Bonuses are paid on the total over all rounds.{' '}
          <AdminLink to={{ page: 'sessions', query: { game: game.id } }}>The sessions of this game</AdminLink>
        </p>
      </section>

      <section className="admin-section" aria-labelledby="admin-saved-title">
        <h2 id="admin-saved-title">About this game</h2>
        <Facts facts={savedFacts(detail, now)} />
        {detail.uploads.length > 0 && (
          <>
            <h3 className="admin-subhead">Uploads to the bucket</h3>
            <UploadsTable uploads={detail.uploads} now={now} />
          </>
        )}
      </section>

      <section className="admin-section" aria-labelledby="admin-rules-title">
        <h2 id="admin-rules-title">Rules of this game</h2>
        <SettingsFacts settings={rules.settings} map={rules.map} />
      </section>
    </>
  );
}

function waitingForOutcomes(detail: AdminGameDetail): boolean {
  return detail.players.some((p) => p.sessionId !== null && p.outcome === null);
}

function statusLine({ game }: AdminGameDetail): string {
  if (game.status === 'running') return game.live ? 'Running now.' : 'Running, but not on this server.';
  const why = game.endReason ? ` ${END_WORDS[game.endReason] ?? game.endReason}.` : '';
  return `${STATUS_WORDS[game.status]}.${why}`;
}

function savedFacts({ game, rows, archive }: AdminGameDetail, now: number): Fact[] {
  const facts: Fact[] = [
    ['Started', timeOf(game.createdAt, now)],
    ['Ended', game.endedAt === null ? 'Not yet.' : `${timeOf(game.endedAt, now)}, after ${clockFace((game.endedAt - game.createdAt) / 1000)}.`],
    ['Rounds played', game.roundsPlayed === null ? 'Not known yet.' : `${game.roundsPlayed} of ${game.settings.rounds.count}.`],
    ['Seats', `${game.humans} ${game.humans === 1 ? 'person' : 'people'}, ${game.bots} computer ${game.bots === 1 ? 'player' : 'players'}.`],
    ['Rows saved', `${count(rows.events)} events, ${count(rows.positions)} positions.`],
    ['Bundle', archive ? `Written ${timeOf(archive.writtenAt, now)}, ${bytes(archive.bytes)}, in ${archive.dir}.` : game.status === 'running' ? 'Written when the game ends.' : 'Not written yet.'],
    ['Seed', String(game.seed)],
    ['Settings hash', <span className="admin-id">{game.settingsHash}</span>],
    ['Code version', game.codeVersion],
  ];
  if (game.roomId) facts.push(['Room', <span className="admin-id">{game.roomId}</span>]);
  return facts;
}

function UploadsTable({ uploads, now }: { uploads: AdminUpload[]; now: number }) {
  return (
    <TableFrame label="Uploads to the bucket">
      <table className="admin-table">
        <thead>
          <tr>
            <th scope="col">File in the bucket</th>
            <th scope="col">Status</th>
            <th scope="col" className="admin-num">
              Tries
            </th>
            <th scope="col">When</th>
            <th scope="col">Last error</th>
          </tr>
        </thead>
        <tbody>
          {uploads.map((u) => (
            <tr key={u.object}>
              <td className="admin-id">{u.object}</td>
              <td>{{ pending: 'Waiting', done: 'Done', missing: 'File gone' }[u.status]}</td>
              <td className="admin-num">{u.attempts}</td>
              <td>{u.status === 'done' && u.doneAt !== null ? timeOf(u.doneAt, now) : u.status === 'pending' ? `Next try ${timeOf(u.nextAt, now)}` : ''}</td>
              <td>{u.lastError ?? ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableFrame>
  );
}
