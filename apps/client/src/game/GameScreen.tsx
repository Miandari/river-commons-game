// The live game against the real server: joins the Colyseus room on the ticket with the session
// token, and lets GameView do the rest.
import type { Room } from '@colyseus/sdk';
import { useCallback } from 'react';
import type { GameScreenProps } from '../field/index.js';
import { colyseus } from '../net/client.js';
import { gameDebug } from './debug.js';
import { GameView } from './GameView.js';
import { dropSocket, type RoomLike } from './room.js';

export function GameScreen({ config, ticket, auth, onEnd, onNotice, onRefused, checkSession, continueLabel, names, leave, outLeave, growthNote, playLabels, startNote }: GameScreenProps) {
  const join = useCallback(
    async () => fromColyseus(await colyseus().joinById(ticket.roomId, { token: auth.token, tab: auth.tab })),
    [ticket.roomId, auth.token, auth.tab],
  );
  return (
    <GameView
      settings={config.condition.settings}
      map={config.condition.map}
      audio={config.audio.enabled}
      seat={ticket.seat}
      join={join}
      onEnd={onEnd}
      onNotice={onNotice}
      onRefused={onRefused}
      {...(checkSession ? { checkSession } : {})}
      {...(continueLabel ? { continueLabel } : {})}
      {...(names ? { names } : {})}
      {...(leave ? { leave } : {})}
      {...(outLeave ? { outLeave } : {})}
      {...(growthNote ? { growthNote } : {})}
      {...(playLabels ? { playLabels } : {})}
      {...(startNote ? { startNote } : {})}
      {...gameDebug()}
    />
  );
}

/** The game's view of a Colyseus Room. */
export function fromColyseus(room: Room): RoomLike {
  return {
    roomId: room.roomId,
    onMessage: (type, callback) => room.onMessage(type, callback as (payload: unknown) => void),
    send: (type, payload) => room.send(type, payload),
    leave: (consented) => room.leave(consented),
    onLeave: (callback) => room.onLeave(callback),
    onDrop: (callback) => room.onDrop(callback),
    onReconnect: (callback) => room.onReconnect(callback),
    removeAllListeners: () => room.removeAllListeners(),
    dropConnection: () => dropSocket(room),
    reconnection: room.reconnection,
  };
}
