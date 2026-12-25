// Every session, newest first, filtered by study, condition, step, outcome or game. The address
// holds the filters, so a count on the overview opens exactly its sessions.
import { OUTCOMES, STEP_NAMES, type AdminSession, type AdminSessionsQuery, type Outcome, type StepName } from '@river/shared';
import { queryString } from '../api.js';
import { AdminLink } from '../common/AdminLink.js';
import { Filters, SelectFilter, TextFilter } from '../common/Filters.js';
import { Freshness } from '../common/Freshness.js';
import { PageHead } from '../common/PageHead.js';
import { Pager } from '../common/Pager.js';
import { TableFrame } from '../common/TableFrame.js';
import { useAdmin } from '../context.js';
import { ago, OUTCOME_WORDS, STEP_WORDS } from '../format.js';
import { usePoll } from '../usePoll.js';
import { conditionChoices, studyChoices, useStudies } from '../useStudies.js';
import { whereNow, windowWords } from './where.js';

const PAGE = 100;
const EVERY_MS = 5000;

const STEP_CHOICES = STEP_NAMES.map((value) => ({ value, label: STEP_WORDS[value] }));
const OUTCOME_CHOICES = OUTCOMES.map((value) => ({ value, label: OUTCOME_WORDS[value] }));

export function SessionsPage({ query }: { query: AdminSessionsQuery }) {
  const { navigate } = useAdmin();
  const polled = usePoll((api, signal) => api.sessions({ ...query, limit: PAGE }, signal), `sessions${queryString(query)}`, EVERY_MS);
  const studies = useStudies();
  const filter = (change: Partial<AdminSessionsQuery>) => navigate({ page: 'sessions', query: { ...query, offset: undefined, ...change } });
  const list = polled.value;
  const anySet = Boolean(query.study || query.condition || query.step || query.outcome || query.game);

  return (
    <>
      <PageHead title="Sessions" aside={<Freshness at={polled.at} problem={polled.problem} onRefresh={polled.refresh} />} />
      <Filters label="Filter the sessions" anySet={anySet} onClear={() => navigate({ page: 'sessions', query: {} })}>
        <SelectFilter label="Study" all="Every study" value={query.study} choices={studyChoices(studies)} onChange={(study) => filter({ study, condition: undefined })} />
        <SelectFilter label="Condition" all="Every condition" value={query.condition} choices={conditionChoices(studies, query.study)} onChange={(condition) => filter({ condition })} />
        <SelectFilter label="Step" all="Any step" value={query.step} choices={STEP_CHOICES} onChange={(step) => filter({ step: step as StepName | undefined })} />
        <SelectFilter label="Outcome" all="Any outcome" value={query.outcome} choices={OUTCOME_CHOICES} onChange={(outcome) => filter({ outcome: outcome as Outcome | undefined })} />
        <TextFilter label="Game" value={query.game} placeholder="Game id" onChange={(game) => filter({ game })} />
      </Filters>
      {list && (
        <>
          {list.sessions.length > 0 && (
            <TableFrame label="Sessions" busy={polled.stale}>
              <SessionsTable sessions={list.sessions} />
            </TableFrame>
          )}
          <Pager offset={list.offset} limit={list.limit} total={list.total} shown={list.sessions.length} noun="session" onOffset={(offset) => filter({ offset: offset || undefined })} />
        </>
      )}
    </>
  );
}

function SessionsTable({ sessions }: { sessions: AdminSession[] }) {
  const now = Date.now();
  return (
    <table className="admin-table">
      <thead>
        <tr>
          <th scope="col">Session</th>
          <th scope="col">Where now</th>
          <th scope="col">Since</th>
          <th scope="col">Game</th>
          <th scope="col">Study</th>
          <th scope="col">Condition</th>
          <th scope="col" className="admin-num">
            Quiz tries
          </th>
          <th scope="col" className="admin-num">
            Opens
          </th>
          <th scope="col">Window</th>
        </tr>
      </thead>
      <tbody>
        {sessions.map((s) => (
          <tr key={s.id}>
            <td>
              <AdminLink className="admin-id" to={{ page: 'session', id: s.id }}>
                {s.id}
              </AdminLink>
            </td>
            <td className="admin-wrap">{whereNow(s)}</td>
            <td>{ago(s.stepAt, now)}</td>
            <td>
              {s.gameId && (
                <>
                  <AdminLink className="admin-id" to={{ page: 'game', id: s.gameId }}>
                    {s.gameId}
                  </AdminLink>
                  {s.seat !== null && <span className="admin-quiet">{`, seat ${s.seat}`}</span>}
                </>
              )}
            </td>
            <td>{s.studyId}</td>
            <td>{s.conditionId}</td>
            <td className="admin-num">{s.quizAttempts}</td>
            <td className="admin-num">{s.opens}</td>
            <td className={s.deviceProblems.length ? 'admin-warn' : undefined}>{windowWords(s)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
