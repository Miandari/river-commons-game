// The field as a researcher watching a live game sees it: everyone drawn from the room's state
// messages, about 100 ms in the past, with every player's letter. No HUD numbers: spectators get
// no private view.
import { useEffect, useState } from 'react';
import type { FxEvent, GameSnapshot } from '@river/shared';
import { clockText } from '../game/hud/model.js';
import { NetGame } from '../game/net-game.js';
import { FieldCanvas } from './FieldCanvas.js';
import { height, FIELD_MARGINS, width } from './geometry.js';
import type { SpectatorFieldProps } from './index.js';
import { FieldStage } from './pixi/stage.js';
import './field.css';

export function SpectatorField({ map, settings, room }: SpectatorFieldProps) {
  const [game, setGame] = useState<NetGame | null>(null);
  const [status, setStatus] = useState<GameSnapshot | null>(null);

  useEffect(() => {
    const watched = new NetGame({ settings, map, seat: null });
    let shownSecond = -1;
    const stopState = room.onMessage('state', (snapshot: GameSnapshot) => {
      watched.onState(snapshot, performance.now());
      // The caption changes once a second at most.
      const second = snapshot.ticksLeft === null ? -2 : Math.ceil(snapshot.ticksLeft / snapshot.tickRate);
      if (second !== shownSecond) {
        shownSecond = second;
        setStatus(snapshot);
      }
    });
    const stopFx = room.onMessage('fx', (message: { events: FxEvent[] }) => watched.onFx(message.events));
    setGame(watched);
    return () => {
      stopState();
      stopFx();
      setGame(null);
    };
  }, [room, map, settings]);

  const view = FieldStage.viewOf(map, settings.sizes.playerRadius, FIELD_MARGINS);
  return (
    <div className="rc-spectator">
      <div className="rc-spectator-field" style={{ aspectRatio: `${width(view)} / ${height(view)}` }}>
        <FieldCanvas map={map} settings={settings} source={game} />
      </div>
      <p className="rc-spectator-status" aria-live="off">
        {status ? caption(status) : 'Waiting for the game.'}
      </p>
    </div>
  );
}

function caption(s: GameSnapshot): string {
  const round = s.rounds > 1 ? `Round ${s.round} of ${s.rounds}. ` : '';
  const left = s.ticksLeft === null ? '' : ` ${clockText(Math.ceil(s.ticksLeft / s.tickRate))} left.`;
  const phase = { countdown: 'Counting down.', playing: 'Playing.', break: 'Break between rounds.', ended: 'The game is over.' }[s.phase];
  return `${round}${phase}${s.phase === 'ended' ? '' : left}`;
}
