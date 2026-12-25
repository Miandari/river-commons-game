// The admin pages against the mock admin server (dev/admin-mock-server.ts), with live games played
// by the engine in the page (dev/field-sim-server.ts), so every page can be seen and screenshotted
// without a server. Open /dev/admin.html; pages are addressed by the hash (#/games/<id>).
// Parameters: signedIn=0 starts at the sign-in screen; down=1 starts with the server unreachable.
// window.adminHarness.server is the mock server (set .down to cut it off).
import '../src/app/styles.js';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { Room } from '@colyseus/sdk';
import { botInputs, expandSettings, step, type SeatSpec, type SettingsInput } from '@river/engine';
import { AdminApp } from '../src/admin/index.js';
import type { AdminDeps } from '../src/admin/deps.js';
import { hashSource } from '../src/admin/router.js';
import { saveToken } from '../src/admin/token.js';
import { FIXTURE_MAP, FIXTURE_SETTINGS } from './admin-fixtures.js';
import { MockAdminServer } from './admin-mock-server.js';
import { GOOD_NETWORK, SimServer } from './field-sim-server.js';

declare global {
  interface Window {
    adminHarness?: { server: MockAdminServer; saved: string[] };
  }
}

const params = new URLSearchParams(location.search);
const server = new MockAdminServer({ latencyMs: 60, exportPieces: 8, exportPieceMs: 250 });
server.down = params.get('down') === '1';
const saved: string[] = [];
window.adminHarness = { server, saved };
if (params.get('signedIn') !== '0') saveToken(sessionStorage, server.token);

/**
 * The live games of the fixtures, played by bots standing in for the people (not labelled, so the
 * field looks as it would). Seat 2 of the first game is a person who is away, so they starve.
 * Each starts as far in as the fixtures say: 108 s of play, and the start of a countdown.
 */
const LIVE: Record<string, { condition: string; seats: SeatSpec[]; playedSeconds: number }> = {
  r8Kd2aQx: {
    condition: 'starvation-2024',
    seats: [{ seat: 1, bot: { policy: 'human_like' } }, { seat: 2 }, { seat: 3, bot: { policy: 'cleaner', hungerBelow: 12 } }, { seat: 4, bot: { policy: 'human_like' } }],
    playedSeconds: 113,
  },
  b3Tq9LmZ: {
    condition: 'points-2023',
    seats: [1, 2, 3, 4].map((seat) => ({ seat, bot: { policy: seat === 4 ? 'cleaner' : 'greedy' } })),
    playedSeconds: 1,
  },
};

function watchGame(roomId: string): Promise<Room> {
  const game = LIVE[roomId];
  if (!game) return Promise.reject(new Error('This game is over.'));
  const settings = expandSettings({ ...(FIXTURE_SETTINGS[game.condition]! as SettingsInput), bots: { disclose: false } });
  const sim = new SimServer({ settings, map: FIXTURE_MAP, seats: game.seats, seed: 11, seat: 1, network: GOOD_NETWORK });
  for (let tick = 0; tick < game.playedSeconds * sim.state.settings.tickRate; tick++) step(sim.state, botInputs(sim.state));
  const room = sim.spectate();
  sim.start();
  const leave = room.leave.bind(room);
  room.leave = () => {
    sim.stop();
    return leave();
  };
  return Promise.resolve(room as unknown as Room);
}

const deps: AdminDeps = {
  fetch: server.fetch,
  watchGame,
  storage: sessionStorage,
  routes: hashSource(),
  save: (_file, name) => saved.push(name),
};

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AdminApp deps={deps} />
  </StrictMode>,
);
