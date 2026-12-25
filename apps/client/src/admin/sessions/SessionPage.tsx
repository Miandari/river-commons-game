// One session: where it is, its steps with their times and data, and every connection it made.
import type { AdminConnection, AdminSessionDetail, AdminStep } from '@river/shared';
import { AdminLink } from '../common/AdminLink.js';
import { Facts, type Fact } from '../common/Facts.js';
import { Freshness } from '../common/Freshness.js';
import { PageHead } from '../common/PageHead.js';
import { TableFrame } from '../common/TableFrame.js';
import { ago, NO_GROUP_WORDS, shortDuration, STEP_WORDS, timeOf } from '../format.js';
import { usePoll } from '../usePoll.js';
import { deviceWords, whereNow } from './where.js';

const EVERY_MS = 5000;

export function SessionPage({ id }: { id: string }) {
  const polled = usePoll((api, signal) => api.session(id, signal), `session:${id}`, (detail) => (detail.session.step === 'done' ? null : EVERY_MS));
  const detail = polled.value;
  // An address that is not there is said once, in the page, not again as a failed refresh.
  const freshness = polled.missing ? null : <Freshness at={polled.at} problem={polled.problem} onRefresh={polled.refresh} />;
  if (!detail) {
    return (
      <>
        <PageHead title={`Session ${id}`} aside={freshness} />
        {polled.missing && <p className="admin-text">{`There is no session ${id} on this server.`}</p>}
      </>
    );
  }
  const { session } = detail;
  const now = Date.now();
  return (
    <>
      <PageHead title={`Session ${session.id}`} sub={`${session.studyId}, ${session.conditionId}. ${whereNow(session)}.`} aside={freshness} />
      <section className="admin-section" aria-labelledby="admin-session-title">
        <h2 id="admin-session-title" className="visually-hidden">
          About this session
        </h2>
        <Facts facts={sessionFacts(detail, now)} />
      </section>
      <section className="admin-section" aria-labelledby="admin-steps-title">
        <h2 id="admin-steps-title">Steps</h2>
        {detail.steps.length === 0 ? <p className="admin-empty">No step has been finished yet.</p> : <StepsTable steps={detail.steps} now={now} />}
      </section>
      <section className="admin-section" aria-labelledby="admin-connections-title">
        <h2 id="admin-connections-title">Connections</h2>
        {detail.connections.length === 0 ? <p className="admin-empty">None recorded.</p> : <ConnectionsTable connections={detail.connections} now={now} />}
      </section>
    </>
  );
}

function sessionFacts({ session: s }: AdminSessionDetail, now: number): Fact[] {
  const facts: Fact[] = [
    ['Where now', `${whereNow(s)}, since ${timeOf(s.stepAt, now)} (${ago(s.stepAt, now)}).`],
    ['Started', timeOf(s.createdAt, now)],
  ];
  if (s.endedAt !== null) facts.push(['Ended', `${timeOf(s.endedAt, now)}, after ${shortDuration((s.endedAt - s.createdAt) / 1000)}.`]);
  if (s.outcomeReason !== null) facts.push(['Why no group', `${upperFirst(NO_GROUP_WORDS[s.outcomeReason])}.`]);
  if (s.queueArrivedAt !== null) facts.push(['Started waiting', timeOf(s.queueArrivedAt, now)]);
  if (s.gameId) {
    facts.push([
      'Game',
      <>
        <AdminLink className="admin-id" to={{ page: 'game', id: s.gameId }}>
          {s.gameId}
        </AdminLink>
        {s.seat !== null && `, seat ${s.seat}`}
        {s.playerId && <span className="admin-quiet">{`, player ${s.playerId}`}</span>}
      </>,
    ]);
  }
  facts.push(['Quiz tries', String(s.quizAttempts)]);
  facts.push(['Link opened', `${s.opens} ${s.opens === 1 ? 'time' : 'times'}`]);
  facts.push(['Device', `${deviceWords(s)}.${s.deviceProblems.length ? ` ${s.deviceProblems.map((p) => p.message).join(' ')}` : ''}`]);
  return facts;
}

function StepsTable({ steps, now }: { steps: AdminStep[]; now: number }) {
  return (
    <TableFrame label="Steps">
      <table className="admin-table">
        <thead>
          <tr>
            <th scope="col">Step</th>
            <th scope="col">Result</th>
            <th scope="col">Saved</th>
            <th scope="col" className="admin-num">
              Took
            </th>
            <th scope="col">Data</th>
          </tr>
        </thead>
        <tbody>
          {steps.map((step, i) => (
            <tr key={`${step.step}-${i}`}>
              <td>{STEP_WORDS[step.step]}</td>
              <td>{step.result ?? ''}</td>
              <td>{timeOf(step.serverAt, now)}</td>
              <td className="admin-num">{step.shownAt !== null && step.doneAt !== null ? shortDuration((step.doneAt - step.shownAt) / 1000) : ''}</td>
              <td>
                <JsonCell value={step.data} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableFrame>
  );
}

function ConnectionsTable({ connections, now }: { connections: AdminConnection[]; now: number }) {
  return (
    <TableFrame label="Connections">
      <table className="admin-table">
        <thead>
          <tr>
            <th scope="col">Time</th>
            <th scope="col">Where</th>
            <th scope="col">What</th>
            <th scope="col">Game</th>
            <th scope="col">Detail</th>
          </tr>
        </thead>
        <tbody>
          {connections.map((c, i) => (
            <tr key={`${c.at}-${i}`}>
              <td>{timeOf(c.at, now)}</td>
              <td>{{ http: 'Pages', queue: 'Waiting room', game: 'Game' }[c.place]}</td>
              <td>{c.kind.replaceAll('_', ' ')}</td>
              <td>{c.gameId && <AdminLink className="admin-id" to={{ page: 'game', id: c.gameId }}>{c.gameId}</AdminLink>}</td>
              <td className="admin-detail">{c.detail ? JSON.stringify(c.detail) : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableFrame>
  );
}

/** A step's saved data, folded away until asked for. */
function JsonCell({ value }: { value: unknown }) {
  if (value === null || value === undefined) return null;
  return (
    <details className="admin-json admin-json--cell">
      <summary>Show</summary>
      <pre>{JSON.stringify(value, null, 2)}</pre>
    </details>
  );
}

function upperFirst(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1);
}
