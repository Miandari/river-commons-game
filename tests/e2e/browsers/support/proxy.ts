// A TCP proxy in front of a browser's server that the test can cut: every open connection is
// dropped and new ones are refused for a while, as when a laptop loses its Wi-Fi. Unlike
// context.setOffline, this drops the WebSocket in every engine (WebKit's offline mode lets
// WebSockets through).
import { createServer, connect, type Server, type Socket } from 'node:net';

export class CuttableProxy {
  private readonly servers: Server[] = [];
  private readonly sockets = new Set<Socket>();
  private downUntil = 0;

  constructor(
    private readonly port: number,
    private readonly targetPort: number,
  ) {}

  get url(): string {
    return `http://localhost:${this.port}`;
  }

  /** Listens on 127.0.0.1 and, where the machine has it, ::1 (browsers try both for localhost). */
  async start(): Promise<void> {
    for (const host of ['127.0.0.1', '::1']) {
      const server = createServer((client) => this.accept(client));
      const listening = await new Promise<boolean>((resolve) => {
        server.once('error', () => resolve(false));
        server.listen(this.port, host, () => resolve(true));
      });
      if (listening) this.servers.push(server);
      else if (host === '127.0.0.1') throw new Error(`the proxy could not listen on ${host}:${this.port}`);
    }
  }

  /** Drops every connection now and refuses new ones for `ms`. */
  cut(ms: number): void {
    this.downUntil = Date.now() + ms;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
  }

  async stop(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    await Promise.all(this.servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  }

  private accept(client: Socket): void {
    if (Date.now() < this.downUntil) {
      client.destroy();
      return;
    }
    const upstream = connect(this.targetPort, '127.0.0.1');
    this.sockets.add(client);
    this.sockets.add(upstream);
    const drop = () => {
      client.destroy();
      upstream.destroy();
      this.sockets.delete(client);
      this.sockets.delete(upstream);
    };
    client.on('error', drop).on('close', drop);
    upstream.on('error', drop).on('close', drop);
    client.pipe(upstream);
    upstream.pipe(client);
  }
}
