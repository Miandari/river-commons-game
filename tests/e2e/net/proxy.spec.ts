// The chaos proxy itself: the delay it adds stays in its range and keeps order, the bandwidth
// limit holds, a stall holds everything and keeps the connection, a cut loses what was in flight
// and closes both sides, refusals close new connections, a quiet link holds every byte and every
// close until it comes back (then delivers or resets), and WebSocket upgrades are labelled.
import { expect, test } from '@playwright/test';
import { createServer, connect, type Server, type Socket } from 'node:net';
import { ChaosProxy, CLEAN, SPEC_LINK } from './proxy.js';
import { netPort } from './server.js';

const ECHO_PORT = netPort(9);
const PROXY_PORT = netPort(8);

let echo: Server;
const serverSockets = new Set<Socket>();
/** What each of the echo server's sockets received. */
const heard = new Map<Socket, string>();

test.beforeAll(async () => {
  echo = createServer({ allowHalfOpen: true }, (socket) => {
    serverSockets.add(socket);
    heard.set(socket, '');
    socket.on('close', () => serverSockets.delete(socket));
    socket.on('error', () => undefined);
    socket.on('data', (data) => {
      heard.set(socket, heard.get(socket)! + data.toString());
      if (socket.writable) socket.write(data);
    });
    socket.on('end', () => socket.end());
  });
  await new Promise<void>((resolve) => echo.listen(ECHO_PORT, '127.0.0.1', resolve));
});

test.afterAll(async () => {
  for (const s of serverSockets) s.destroy();
  await new Promise<void>((resolve) => echo.close(() => resolve()));
});

async function withProxy<T>(shape: typeof CLEAN, run: (proxy: ChaosProxy) => Promise<T>): Promise<T> {
  const proxy = new ChaosProxy(PROXY_PORT, { host: '127.0.0.1', port: ECHO_PORT }, shape);
  await proxy.start();
  try {
    return await run(proxy);
  } finally {
    await proxy.stop();
  }
}

function open(): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port: PROXY_PORT }, () => resolve(socket));
    socket.setNoDelay(true);
    socket.once('error', reject);
  });
}

/** Sends numbered lines and resolves with each line's round trip, in the order they came back. */
async function roundTrips(socket: Socket, count: number, gapMs: number): Promise<Array<{ n: number; ms: number }>> {
  const sent = new Map<number, number>();
  const back: Array<{ n: number; ms: number }> = [];
  let buffer = '';
  const done = new Promise<void>((resolve) => {
    socket.on('data', (data) => {
      buffer += data.toString();
      let i: number;
      while ((i = buffer.indexOf('\n')) >= 0) {
        const n = Number(buffer.slice(0, i));
        buffer = buffer.slice(i + 1);
        back.push({ n, ms: performance.now() - sent.get(n)! });
        if (back.length === count) resolve();
      }
    });
  });
  for (let n = 0; n < count; n++) {
    sent.set(n, performance.now());
    socket.write(`${n}\n`);
    await new Promise((r) => setTimeout(r, gapMs));
  }
  await done;
  return back;
}

test('150 +- 50 ms each way: round trips between 200 and 400 ms, order kept', async () => {
  await withProxy(SPEC_LINK, async () => {
    const socket = await open();
    const trips = await roundTrips(socket, 150, 15);
    socket.destroy();
    expect(trips.map((t) => t.n)).toEqual([...Array(150).keys()]);
    const ms = trips.map((t) => t.ms).sort((a, b) => a - b);
    expect(ms[0]!).toBeGreaterThanOrEqual(198);
    expect(ms[ms.length - 1]!).toBeLessThan(430);
    // Uniform jitter each way, then the order kept: the middle sits around 300 ms or a little above.
    const median = ms[Math.floor(ms.length / 2)]!;
    expect(median).toBeGreaterThan(260);
    expect(median).toBeLessThan(370);
  });
});

test('a bandwidth limit slows a large transfer to that rate', async () => {
  await withProxy({ ...CLEAN, bandwidth: 100_000 }, async () => {
    const socket = await open();
    const size = 200_000;
    let got = 0;
    const started = performance.now();
    const done = new Promise<void>((resolve) =>
      socket.on('data', (d) => {
        got += d.length;
        if (got >= size) resolve();
      }),
    );
    socket.write(Buffer.alloc(size, 7));
    await done;
    const seconds = (performance.now() - started) / 1000;
    socket.destroy();
    // 2 s up and the echo back pipelined behind it: at least 2 s, not much more than 4.
    expect(seconds).toBeGreaterThan(1.9);
    expect(seconds).toBeLessThan(4.5);
  });
});

