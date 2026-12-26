// The play-site driver process of the load test (`--play <n>`): runs the play clients
// (play-client.ts) and reports to the runner (run.ts) over IPC: how far the clients are every
// second, then every client's result and the gaps between the states they received. Its own
// process, so the clients' work never runs on a server's core or on a study driver's.
import type { Role } from './policy.js';
import type { PlayClientResult } from './play-client.js';
import type { SparseHist } from './stats.js';

export interface PlayDriverStart {
  kind: 'start';
  base: string;
  preset: string;
  rules: string;
  /** Each client and when it opens the site (ms since 1970). */
  clients: Array<{ index: number; startAt: number; role: Role }>;
}

export interface PlayDriverSecond {
  kind: 'play-second';
  at: number;
  stages: { opened: number; playing: number; ended: number; done: number };
}

export interface PlayDriverDone {
  kind: 'play-done';
  results: PlayClientResult[];
  stateGapUs: SparseHist;
}

async function main(start: PlayDriverStart): Promise<void> {
  const { Client } = await import('@colyseus/sdk');
  const { PlayLoadClient } = await import('./play-client.js');
  const { Histogram } = await import('./stats.js');
  const gaps = new Histogram();
  const clients = start.clients.map((c) => new PlayLoadClient(start.base, { preset: start.preset, rules: start.rules }, new Client(start.base), gaps, c.index, c.role));
  const countStages = (): PlayDriverSecond => {
    const stages = { opened: 0, playing: 0, ended: 0, done: 0 };
    for (const c of clients) {
      const t = c.result.times;
      if (t.result || c.result.refused || c.result.errors.length) stages.done += 1;
      else if (t.end) stages.ended += 1;
      else if (t.firstState) stages.playing += 1;
      else if (c.result.http.calls > 0) stages.opened += 1;
    }
    return { kind: 'play-second', at: Date.now(), stages } satisfies PlayDriverSecond;
  };
  const sendStages = () => process.send!(countStages());
  const report = setInterval(sendStages, 1000);
  const results = await Promise.all(
    clients.map(async (c, i) => {
      await new Promise((r) => setTimeout(r, Math.max(0, start.clients[i]!.startAt - Date.now())));
      return c.run();
    }),
  );
  clearInterval(report);
  // The last count, with every visitor done: the runner prints its progress once more after the
  // drivers have finished, so the last line says so (messages arrive in order, before the results).
  sendStages();
  const done: PlayDriverDone = { kind: 'play-done', results, stateGapUs: gaps.toJSON() };
  process.send!(done, () => process.exit(0));
}

process.once('message', (message: PlayDriverStart) => {
  main(message).catch((error: unknown) => {
    console.error('the play driver failed:', error);
    process.exit(1);
  });
});
