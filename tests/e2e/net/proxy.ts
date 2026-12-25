// A TCP proxy that makes a bad network between a client (a browser, an SDK client) and the server.
// It passes any TCP traffic (HTTP, WebSocket upgrades and frames) and, per connection and per
// direction, adds:
//
// - latency: a base delay with uniform jitter (150 +- 50 ms means 100 to 200 ms each way). Each
//   direction keeps its order, as TCP does, so a chunk never overtakes the one before it (that
//   head-of-line wait is part of what a browser sees on a jittery TCP link);
// - a bandwidth limit: chunks queue behind each other at the given bytes per second;
// - stalls: at random moments nothing moves for 0.5 to 3 s, then everything held comes at once
//   (a congested link, a Wi-Fi hiccup); the connection stays open;
// - cuts: at random moments the connection is destroyed on both sides, and what was in flight is
//   lost (the client sees an abnormal close, the server a dropped socket);
// - refusals: for a while new connections are closed as soon as they come (an outage);
// - quiet: a link that passes nothing and does not close (a laptop asleep, Wi-Fi that drops every
//   packet). Every open connection and every new one holds all its bytes both ways, and a close
//   from either side is held too, so neither end learns anything. When the link comes back, what
//   was held is delivered (with any close), or every held connection is reset.
//
// Everything can also be done on demand (cut(), stall(), refuse(), goQuiet() and release()); cut
// and stall take a filtered set of connections. Each connection is labelled from its first request
// line, so a test can tell the WebSocket of one room from HTTP requests. No dependencies beyond
// node:net.
import { createServer, connect, type Server, type Socket } from 'node:net';

export interface Range {
  min: number;
  max: number;
}

export interface LinkShape {
  /** One-way delay added to each chunk, ms: base plus uniform jitter in [-jitter, +jitter]. */
  latencyMs: number;
  jitterMs: number;
  /** Bytes per second per direction and connection, or null for no limit. */
  bandwidth: number | null;
  /** Random stalls: the wait between them and how long each lasts, ms. Null for none. */
  stalls: { every: Range; length: Range; direction: Direction | 'both' } | null;
  /**
   * Random cuts: each matching connection is cut after a lifetime drawn from `after`, ms, or from
   * `httpAfter` when given and the connection is not a WebSocket (HTTP requests are short).
   */
  cuts: { after: Range; httpAfter?: Range; only?: (info: ConnInfo) => boolean } | null;
}

export type Direction = 'up' | 'down';

export interface ConnInfo {
  id: number;
  openedAt: number;
  /** The first request line's method and path, once seen. */
  method: string | null;
  path: string | null;
  /** True for a WebSocket upgrade. */
  ws: boolean;
  /** For a Colyseus WebSocket: the room id and the connection's Colyseus session id. */
  roomId: string | null;
  sessionId: string | null;
  /** True once the connection was asked to reconnect (Colyseus reconnectionToken in the URL). */
  reconnect: boolean;
  /** HTTP requests seen on the connection (an upgrade counts). */
  requests: number;
  /** Free label a test may set (for example the name of the client). */
  tag: string | null;
}

export interface ProxyEvent {
  at: number;
  kind: 'open' | 'close' | 'cut' | 'stall' | 'refused' | 'quiet' | 'release';
  conn: number | null;
  detail?: string;
}

export interface ProxyStats {
  connections: number;
  cuts: number;
  stalls: number;
  refused: number;
  /** Connections held by a quiet link, counted at its release. */
  held: number;
  bytesUp: number;
  bytesDown: number;
  /** Delay each delivered chunk had in the proxy, ms (down direction), for checking the shape. */
  delaysDown: number[];
  delaysUp: number[];
}

/**
 * How a quiet link comes back. deliver: both hosts kept trying, so everything held arrives at
 * once and in order, then any close that came meanwhile. reset: each held connection is reset on
 * both sides, as a host that forgot it (or a router that lost its mapping) answers the next packet.
 */
export type Release = 'deliver' | 'reset';

export const CLEAN: LinkShape = { latencyMs: 0, jitterMs: 0, bandwidth: null, stalls: null, cuts: null };

/** The network of SPEC 13: 150 ms +- 50 ms each way. */
export const SPEC_LINK: LinkShape = { latencyMs: 150, jitterMs: 50, bandwidth: null, stalls: null, cuts: null };

interface Chunk {
  data: Buffer;
  arrived: number;
  due: number;
}

