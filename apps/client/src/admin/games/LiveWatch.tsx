// The live part of a game page: the field as a spectator sees it, and beside it where the game is
// and how each player is doing now.
import { useEffect } from 'react';
import type { MapDef, Settings } from '@river/engine';
import type { AdminLiveGame, GameSnapshot } from '@river/shared';
import { SpectatorField } from '../../field/index.js';
import { Button } from '../../ui/Button.js';
import { AdminLink } from '../common/AdminLink.js';
import { SeatChip } from '../common/SeatChip.js';
import { count, phaseLine } from '../format.js';
import { useSpectator } from './useSpectator.js';

export interface LiveWatchProps {
  live: AdminLiveGame;
  serverTime: number;
  map: MapDef;
  settings: Settings;
  /** The live view stopped: time to ask the server whether the game is over. */
  onEnded(): void;
}

export function LiveWatch({ live, serverTime, map, settings, onEnded }: LiveWatchProps) {
  return (
    <section className="admin-watch" aria-labelledby="admin-watch-title">
      <h2 id="admin-watch-title" className="visually-hidden">
        Live view
      </h2>
      {live.watch ? <Watching roomId={live.watch.roomId} live={live} map={map} settings={settings} onEnded={onEnded} /> : <NoView live={live} serverTime={serverTime} />}
    </section>
  );
}

function Watching({ roomId, live, map, settings, onEnded }: Omit<LiveWatchProps, 'serverTime'> & { roomId: string }) {
  const { view, retry } = useSpectator(roomId);
  useEffect(() => {
    if (view.kind === 'ended') onEnded();
  }, [view.kind, onEnded]);

  const snapshot = view.kind === 'watching' ? view.snapshot : null;
  return (
    <div className="admin-watch-grid">
      <div className="admin-watch-field">
        {view.kind === 'watching' ? (
          <>
            <SpectatorField map={map} settings={settings} room={view.room} />
            <p role="status" className={view.dropped ? 'admin-watch-dropped' : 'visually-hidden'}>
              {view.dropped ? 'The connection to the game dropped. Getting it back.' : ''}
            </p>
          </>
        ) : (
          <div className="admin-watch-box" role="status">
            <p>{view.kind === 'joining' ? 'Joining the game to watch it.' : view.message}</p>
            {(view.kind === 'failed' || (view.kind === 'ended' && view.canWatchAgain)) && (
              <Button small onClick={retry}>
                {view.kind === 'failed' ? 'Try again' : 'Watch again'}
              </Button>
            )}
          </div>
        )}
      </div>
      <SeatsNow live={live} snapshot={snapshot} />
    </div>
  );
}

/** A running game whose room offers no spectator view: only the words. */
function NoView({ live, serverTime }: { live: AdminLiveGame; serverTime: number }) {
  return (
    <div className="admin-watch-grid">
      <div className="admin-watch-field">
        <div className="admin-watch-box">
          <p>{`${phaseLine(live, serverTime)}. This game cannot be watched live.`}</p>
        </div>
      </div>
      <SeatsNow live={live} snapshot={null} />
    </div>
  );
}

function SeatsNow({ live, snapshot }: { live: AdminLiveGame; snapshot: GameSnapshot | null }) {
  const onField = new Map(snapshot?.players.map((p) => [p.seat, p]));
  return (
    <div className="admin-watch-side">
      <h3>Players now</h3>
      <ul className="admin-now-seats">
        {live.seats.map((seat) => {
          const player = onField.get(seat.seat);
          const frozen = player?.frozen && player.alive;
          return (
            <li key={seat.seat}>
              <SeatChip seat={seat.seat} letter={seat.letter} isBot={seat.isBot} connected={seat.connected} out={player ? !player.alive : false} />
              <span className="admin-now-seat-words">
                {seat.isBot ? `Policy ${seat.policy ?? 'not known'}` : <AdminLink to={{ page: 'session', id: seat.sessionId! }}>{seat.sessionId}</AdminLink>}
                {frozen && <span className="admin-now-seat-state">, cannot move</span>}
              </span>
            </li>
          );
        })}
      </ul>
      {snapshot && <p className="admin-watch-tick">{`Tick ${count(snapshot.tick)}, ${snapshot.t.toFixed(1)} s into round ${snapshot.round}.`}</p>}
    </div>
  );
}
