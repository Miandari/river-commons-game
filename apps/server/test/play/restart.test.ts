// A play site that shuts down with lobbies open and a friends' game running (docs/PLAY.md section
// 5, "At shutdown"): lobbies without a game close at once, Start is refused in the other, both
// members get the result and then `closed`.
import type { LobbyStarted, LobbyView, PlayResult } from '@river/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { PlayBrowser, startPlayServer, type PlayServer } from './helpers.js';

let server: PlayServer | undefined;
afterAll(async () => {
  await server?.stop();
});

describe('a play site that shuts down', () => {
  it('lets the running game finish, sends its result, then closes every lobby', async () => {
    server = await startPlayServer({ env: { DRAIN_SECONDS: '60' } });
    const kim = new PlayBrowser(server);
    await kim.visit();
    const made = await kim.create({ size: 2, rules: 'points', fill: null });
    const code = made.body.place.at === 'lobby' ? made.body.place.code : '';
    const kimLobby = await kim.lobby();
    const sam = new PlayBrowser(server);
    await sam.visit();
    await sam.join(code, 'Sam');
    const samLobby = await sam.lobby();
    samLobby.room.send('ready', { ready: true });
    await kimLobby.inbox.first<LobbyView>('lobby', (v) => v.canStart && v.places.length === 2 && (v.places[1] as { ready?: boolean }).ready === true);
    kimLobby.room.send('start', {});
    const started = await kimLobby.inbox.first<LobbyStarted>('started');
    const game = await kim.game({ at: 'game', mode: 'friends', ...started });

    const lee = new PlayBrowser(server);
    await lee.visit();
    await lee.create();
    const leeLobby = await lee.lobby();
    await leeLobby.inbox.first('lobby');

    const stopping = server.server.stop();
    expect(await leeLobby.inbox.first('closed')).toEqual({ why: 'restarting', message: 'The group closed because the site was updated. You can make a new one.' });
    // Start is taken once a second per connection.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    kimLobby.room.send('start', {});
    expect(await kimLobby.inbox.first('start_refused')).toMatchObject({ why: 'restarting' });
    expect((await new PlayBrowser(server).solo()).body).toMatchObject({ error: 'play_closed', why: 'restarting' });
    expect((await new PlayBrowser(server).visit()).body.playClosed).toBe('restarting');

    await game.inbox.first('end');
    const results = await Promise.all([kimLobby, samLobby].map((l) => l.inbox.first<{ result: PlayResult }>('result')));
    expect(results.map((r) => r.result.you)).toEqual([1, 2]);
    expect(await kimLobby.inbox.first('closed')).toMatchObject({ why: 'restarting' });
    const order = kimLobby.inbox.messages.map((m) => m.type).filter((t) => t === 'result' || t === 'closed');
    expect(order).toEqual(['result', 'closed']);
    // `place` answering with the result while HTTP is still up is checked in service.test.ts: here
    // the HTTP server closes as soon as the drain has nothing left to wait for.
    await stopping;
  });
});