/** One direction of one connection: an ordered queue with one timer, as a TCP stream behaves. */
class Lane {
  private readonly queue: Chunk[] = [];
  private timer: NodeJS.Timeout | null = null;
  private lastDue = 0;
  private lineFreeAt = 0;
  stalledUntil = 0;
  ended = false;
  private endPending = false;
  /** Held by a quiet link: nothing is delivered, not even the end, until it is let go. */
  private quiet = false;

  constructor(
    private readonly proxy: ChaosProxy,
    private readonly to: Socket,
    private readonly direction: Direction,
  ) {}

  push(data: Buffer): void {
    const now = Date.now();
    const shape = this.proxy.shape;
    let due = now + Math.max(0, shape.latencyMs + (Math.random() * 2 - 1) * shape.jitterMs);
    if (shape.bandwidth) {
      this.lineFreeAt = Math.max(this.lineFreeAt, now) + (data.length / shape.bandwidth) * 1000;
      due = Math.max(due, this.lineFreeAt + shape.latencyMs);
    }
    due = Math.max(due, this.lastDue);
    this.lastDue = due;
    this.queue.push({ data, arrived: now, due });
    this.schedule();
  }

  /** The source ended: end the destination once everything before it is delivered. */
  end(): void {
    this.endPending = true;
    this.schedule();
  }

  drop(): void {
    this.queue.length = 0;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.ended = true;
  }

  hold(): void {
    this.quiet = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Lets go of what was held: chunks whose time has come go at once, in order, then any end. */
  letGo(): void {
    this.quiet = false;
    this.schedule();
  }

  stall(until: number): void {
    this.stalledUntil = Math.max(this.stalledUntil, until);
    this.lastDue = Math.max(this.lastDue, until);
    this.schedule();
  }

  private schedule(): void {
    if (this.ended || this.timer || this.quiet) return;
    const head = this.queue[0];
    if (!head) {
      if (this.endPending) {
        this.ended = true;
        this.to.end();
      }
      return;
    }
    const at = Math.max(head.due, this.stalledUntil);
    this.timer = setTimeout(() => this.flush(), Math.max(0, at - Date.now()));
  }

  private flush(): void {
    this.timer = null;
    if (this.ended || this.quiet) return;
    const now = Date.now();
    if (now < this.stalledUntil) return this.schedule();
    while (this.queue.length && this.queue[0]!.due <= now) {
      const chunk = this.queue.shift()!;
      this.proxy.delivered(this.direction, chunk.data.length, now - chunk.arrived);
      if (!this.to.destroyed) this.to.write(chunk.data);
    }
    this.schedule();
  }
}

class Link {
  readonly up: Lane;
  readonly down: Lane;
  private cutTimer: NodeJS.Timeout | null = null;
  private stallTimer: NodeJS.Timeout | null = null;
  private sniff = Buffer.alloc(0);
  closed = false;

  constructor(
    private readonly proxy: ChaosProxy,
    readonly info: ConnInfo,
    readonly client: Socket,
    readonly server: Socket,
  ) {
    this.up = new Lane(proxy, server, 'up');
    this.down = new Lane(proxy, client, 'down');
    client.on('data', (data: Buffer) => {
      if (!this.info.ws) this.label(data);
      this.up.push(data);
    });
    server.on('data', (data: Buffer) => this.down.push(data));
    client.on('end', () => this.up.end());
    server.on('end', () => this.down.end());
    const close = () => this.close();
    client.on('close', close);
    server.on('close', close);
    client.on('error', () => undefined);
    server.on('error', () => undefined);
    this.planStall();
  }

  /**
   * Labels the connection from each request's first line and headers. A keep-alive connection
   * carries several requests, and Node's WebSocket may upgrade one that carried HTTP before, so
   * every request start is read until the connection becomes a WebSocket.
   */
  private label(data: Buffer): void {
    if (this.sniff.length === 0 && !REQUEST_START.test(data.subarray(0, 8).toString('latin1'))) return;
    this.sniff = Buffer.concat([this.sniff, data]).subarray(0, 8192);
    const text = this.sniff.toString('latin1');
    const headEnd = text.indexOf('\r\n\r\n');
    if (headEnd < 0 && this.sniff.length < 8192) return;
    this.sniff = Buffer.alloc(0);
    const [line = '', ...headers] = text.slice(0, headEnd < 0 ? undefined : headEnd).split('\r\n');
    const [method = null, path = null] = line.split(' ');
    this.info.method = method;
    this.info.path = path;
    this.info.requests += 1;
    this.info.ws = headers.some((h) => /^upgrade:\s*websocket/i.test(h));
    if (this.info.ws && path) {
      const url = new URL(path, 'http://proxy');
      const parts = url.pathname.split('/').filter(Boolean);
      this.info.roomId = parts[parts.length - 1] ?? null;
      this.info.sessionId = url.searchParams.get('sessionId');
      this.info.reconnect = url.searchParams.has('reconnectionToken');
    }
    if (this.info.requests === 1 || this.info.ws) this.planCut();
  }

