// Helpers for the play site's tests: a config folder with the shipped play file and short play
// conditions, a play server (SITE=play) with fixed guard readings, and a browser that calls the
// play API as the play pages do.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ColyseusSDK } from '@colyseus/sdk';
import { ColyseusTestServer } from '@colyseus/testing';
import {
  bearer,
  GAME_TOKEN_HEADER,
  PLAY_PATHS,
  ROOMS,
  TAB_HEADER,
  type DeviceInfo,
  type LobbyOptions,
  type PlayAnswer,
  type PlayInput,
  type PlayPlace,
  type VisitResponse,
} from '@river/shared';
import { parse, stringify } from 'yaml';
import { fixedReadings } from '../../src/play/guards.js';
import type { PlayTiming } from '../../src/play/service.js';
import { REPO_CONFIG, makeConfigDir, tempDir } from '../helpers/config.js';
import { DESKTOP, newTab } from '../helpers/participants.js';
import { makeClientDir, startTestServer, type TestDirs, type TestServer, type TestServerOptions } from '../helpers/server.js';
import { watch, type Joined } from '../rooms/helpers.js';

/** A stand-in for the built play.html: its head has the title and the place for the head's tags, as the real one. */
export const PLAY_HTML = '<!doctype html><html><head><title>Clean Up</title>\n    <!-- play-head -->\n</head><body><div id="play"></div></body></html>';
/** A stand-in for the link preview picture (apps/client/public/play-preview.png). */
export const PREVIEW_PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

/** Short play conditions: a 4-second game after a 1-second countdown (points), 6 seconds (health). */
export const TEST_PLAY_CONDITIONS = {
  'play-points': { label: 'test points', group: { size: 4, min: 2 }, rounds: { durationSeconds: 4, countdownSeconds: 1 }, starvation: { enabled: false }, bots: { disclose: true, coordinate: true } },
  'play-health': { label: 'test health', group: { size: 4, min: 2 }, rounds: { durationSeconds: 6, countdownSeconds: 1 }, bots: { disclose: true, coordinate: true } },
  /** A game a test can play for a while: a minute. */
  'play-long': { label: 'test long', group: { size: 4, min: 2 }, rounds: { durationSeconds: 60, countdownSeconds: 1 }, starvation: { enabled: false }, bots: { disclose: true, coordinate: true } },
};

/** The shipped play file, with the given fields replaced (top-level blocks are merged one level deep). */
export function playFile(changes: Partial<Record<keyof PlayInput, unknown>> = {}): Record<string, unknown> {
  const shipped = parse(readFileSync(join(REPO_CONFIG, 'play', 'play.yaml'), 'utf8')) as Record<string, unknown>;
  const out: Record<string, unknown> = { ...shipped };
  for (const [key, value] of Object.entries(changes)) {
    const base = shipped[key];
    out[key] = value && typeof value === 'object' && !Array.isArray(value) && base && typeof base === 'object' && !Array.isArray(base) ? { ...base, ...value } : value;
  }
  return out;
}

/** The repository's config with the play folder: the given play file (default: the shipped one with a third "long" rule) and short conditions. */
export function playConfigDir(play: Record<string, unknown> = withLongRule(), conditions: Record<string, unknown> = TEST_PLAY_CONDITIONS): string {
  const dir = makeConfigDir();
  mkdirSync(join(dir, 'play', 'conditions'), { recursive: true });
  writeFileSync(join(dir, 'play', 'play.yaml'), stringify(play));
  for (const [id, condition] of Object.entries(conditions)) writeFileSync(join(dir, 'play', 'conditions', `${id}.yaml`), stringify({ id, ...(condition as object) }));
  return dir;
}

/** The shipped play file and a third rule, "long", for tests that need a game to run a while. */
export function withLongRule(changes: Partial<Record<keyof PlayInput, unknown>> = {}): Record<string, unknown> {
  const file = playFile(changes);
  const rules = (changes.rules as unknown[]) ?? (file.rules as unknown[]);
  return { ...file, rules: [...rules, { id: 'long', condition: 'play-long', label: 'Long', description: 'A long game for tests.' }] };
}

export function playClientDir(): string {
  const dir = makeClientDir();
  writeFileSync(join(dir, 'play.html'), PLAY_HTML);
  writeFileSync(join(dir, 'play-preview.png'), PREVIEW_PNG);
  return dir;
}

export function playDirs(play?: Record<string, unknown>): TestDirs {
  return { config: playConfigDir(play), data: tempDir('play-data'), client: playClientDir() };
}

export interface PlayServer extends TestServer {
  colyseus: ColyseusTestServer;
  readings: ReturnType<typeof fixedReadings>;
}