test('a stall holds everything for its length and keeps the connection open', async () => {
  await withProxy(CLEAN, async (proxy) => {
    const socket = await open();
    await roundTrips(socket, 3, 5);
    socket.removeAllListeners('data');
    proxy.stall(1200);
    const trips = await roundTrips(socket, 5, 50);
    expect(socket.destroyed).toBe(false);
    // The first was held the whole stall, the last a little less (it was sent 200 ms later).
    expect(trips[0]!.ms).toBeGreaterThan(1150);
    expect(trips[4]!.ms).toBeGreaterThan(900);
    expect(trips.map((t) => t.n)).toEqual([0, 1, 2, 3, 4]);
    socket.destroy();
  });
});

test('a cut closes both sides and loses what was in flight', async () => {
  await withProxy({ ...CLEAN, latencyMs: 300 }, async (proxy) => {
    const socket = await open();
    let received = 0;
    socket.on('data', (d) => (received += d.length));
    const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
    await new Promise((r) => setTimeout(r, 50));
    const serverSide = [...serverSockets].at(-1)!;
    const serverClosed = new Promise<void>((resolve) => serverSide.once('close', () => resolve()));
    socket.write('lost in flight\n');
    await new Promise((r) => setTimeout(r, 100));
    expect(proxy.cut()).toBe(1);
    await closed;
    await serverClosed;
    await new Promise((r) => setTimeout(r, 400));
    expect(received).toBe(0);
    expect(proxy.stats.cuts).toBe(1);
  });
});

test('random cuts come within the lifetime range', async () => {
  await withProxy({ ...CLEAN, cuts: { after: { min: 200, max: 400 } } }, async (proxy) => {
    const lifetimes: number[] = [];
    for (let i = 0; i < 5; i++) {
      const socket = await open();
      const opened = performance.now();
      socket.on('data', () => undefined);
      socket.write('GET / HTTP/1.1\r\nHost: x\r\n\r\n');
      await new Promise<void>((resolve) => socket.once('close', () => resolve()));
      lifetimes.push(performance.now() - opened);
    }
    for (const ms of lifetimes) {
      expect(ms).toBeGreaterThan(180);
      expect(ms).toBeLessThan(500);
    }
    expect(proxy.stats.cuts).toBe(5);
  });
});

test('refusing closes new connections at once and leaves open ones alone', async () => {
  await withProxy(CLEAN, async (proxy) => {
    const kept = await open();
    // A socket is connected before the proxy has taken it (both run in this process, in either
    // order), so data through it first: else the refusal below can close this one too.
    expect((await roundTrips(kept, 1, 0)).length).toBe(1);
    kept.removeAllListeners('data');
    // Until lifted: a refusal of a set time would let the next connection through if this process
    // got to it only after that time, and then nothing would close it.
    proxy.refuse(Infinity);
    const refused = await open().catch(() => null);
    if (refused) await new Promise<void>((resolve) => refused.once('close', () => resolve()));
    expect(proxy.stats.refused).toBe(1);
    expect((await roundTrips(kept, 2, 5)).length).toBe(2);
    proxy.acceptAgain();
    const later = await open();
    kept.removeAllListeners('data');
    expect((await roundTrips(later, 2, 5)).length).toBe(2);
    later.destroy();
    kept.destroy();
  });
});