  planCut(): void {
    const cuts = this.proxy.shape.cuts;
    if (this.cutTimer) clearTimeout(this.cutTimer);
    this.cutTimer = null;
    if (!cuts || (cuts.only && !cuts.only(this.info))) return;
    const after = draw(!this.info.ws && cuts.httpAfter ? cuts.httpAfter : cuts.after);
    this.cutTimer = setTimeout(() => this.proxy.cutLink(this, 'random'), after);
  }

  planStall(): void {
    const stalls = this.proxy.shape.stalls;
    if (this.stallTimer) clearTimeout(this.stallTimer);
    this.stallTimer = null;
    if (!stalls) return;
    this.stallTimer = setTimeout(() => {
      this.proxy.stallLink(this, draw(stalls.length), stalls.direction, 'random');
      this.planStall();
    }, draw(stalls.every));
  }

  destroy(): void {
    this.up.drop();
    this.down.drop();
    this.client.destroy();
    this.server.destroy();
    this.close();
  }

  /** A quiet link: hold everything both ways, closes included. */
  hold(): void {
    this.up.hold();
    this.down.hold();
  }

  /** The quiet link is back. */
  release(how: Release): void {
    if (how === 'deliver') {
      this.up.letGo();
      this.down.letGo();
      return;
    }
    this.up.drop();
    this.down.drop();
    if (!this.client.destroyed) this.client.resetAndDestroy();
    if (!this.server.destroyed) this.server.resetAndDestroy();
    this.close();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.cutTimer) clearTimeout(this.cutTimer);
    if (this.stallTimer) clearTimeout(this.stallTimer);
    // A close on one side ends the other once its data is through (a cut drops it instead).
    this.up.end();
    this.down.end();
    this.proxy.closed(this);
  }
}

export class ChaosProxy {
  shape: LinkShape;
  readonly events: ProxyEvent[] = [];
  readonly stats: ProxyStats = { connections: 0, cuts: 0, stalls: 0, refused: 0, held: 0, bytesUp: 0, bytesDown: 0, delaysDown: [], delaysUp: [] };
  private readonly links = new Set<Link>();
  /** While quiet: when it began, and every connection held since (closed ones too, as their close is held). */
  private quietSince: number | null = null;
  private readonly held = new Set<Link>();
  private server: Server | null = null;
  private refuseUntil = 0;
  private nextId = 1;
  /** Called for every new connection, so a test can tag it. */
  onConnection: ((info: ConnInfo) => void) | null = null;

  constructor(
    readonly listenPort: number,
    readonly target: { host: string; port: number },
    shape: LinkShape = CLEAN,
  ) {
    this.shape = shape;
  }

