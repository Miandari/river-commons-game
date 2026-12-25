// The queue room (SPEC 9 "Waiting"): the connection of each waiting browser. The browser joins
// with its session token; the server picks the queue from the session (study and condition),
// never from anything else the browser says. The queues themselves live in the QueueService.
import { CloseCode, Room, type Client, type RoomException, type RoomMethodName } from '@colyseus/core';
import { JoinOptionsSchema, QUEUE_CLIENT_MESSAGES, type QueueClientMessage } from '@river/shared';
import { UNREADABLE } from '../../http/errors.js';
import { fail } from '../../sessions/errors.js';
import type { QueueEntry, SessionService } from '../../sessions/service.js';
import type { Logger } from '../../log.js';
import { checked, logRoomError } from '../errors.js';
import type { QueueLink } from './queue.js';
import type { QueueService } from './service.js';

export interface QueueRoomOptions {
  /** Given by registerRooms (the room definition's options); a browser cannot replace it. */
  queues: QueueService;
  sessions: SessionService;
  log: Logger;
}

interface QueueAuth {
  entry: QueueEntry;
  tab: string;
}

/** A dropped connection may come back for this long (the browser also joins again by itself). */
const RECONNECT_SECONDS = 20;
const MESSAGES_PER_SECOND = 20;

export class QueueRoom extends Room {
  override maxMessagesPerSecond = MESSAGES_PER_SECOND;
  private options!: QueueRoomOptions;
  /** This room's connections, by Colyseus session id. */
  private readonly links = new Map<string, QueueLink>();

  override onCreate(options: QueueRoomOptions): void {
    this.options = options;
    for (const type of QUEUE_CLIENT_MESSAGES) this.onMessage(type, (client) => this.receive(client, type));
    // Anything else is dropped, without closing the connection.
    this.onMessage('*', () => {});
  }

  override onAuth(_client: Client, options: unknown): QueueAuth {
    return checked(() => {
      const join = JoinOptionsSchema.safeParse(options);
      if (!join.success) throw fail('invalid', { message: UNREADABLE });
      return { entry: this.options.sessions.forQueue(join.data.token, join.data.tab), tab: join.data.tab };
    });
  }

  override onJoin(client: Client): void {
    const { entry, tab } = client.auth as QueueAuth;
    this.options.queues.join(entry, this.linkFor(client, tab));
  }

  override onDrop(client: Client, code?: number): void {
    const { entry } = client.auth as QueueAuth;
    // First, so that nothing below can keep the browser from coming back.
    this.allowReconnection(client, RECONNECT_SECONDS).catch(() => {});
    const link = this.links.get(client.sessionId);
    if (link) this.guard('onDrop', () => this.options.queues.drop(entry, link, code));
  }

  override onReconnect(client: Client): void {
    const { entry, tab } = client.auth as QueueAuth;
    checked(() => {
      if (!this.options.sessions.isCurrentTab(entry.sessionId, tab)) throw fail('taken_over');
    });
    this.options.queues.rejoin(entry, this.linkFor(client, tab));
  }

  override onLeave(client: Client, code?: number): void {
    const auth = client.auth as QueueAuth | undefined;
    const link = this.links.get(client.sessionId);
    this.links.delete(client.sessionId);
    if (auth && link) this.guard('onLeave', () => this.options.queues.close(auth.entry, link, code));
  }

  override onUncaughtException(error: RoomException, method: RoomMethodName): void {
    logRoomError(this.options.log, `Queue room ${this.roomId}`, error, method);
  }

  private receive(client: Client, type: QueueClientMessage): void {
    const auth = client.auth as QueueAuth | undefined;
    const link = this.links.get(client.sessionId);
    if (auth && link) this.options.queues.message(auth.entry, link, type);
  }

  /**
   * Colyseus calls onLeave (and so onDrop's caller) outside its own error handling: an error
   * thrown there would be an unhandled rejection, which stops the whole server. Log it instead.
   */
  private guard(method: string, run: () => void): void {
    try {
      run();
    } catch (error) {
      this.options.log.error(`Queue room ${this.roomId}: ${method} failed`, error);
    }
  }

  private linkFor(client: Client, tab: string): QueueLink {
    const link: QueueLink = {
      tab,
      send: (type, payload) => client.send(type, payload),
      close: (notice) => {
        // The notice goes out before the close frame, so the browser knows not to join again.
        if (notice) client.send('notice', notice);
        client.leave(CloseCode.CONSENTED);
      },
    };
    this.links.set(client.sessionId, link);
    return link;
  }
}
