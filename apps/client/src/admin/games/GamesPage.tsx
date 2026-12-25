// Every game, newest first, with filters by study, condition and status.
import type { AdminGame, AdminGamesQuery } from '@river/shared';
import { queryString } from '../api.js';
import { AdminLink } from '../common/AdminLink.js';
import { Filters, SelectFilter } from '../common/Filters.js';
import { Freshness } from '../common/Freshness.js';
import { PageHead } from '../common/PageHead.js';
import { Pager } from '../common/Pager.js';
import { TableFrame } from '../common/TableFrame.js';
import { useAdmin } from '../context.js';
import { clockFace, count, END_WORDS, STATUS_WORDS, timeOf } from '../format.js';
import { usePoll } from '../usePoll.js';
import { conditionChoices, studyChoices, useStudies } from '../useStudies.js';

const PAGE = 100;
const EVERY_MS = 5000;

const STATUS_CHOICES = (Object.keys(STATUS_WORDS) as AdminGame['status'][]).map((value) => ({ value, label: STATUS_WORDS[value] }));

export function GamesPage({ query }: { query: AdminGamesQuery }) {
  const { navigate } = useAdmin();
  const polled = usePoll((api, signal) => api.games({ ...query, limit: PAGE }, signal), `games${queryString(query)}`, EVERY_MS);
  const studies = useStudies();
  const filter = (change: Partial<AdminGamesQuery>) => navigate({ page: 'games', query: { ...query, offset: undefined, ...change } });
  const list = polled.value;

  return (
    <>
      <PageHead title="Games" aside={<Freshness at={polled.at} problem={polled.problem} onRefresh={polled.refresh} />} />
      <Filters label="Filter the games" anySet={Boolean(query.study || query.condition || query.status)} onClear={() => navigate({ page: 'games', query: {} })}>
        <SelectFilter label="Study" all="Every study" value={query.study} choices={studyChoices(studies)} onChange={(study) => filter({ study, condition: undefined })} />
        <SelectFilter label="Condition" all="Every condition" value={query.condition} choices={conditionChoices(studies, query.study)} onChange={(condition) => filter({ condition })} />
        <SelectFilter label="Status" all="Any status" value={query.status} choices={STATUS_CHOICES} onChange={(status) => filter({ status: status as AdminGame['status'] | undefined })} />
      </Filters>
      {list && (
        <>
          {list.games.length > 0 && (
            <TableFrame label="Games" busy={polled.stale}>
              <GamesTable games={list.games} />
            </TableFrame>
          )}
          <Pager offset={list.offset} limit={list.limit} total={list.total} shown={list.games.length} noun="game" onOffset={(offset) => filter({ offset: offset || undefined })} />
        </>
      )}
    </>
  );
}

function GamesTable({ games }: { games: AdminGame[] }) {
  const now = Date.now();
  return (
    <table className="admin-table">
      <thead>
        <tr>
          <th scope="col">Game</th>
          <th scope="col">Study</th>
          <th scope="col">Condition</th>
          <th scope="col">Status</th>
          <th scope="col">Started</th>
          <th scope="col" className="admin-num">
            Length
          </th>
          <th scope="col" className="admin-num">
            People
          </th>
          <th scope="col" className="admin-num">
            Computer
          </th>
          <th scope="col">Ended because</th>
          <th scope="col">Bundle</th>
        </tr>
      </thead>
      <tbody>
        {games.map((game) => (
          <tr key={game.id}>
            <td>
              <AdminLink className="admin-id" to={{ page: 'game', id: game.id }}>
                {game.id}
              </AdminLink>
            </td>
            <td>{game.studyId}</td>
            <td>{game.conditionId}</td>
            <td>{game.status === 'running' && game.live ? 'Running now' : STATUS_WORDS[game.status]}</td>
            <td>{timeOf(game.createdAt, now)}</td>
            <td className="admin-num">{game.endedAt === null ? '' : clockFace((game.endedAt - game.createdAt) / 1000)}</td>
            <td className="admin-num">{count(game.humans)}</td>
            <td className="admin-num">{count(game.bots)}</td>
            <td>{game.endReason ? (END_WORDS[game.endReason] ?? game.endReason) : ''}</td>
            <td>{game.archived ? 'Written' : game.status === 'running' ? '' : 'Not yet'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
