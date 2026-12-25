// The HTTP server is shared by Express and Colyseus: a room defined on the running server is
// joined over WebSocket on the same port as the API, and sends plain JSON messages.
import { Room as ServerRoom, type Client as RoomClient } from '@colyseus/core';
import { Client } from '@colyseus/sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestServer, type TestServer } from '../helpers/server.js';
import { httpParticipant } from '../helpers/sessions.js';

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
});
afterAll(async () => {
  await server?.stop();
});

/** A room that checks the session like the queue room will, and echoes messages. */
class EchoRoom extends ServerRoom {
  static sessions: TestServer['deps']['sessions'];

  override onAuth(_client: RoomClient, options: { token: string; tab: string }) {
    return EchoRoom.sessions.forQueue(options.token, options.tab);
  }

  override onCreate() {
    this.onMessage('ping', (client, message: { n: number }) => client.send('pong', { n: message.n + 1, sessionId: client.auth.sessionId }));
  }
}

describe('a Colyseus room on the shared server', () => {
  it('is joined over WebSocket with a session token and exchanges JSON messages', async () => {
    EchoRoom.sessions = server.deps.sessions;
    server.server.gameServer.define('echo', EchoRoom);
    const p = await httpParticipant(server, 't-quick');

    const client = new Client(server.url);
    const room = await client.joinOrCreate('echo', { token: p.token, tab: p.tab });
    const pong = new Promise<unknown>((resolve) => room.onMessage('pong', resolve));
    room.send('ping', { n: 1 });
    expect(await pong).toEqual({ n: 2, sessionId: p.sessionId });
    await room.leave();

    await expect(client.joinOrCreate('echo', { token: p.token, tab: 'an-old-tab' })).rejects.toThrow('The study is now open in another tab or window.');
  });
});
