// The field for the admin tests: PixiJS cannot draw in jsdom, so the spectator view says which
// room it was given instead.
import type { SpectatorFieldProps } from '../../src/field/index.js';

/** Every map and settings object the spectator view was drawn with, in order. */
export const drawnWith: { map: object; settings: object }[] = [];

export function SpectatorField({ room, map, settings }: SpectatorFieldProps) {
  drawnWith.push({ map, settings });
  return <div data-testid="spectator-field" data-room={room.roomId} data-map={map.id} />;
}

export function playerColour(_seat: number) {
  return { body: '#7488f0', shade: '#5a6dd4', ink: '#141a3a' };
}

export const PLAYER_COLOURS = [playerColour(1)];

/** The real one starts loading the field's chunk; there is none here. */
export function prefetchField(): Promise<void> {
  return Promise.resolve();
}