test('a refusal for a set time ends by itself', async () => {
  await withProxy(CLEAN, async (proxy) => {
    proxy.refuse(300);
    await new Promise((r) => setTimeout(r, 350));
    const later = await open();
    expect((await roundTrips(later, 2, 5)).length).toBe(2);
    expect(proxy.stats.refused).toBe(0);
    later.destroy();
  });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What a client socket receives, and whether it was ended, reset or closed. */
function watch(socket: Socket): { data: string; ended: boolean; error: string | null; closed: Promise<void> } {
  const seen = { data: '', ended: false, error: null as string | null, closed: new Promise<void>((resolve) => socket.once('close', () => resolve())) };
  socket.on('data', (d) => (seen.data += d.toString()));
  socket.on('end', () => (seen.ended = true));
  socket.on('error', (e: NodeJS.ErrnoException) => (seen.error = e.code ?? e.message));
  return seen;
}

/** The echo server's socket for the connection opened last. */
async function newestServerSide(): Promise<Socket> {
  await sleep(100);
  return [...serverSockets].at(-1)!;
}

test('a quiet link holds every byte both ways and the server close; then delivers it all, the close last', async () => {
  await withProxy(CLEAN, async (proxy) => {
    const socket = await open();
    expect((await roundTrips(socket, 1, 0)).length).toBe(1);
    socket.removeAllListeners('data');
    const serverSide = await newestServerSide();
    const seen = watch(socket);
    heard.set(serverSide, '');

    const earlier = new Set(heard.keys());
    proxy.goQuiet();
    socket.write('up while quiet\n');
    serverSide.end('down while quiet\n');
    // A connection opened while quiet is held too.
    const late = await open();
    const lateSeen = watch(late);
    late.write('from a new connection\n');
    await sleep(600);
    expect(heard.get(serverSide)).toBe('');
    expect(seen).toMatchObject({ data: '', ended: false, error: null });
    expect(socket.destroyed).toBe(false);
    expect([...heard].filter(([s]) => !earlier.has(s)).map(([, text]) => text)).toEqual(['']);

    expect(proxy.release('deliver')).toBe(2);
    await seen.closed;
    expect(seen).toMatchObject({ data: 'down while quiet\n', ended: true, error: null });
    await expect.poll(() => heard.get(serverSide)).toBe('up while quiet\n');
    // The new connection goes on as if it had been slow.
    await expect.poll(() => lateSeen.data).toBe('from a new connection\n');
    expect(proxy.stats.held).toBe(2);
    late.destroy();
  });
});

test('a quiet link released with a reset resets every connection it held, and the next one works', async () => {
  await withProxy(CLEAN, async (proxy) => {
    const socket = await open();
    expect((await roundTrips(socket, 1, 0)).length).toBe(1);
    socket.removeAllListeners('data');
    const serverSide = await newestServerSide();
    const serverClosed = new Promise<void>((resolve) => serverSide.once('close', () => resolve()));
    const seen = watch(socket);
    proxy.goQuiet();
    socket.write('lost\n');
    const late = await open();
    const lateSeen = watch(late);
    await sleep(300);

    expect(proxy.release('reset')).toBe(2);
    await Promise.all([seen.closed, lateSeen.closed, serverClosed]);
    expect(seen).toMatchObject({ data: '', ended: false, error: 'ECONNRESET' });
    expect(lateSeen).toMatchObject({ data: '', error: 'ECONNRESET' });
    expect(proxy.connections()).toHaveLength(0);

    const after = await open();
    expect((await roundTrips(after, 2, 5)).length).toBe(2);
    after.destroy();
  });
});

test('a Colyseus WebSocket upgrade is labelled with its room and session', async () => {
  await withProxy(CLEAN, async (proxy) => {
    const socket = await open();
    socket.on('data', () => undefined);
    socket.write('GET /p1Xyz/room_42?sessionId=abc123&reconnectionToken=t HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    await new Promise((r) => setTimeout(r, 100));
    const [info] = proxy.connections((i) => i.ws);
    expect(info).toMatchObject({ ws: true, roomId: 'room_42', sessionId: 'abc123', reconnect: true, path: '/p1Xyz/room_42?sessionId=abc123&reconnectionToken=t' });
    socket.destroy();
  });
});

test('an upgrade on a keep-alive connection that carried HTTP before is labelled too', async () => {
  await withProxy(CLEAN, async (proxy) => {
    const socket = await open();
    socket.on('data', () => undefined);
    socket.write('POST /matchmake/joinOrCreate/queue HTTP/1.1\r\nHost: localhost\r\nContent-Length: 2\r\n\r\n{}');
    await new Promise((r) => setTimeout(r, 50));
    expect(proxy.connections()[0]).toMatchObject({ ws: false, method: 'POST', path: '/matchmake/joinOrCreate/queue', requests: 1 });
    socket.write('GET /p1/room_7?sessionId=s77 HTTP/1.1\r\nHost: localhost\r\nupgrade: websocket\r\nconnection: Upgrade\r\n\r\n');
    await new Promise((r) => setTimeout(r, 50));
    expect(proxy.connections((i) => i.sessionId === 's77')).toHaveLength(1);
    expect(proxy.connections()[0]).toMatchObject({ ws: true, roomId: 'room_7', requests: 2 });
    socket.destroy();
  });
});
