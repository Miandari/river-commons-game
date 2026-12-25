// Everyone seated in a game, with their session, how it ended, and their results once the game
// is over. Bonuses are paid on the total over all rounds.
import type { AdminPlayer } from '@river/shared';
import { AdminLink } from '../common/AdminLink.js';
import { SeatChip } from '../common/SeatChip.js';
import { TableFrame } from '../common/TableFrame.js';
import { OUTCOME_WORDS } from '../format.js';

export function PlayersTable({ players, connected }: { players: AdminPlayer[]; connected: Map<number, boolean> }) {
  return (
    <TableFrame label="Players">
      <table className="admin-table">
        <thead>
          <tr>
            <th scope="col">Seat</th>
            <th scope="col">Player</th>
            <th scope="col">Session</th>
            <th scope="col">Outcome</th>
            <th scope="col" className="admin-num">
              Score
            </th>
            <th scope="col" className="admin-num">
              Total
            </th>
            <th scope="col" className="admin-num">
              Eaten
            </th>
            <th scope="col" className="admin-num">
              Cleaned
            </th>
            <th scope="col">At the end</th>
          </tr>
        </thead>
        <tbody>
          {players.map((p) => (
            <tr key={p.seat}>
              <td>
                <SeatChip seat={p.seat} letter={p.letter} isBot={p.isBot} connected={connected.get(p.seat) ?? true} />
              </td>
              <td className="admin-id">{p.playerId}</td>
              <td>{p.sessionId ? <AdminLink className="admin-id" to={{ page: 'session', id: p.sessionId }}>{p.sessionId}</AdminLink> : `Computer player, policy ${p.policy ?? 'not known'}`}</td>
              <td>{p.outcome ? OUTCOME_WORDS[p.outcome] : ''}</td>
              <td className="admin-num">{p.score ?? ''}</td>
              <td className="admin-num">{p.total ?? ''}</td>
              <td className="admin-num">{p.eaten ?? ''}</td>
              <td className="admin-num">{p.cleaned ?? ''}</td>
              <td>{endState(p)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableFrame>
  );
}

function endState(p: AdminPlayer): string {
  if (p.aliveAtEnd === null) return '';
  if (p.aliveAtEnd) return 'Still in';
  if (p.outRound === null || p.outT === null) return 'Out of health';
  return `Out of health in round ${p.outRound} at ${p.outT.toFixed(1)} s`;
}
