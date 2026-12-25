// The games running now: where each one is, who is in it and who is away, and the way to watch.
import type { AdminLiveGame } from '@river/shared';
import { AdminLink } from '../common/AdminLink.js';
import { SeatChip } from '../common/SeatChip.js';
import { ago, count, phaseLine, timeOf } from '../format.js';

export function LiveGames({ games, serverTime }: { games: AdminLiveGame[]; serverTime: number }) {
  return (
    <section className="admin-section" aria-labelledby="admin-live-title">
      <h2 id="admin-live-title">{games.length === 0 ? 'No games running' : games.length === 1 ? '1 game running' : `${games.length} games running`}</h2>
      {games.length === 0 ? (
        <p className="admin-empty">Games appear here when a group starts.</p>
      ) : (
        <ul className="admin-cards">
          {games.map((game) => (
            <LiveGameCard key={game.gameId} game={game} serverTime={serverTime} />
          ))}
        </ul>
      )}
    </section>
  );
}

function LiveGameCard({ game, serverTime }: { game: AdminLiveGame; serverTime: number }) {
  const people = game.seats.filter((s) => !s.isBot);
  const connected = people.filter((s) => s.connected).length;
  return (
    <li className="admin-card">
      <div className="admin-card-head">
        <AdminLink className="admin-card-title" to={{ page: 'game', id: game.gameId }}>
          {game.gameId}
        </AdminLink>
        <span className="admin-card-state">{phaseLine(game, serverTime)}</span>
      </div>
      <p className="admin-card-line">
        {`${game.studyId}, ${game.conditionId}. Started ${timeOf(game.startedAt, serverTime)}. Tick ${count(game.tick)}.`}
      </p>
      <ul className="admin-seats" aria-label="Players">
        {game.seats.map((seat) => (
          <li key={seat.seat}>
            <SeatChip seat={seat.seat} letter={seat.letter} isBot={seat.isBot} connected={seat.connected} />
          </li>
        ))}
      </ul>
      <div className="admin-card-foot">
        <span>{`${connected} of ${people.length} ${people.length === 1 ? 'person' : 'people'} connected. Updated ${ago(game.updatedAt, serverTime)}.`}</span>
        {game.watch && <AdminLink to={{ page: 'game', id: game.gameId }}>Watch</AdminLink>}
      </div>
    </li>
  );
}
