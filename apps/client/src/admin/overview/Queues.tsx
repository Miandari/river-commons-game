// The people waiting for a group, per study and condition: how many are here of how many a game
// needs, what happens when a wait runs out, the ready check if one is on, and each person's wait
// with when it runs out.
import type { AdminQueue, AdminQueueMember } from '@river/shared';
import { AdminLink } from '../common/AdminLink.js';
import { TableFrame } from '../common/TableFrame.js';
import { QUEUE_STATE_WORDS, SHORTFALL_WORDS, shortDuration } from '../format.js';

export function Queues({ queues, serverTime }: { queues: AdminQueue[]; serverTime: number }) {
  const waiting = queues.reduce((sum, q) => sum + q.members.length, 0);
  return (
    <section className="admin-section" aria-labelledby="admin-queues-title">
      <h2 id="admin-queues-title">{waiting === 0 ? 'Nobody waiting' : waiting === 1 ? '1 person waiting' : `${waiting} people waiting`}</h2>
      {waiting === 0 ? (
        <p className="admin-empty">People appear here when they finish the practice round.</p>
      ) : (
        <ul className="admin-cards">
          {queues
            .filter((q) => q.members.length > 0)
            .map((queue) => (
              <QueueCard key={`${queue.studyId}/${queue.conditionId}`} queue={queue} serverTime={serverTime} />
            ))}
        </ul>
      )}
    </section>
  );
}

function QueueCard({ queue, serverTime }: { queue: AdminQueue; serverTime: number }) {
  const label = `${queue.studyId}, ${queue.conditionId}`;
  const check = queue.readyCheck;
  const inCheck = queue.members.filter((m) => m.state === 'checking');
  const confirmed = inCheck.filter((m) => m.confirmed).length;
  return (
    <li className="admin-card">
      <div className="admin-card-head">
        <span className="admin-card-title">{label}</span>
        <span className="admin-card-state">{`${queue.members.length} of ${queue.needed} here`}</span>
      </div>
      <p className="admin-card-line">{`After ${shortDuration(queue.maxWaitSeconds)} of waiting, ${SHORTFALL_WORDS[queue.onShortfall]}.`}</p>
      {check && (
        <p className="admin-card-line">
          {`Ready check on, ${shortDuration(Math.max(0, (check.endsAt - serverTime) / 1000))} left. ${confirmed} of ${inCheck.length} confirmed.`}
        </p>
      )}
      <TableFrame label={`Waiting for ${label}`}>
        <table className="admin-table admin-table--inner">
          <thead>
            <tr>
              <th scope="col">Session</th>
              <th scope="col" className="admin-num">
                Waited
              </th>
              <th scope="col">Wait runs out</th>
              <th scope="col">Where</th>
              <th scope="col">Connection</th>
            </tr>
          </thead>
          <tbody>
            {queue.members.map((member) => (
              <tr key={member.sessionId}>
                <td>
                  <AdminLink className="admin-id" to={{ page: 'session', id: member.sessionId }}>
                    {member.sessionId}
                  </AdminLink>
                </td>
                <td className="admin-num">{shortDuration(member.waitedSeconds)}</td>
                <td>{waitRunsOut(member, queue, serverTime)}</td>
                <td>{member.state === 'checking' && member.confirmed ? 'Confirmed' : QUEUE_STATE_WORDS[member.state]}</td>
                <td className={member.connected ? undefined : 'admin-warn'}>{member.connected ? 'Connected' : 'Away'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableFrame>
    </li>
  );
}

/** "in 3 min 12 s", or "Now" once the limit has passed (short, so the table fits beside the live games). */
export function waitRunsOut(member: AdminQueueMember, queue: AdminQueue, serverTime: number): string {
  const left = (member.arrivedAt + queue.maxWaitSeconds * 1000 - serverTime) / 1000;
  return left < 1 ? 'Now' : `in ${shortDuration(left)}`;
}