  get url(): string {
    return `http://localhost:${this.listenPort}`;
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      // Half-open sockets: an end on one side reaches the other only after the data before it.
      const server = createServer({ allowHalfOpen: true }, (client) => this.accept(client));
      server.once('error', reject);
      server.listen(this.listenPort, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
      this.server = server;
    });
  }

  async stop(): Promise<void> {
    for (const link of [...this.links, ...this.held]) link.destroy();
    this.held.clear();
    this.quietSince = null;
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
    this.server = null;
  }

  /** Open connections, for a test to pick from. */
  connections(filter: (info: ConnInfo) => boolean = () => true): ConnInfo[] {
    return [...this.links].filter((l) => !l.closed && filter(l.info)).map((l) => l.info);
  }

  /** Cuts every open connection that matches, losing what was in flight. Returns how many. */
  cut(filter: (info: ConnInfo) => boolean = () => true, why = 'asked'): number {
    let n = 0;
    for (const link of [...this.links]) {
      if (!link.closed && filter(link.info)) {
        this.cutLink(link, why);
        n += 1;
      }
    }
    return n;
  }

  /** Holds every byte of the matching connections for `ms` (they stay open). */
  stall(ms: number, filter: (info: ConnInfo) => boolean = () => true, direction: Direction | 'both' = 'both'): number {
    let n = 0;
    for (const link of [...this.links]) {
      if (!link.closed && filter(link.info)) {
        this.stallLink(link, ms, direction, 'asked');
        n += 1;
      }
    }
    return n;
  }

  /** New connections are closed at once for `ms` (an outage; Infinity: until acceptAgain); open ones are not touched. */
  refuse(ms: number): void {
    this.refuseUntil = Math.max(this.refuseUntil, Date.now() + ms);
  }

  /** Ends a refusal now. */
  acceptAgain(): void {
    this.refuseUntil = 0;
  }

  /**
   * The link goes quiet: from now on every open connection and every new one holds all its bytes
   * both ways, and no close gets through either way (see the top of this file). Until release().
   */
  goQuiet(): void {
    if (this.quietSince !== null) return;
    this.quietSince = Date.now();
    for (const link of this.links) this.holdLink(link);
    this.events.push({ at: this.quietSince, kind: 'quiet', conn: null, detail: `${this.held.size} open` });
  }

  get quiet(): boolean {
    return this.quietSince !== null;
  }

  /** The quiet link is back (see Release). Returns how many connections were held. */
  release(how: Release): number {
    if (this.quietSince === null) return 0;
    const held = [...this.held];
    const ms = Date.now() - this.quietSince;
    this.held.clear();
    this.quietSince = null;
    for (const link of held) link.release(how);
    this.stats.held += held.length;
    this.events.push({ at: Date.now(), kind: 'release', conn: null, detail: `${how} ${held.length} after ${ms} ms` });
    return held.length;
  }

  /** Changes the shape for new chunks and plans; open connections get new cut and stall plans. */
  reshape(shape: LinkShape): void {
    this.shape = shape;
    for (const link of this.links) {
      link.planCut();
      link.planStall();
    }
  }

  // ---------------------------------------------------------------- for the links

  cutLink(link: Link, why: string): void {
    if (link.closed) return;
    this.stats.cuts += 1;
    this.events.push({ at: Date.now(), kind: 'cut', conn: link.info.id, detail: `${why} ${describe(link.info)}` });
    link.destroy();
  }

  stallLink(link: Link, ms: number, direction: Direction | 'both', why: string): void {
    if (link.closed) return;
    const until = Date.now() + ms;
    if (direction !== 'down') link.up.stall(until);
    if (direction !== 'up') link.down.stall(until);
    this.stats.stalls += 1;
    this.events.push({ at: Date.now(), kind: 'stall', conn: link.info.id, detail: `${why} ${Math.round(ms)} ms ${direction} ${describe(link.info)}` });
  }

  delivered(direction: Direction, bytes: number, delay: number): void {
    if (direction === 'up') {
      this.stats.bytesUp += bytes;
      if (this.stats.delaysUp.length < 200_000) this.stats.delaysUp.push(delay);
    } else {
      this.stats.bytesDown += bytes;
      if (this.stats.delaysDown.length < 200_000) this.stats.delaysDown.push(delay);
    }
  }

  closed(link: Link): void {
    if (!this.links.delete(link)) return;
    this.events.push({ at: Date.now(), kind: 'close', conn: link.info.id });
  }

  private holdLink(link: Link): void {
    link.hold();
    this.held.add(link);
  }

  private accept(client: Socket): void {
    client.setNoDelay(true);
    if (Date.now() < this.refuseUntil) {
      this.stats.refused += 1;
      this.events.push({ at: Date.now(), kind: 'refused', conn: null });
      client.destroy();
      return;
    }
    const info: ConnInfo = { id: this.nextId++, openedAt: Date.now(), method: null, path: null, ws: false, roomId: null, sessionId: null, reconnect: false, requests: 0, tag: null };
    const server = connect({ host: this.target.host, port: this.target.port, allowHalfOpen: true });
    server.setNoDelay(true);
    const link = new Link(this, info, client, server);
    this.links.add(link);
    if (this.quietSince !== null) this.holdLink(link);
    this.stats.connections += 1;
    this.events.push({ at: Date.now(), kind: 'open', conn: info.id });
    this.onConnection?.(info);
  }
}

const REQUEST_START = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) /;

function draw(range: Range): number {
  return range.min + Math.random() * (range.max - range.min);
}

function describe(info: ConnInfo): string {
  if (info.ws) return `ws room=${info.roomId} session=${info.sessionId}${info.tag ? ` tag=${info.tag}` : ''}`;
  return `${info.method ?? '?'} ${info.path ?? '?'}${info.tag ? ` tag=${info.tag}` : ''}`;
}