export interface PlayServerOptions extends Omit<TestServerOptions, 'dirs'> {
  dirs?: TestDirs;
  play?: Record<string, unknown>;
  timing?: Partial<PlayTiming>;
  pick?: (max: number) => number;
}

/** A play site (SITE=play) on a free port, with fixed guard readings the test can change. */
export async function startPlayServer(options: PlayServerOptions = {}): Promise<PlayServer> {
  const readings = fixedReadings();
  const { play, timing, pick, dirs, env, ...rest } = options;
  const server = await startTestServer({
    ...rest,
    dirs: dirs ?? playDirs(play),
    env: { SITE: 'play', ...env },
    play: { readings, ...(timing ? { timing } : {}), ...(pick ? { pick } : {}), prunePause: async () => {} },
  });
  const colyseus = new ColyseusTestServer(server.server.gameServer);
  colyseus.sdk = new ColyseusSDK(server.url);
  return { ...server, colyseus, readings };
}

export interface Reply<T> {
  status: number;
  body: T;
  headers: Headers;
}

/** One browser tab on the play site, calling its API as the play pages do. */
export class PlayBrowser {
  token: string | null = null;
  gameToken: string | null = null;
  tab = newTab();

  constructor(
    readonly server: Pick<TestServer, 'url'> & { colyseus?: ColyseusTestServer },
    readonly device: DeviceInfo = DESKTOP,
    /** Sent as X-Forwarded-For (the test server trusts the loopback proxy). */
    readonly address?: string,
  ) {}

  /** Another tab of the same browser: the same tokens, a new tab id. */
  newTab(): PlayBrowser {
    const other = new PlayBrowser(this.server, this.device, this.address);
    other.token = this.token;
    other.gameToken = this.gameToken;
    return other;
  }

  async visit(takeOver?: boolean): Promise<Reply<VisitResponse>> {
    const reply = await this.call<VisitResponse>('POST', PLAY_PATHS.visit, { tab: this.tab, device: this.device, ...(takeOver ? { takeOver } : {}) });
    if (reply.status === 200) {
      this.token = reply.body.token;
      this.keep(reply.body.place);
    }
    return reply;
  }

  place(): Promise<Reply<PlayAnswer>> {
    return this.action('GET', PLAY_PATHS.place);
  }

  solo(preset = 'people_like', rules = 'points'): Promise<Reply<PlayAnswer>> {
    return this.action('POST', PLAY_PATHS.solo, { preset, rules });
  }

  again(): Promise<Reply<PlayAnswer>> {
    return this.action('POST', PLAY_PATHS.again, {});
  }

  create(options: LobbyOptions = { size: 4, rules: 'points', fill: null }): Promise<Reply<PlayAnswer>> {
    return this.action('POST', PLAY_PATHS.lobbies, options);
  }

  join(code: string, name?: string): Promise<Reply<PlayAnswer>> {
    return this.action('POST', PLAY_PATHS.join, { code, ...(name === undefined ? {} : { name }) });
  }

  leave(): Promise<Reply<PlayAnswer>> {
    return this.action('POST', PLAY_PATHS.leave, {});
  }

  leaveGame(): Promise<Reply<PlayAnswer>> {
    return this.action('POST', PLAY_PATHS.leaveGame, {});
  }

  /** Joins the lobby room with the visitor token. */
  async lobby(): Promise<Joined> {
    return watch(await this.sdk().joinOrCreate(ROOMS.lobby, { token: this.token, tab: this.tab }));
  }

  /** Joins the game of a `game` place. */
  async game(place: PlayPlace): Promise<Joined> {
    if (place.at !== 'game') throw new Error(`Not in a game: ${JSON.stringify(place)}`);
    this.gameToken = place.token;
    return watch(await this.sdk().joinById(place.game.roomId, { token: place.token, tab: this.tab }));
  }

  async call<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply<T>> {
    const response = await fetch(`${this.server.url}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        [TAB_HEADER]: this.tab,
        ...(this.token ? { authorization: bearer(this.token) } : {}),
        ...(this.gameToken ? { [GAME_TOKEN_HEADER]: this.gameToken } : {}),
        ...(this.address ? { 'x-forwarded-for': this.address } : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : null) as T, headers: response.headers };
  }

  private async action(method: string, path: string, body?: unknown): Promise<Reply<PlayAnswer>> {
    const reply = await this.call<PlayAnswer>(method, path, body);
    if (reply.status === 200) {
      this.token = reply.body.token;
      this.keep(reply.body.place);
    }
    return reply;
  }

  private keep(place: PlayPlace): void {
    if (place.at === 'game') this.gameToken = place.token;
  }

  private sdk(): ColyseusSDK {
    if (!this.server.colyseus) throw new Error('This browser has no Colyseus client.');
    return this.server.colyseus.sdk;
  }
}

