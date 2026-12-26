// The lobby room (docs/PLAY.md section 5): each friends' lobby member's connection, the queue
// room's twin. The browser joins with its visitor token; the lobby comes from the visitor, never
// from anything the browser says. Every connection is handed to the PlayService.
import { CloseCode, Room, type Client, type RoomException, type RoomMethodName } from '@colyseus/core';
import { JoinOptionsSchema, LOBBY_CLIENT_MESSAGES, type LobbyClientMessage } from '@river/shared';
import { UNREADABLE } from '../http/errors.js';
import type { Logger } from '../log.js';
import { checked, logRoomError } from '../rooms/errors.js';
import { TokenBucket } from '../rooms/limits.js';
import { fail } from '../sessions/errors.js';
import type { LobbyAuth, LobbyLink, PlayService } from './service.js';

export interface LobbyRoomOptions {
  /** Given by the room definition's options; a browser cannot replace it. */
  play: PlayService;
  log: Logger;
}

interface Auth extends LobbyAuth {
  tab: string;
}

/** A dropped connection may come back for this long (the browser also joins again by itself). */
export const LOBBY_RECONNECT_SECONDS = 20;
const MESSAGES_PER_SECOND = 20;

/** How many of each message a connection may send: a token bucket per type (per second, burst). */
const RATES: Record<LobbyClientMessage, { perSecond: number; burst: number }> = {
  name: { perSecond: 1, burst: 3 },
  options: { perSecond: 2, burst: 2 },
  ready: { perSecond: 2, burst: 2 },
  start: { perSecond: 1, burst: 1 },
  remove: { perSecond: 1, burst: 1 },
  allow: { perSecond: 1, burst: 1 },
};

export class LobbyRoom extends Room {
  override maxMessagesPerSecond = MESSAGES_PER_SECOND;
  private options!: LobbyRoomOptions;
  private readonly links = new Map<string, { link: LobbyLink; buckets: Map<LobbyClientMessage, TokenBucket> }>();

  override onCreate(options: LobbyRoomOptions): void {
    this.options = options;
    for (const type of LOBBY_CLIENT_MESSAGES) this.onMessage(type, (client, payload: unknown) => this.guard('onMessage', () => this.receive(client, type, payload)));
    // Anything else is dropped, without closing the connection.
    this.onMessage('*', () => {});
  }

  override onAuth(_client: Client, options: unknown): Auth {
    return checked(() => {
      const join = JoinOptionsSchema.safeParse(options);
      if (!join.success) throw fail('invalid', { message: UNREADABLE });
      return { ...this.options.play.forLobby(join.data.token, join.data.tab), tab: join.data.tab };
    });
  }

  override onJoin(client: Client): void {
    const auth = client.auth as Auth;
    this.guard('onJoin', () => this.options.play.attach(auth, this.linkFor(client, auth.tab)));
  }

  override onDrop(client: Client): void {
    // First, so that nothing below can keep the browser from coming back.
    this.allowReconnection(client, LOBBY_RECONNECT_SECONDS).catch(() => {});
    const auth = client.auth as Auth;
    const held = this.links.get(client.sessionId);
    if (held) this.guard('onDrop', () => this.options.play.detach(auth, held.link));
  }

  override onReconnect(client: Client): void {
    const auth = client.auth as Auth;
    // Another tab may have taken the lobby while this one was away, or the visitor left it.
    checked(() => this.options.play.recheck(auth, auth.tab));
    this.guard('onReconnect', () => this.options.play.attach(auth, this.linkFor(client, auth.tab)));
  }

  override onLeave(client: Client): void {
    const auth = client.auth as Auth | undefined;
    const held = this.links.get(client.sessionId);
    this.links.delete(client.sessionId);
    if (auth && held) this.guard('onLeave', () => this.options.play.detach(auth, held.link));
  }

  override onUncaughtException(error: RoomException, method: RoomMethodName): void {
    logRoomError(this.options.log, `Lobby room ${this.roomId}`, error, method);
  }

  private receive(client: Client, type: LobbyClientMessage, payload: unknown): void {
    const auth = client.auth as Auth | undefined;
    const held = this.links.get(client.sessionId);
    if (!auth || !held) return;
    let bucket = held.buckets.get(type);
    if (!bucket) held.buckets.set(type, (bucket = new TokenBucket(RATES[type].perSecond, performance.now(), RATES[type].burst)));
    if (!bucket.take(performance.now())) return;
    this.options.play.message(auth, held.link, type, payload);
  }

  /**
   * Colyseus calls onLeave and the message handlers outside its own error handling: an error
   * thrown there would be an unhandled rejection, which stops the whole server. Log it instead.
   */
  private guard(method: string, run: () => void): void {
    try {
      run();
    } catch (error) {
      this.options.log.error(`Lobby room ${this.roomId}: ${method} failed`, error);
    }
  }

  private linkFor(client: Client, tab: string): LobbyLink {
    const link: LobbyLink = {
      tab,
      send: (type, payload) => client.send(type, payload),
      close: (notice) => {
        // The notice goes out before the close frame, so the browser knows not to join again.
        if (notice) client.send('notice', notice);
        client.leave(CloseCode.CONSENTED);
      },
    };
    this.links.set(client.sessionId, { link, buckets: new Map() });
    return link;
  }
}
