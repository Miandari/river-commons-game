// A driver process: runs a share of the load clients (participant.ts) and reports to the runner
// (run.ts) over IPC: a line every second (states received, the longest gap, presses, bytes, how
// far the clients are, and this process's own event-loop delay, so a slow driver is not mistaken
// for a slow server), then every client's result and the merged histograms. Each driver is its own
// process, so the clients' work never runs on the server's core or on another driver's.
import { loadStudy } from '@river/shared/node';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import type { ParticipantResult } from './participant.js';
import type { Role } from './policy.js';
import type { SparseHist } from './stats.js';

export interface DriverStart {
  kind: 'start';
  driver: number;
  base: string;
  studyId: string;
  configDir: string;
  /** Each client and when it opens the link (ms since 1970). */
  clients: Array<{ index: number; startAt: number; role: Role }>;
}

export interface DriverSecond {
  kind: 'second';
  driver: number;
  at: number;
  states: number;
  gapMaxMs: number;
  presses: number;
  bytesIn: number;
  stages: { opened: number; seated: number; playing: number; ended: number; done: number };
  loopDelayP99Ms: number;
  loopDelayMaxMs: number;
  elu: number;
  cpuMs: number;
}

export interface DriverDone {
  kind: 'done';
  driver: number;
  results: ParticipantResult[];
  hist: Record<'stateGapUs' | 'deliveryUs' | 'rttUs' | 'httpUs' | 'toSeatedUs' | 'toFirstStateUs', SparseHist>;
  bytesIn: number;
  framesIn: number;
}

let bytesIn = 0;
let framesIn = 0;

/** Counts what every WebSocket receives; installed before the SDK takes the global class. */
function countIncoming(): void {
  const Base = globalThis.WebSocket;
  class CountingWebSocket extends Base {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      this.addEventListener('message', (event: MessageEvent) => {
        const data = event.data as ArrayBuffer | string;
        bytesIn += typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength;
        framesIn += 1;
      });
    }
  }
  globalThis.WebSocket = CountingWebSocket as typeof WebSocket;
}

async function main(start: DriverStart): Promise<void> {
  countIncoming();
  const { Client } = await import('@colyseus/sdk');
  const { ClientCounters, LoadParticipant } = await import('./participant.js');
  const loaded = loadStudy(start.studyId, start.configDir);
  const condition = [...loaded.conditions.values()][0]!;
  const rules = { study: loaded.study, rules: { settings: condition.settings, map: condition.map } };
  const counters = new ClientCounters();
  const participants = start.clients.map(
    (c) => new LoadParticipant(start.base, start.studyId, rules, new Client(start.base), counters, c.index, c.role),
  );

  const delay = monitorEventLoopDelay({ resolution: 10 });
  delay.enable();
  let elu = performance.eventLoopUtilization();
  let cpu = process.cpuUsage();
  let lastBytes = 0;
  const report = setInterval(() => {
    const stages = { opened: 0, seated: 0, playing: 0, ended: 0, done: 0 };
    for (const p of participants) {
      const t = p.result.times;
      if (t.done) stages.done += 1;
      else if (t.end) stages.ended += 1;
      else if (p.result.firstStateAt) stages.playing += 1;
      else if (t.seated) stages.seated += 1;
      else if (p.result.http.calls > 0) stages.opened += 1;
    }
    const nextElu = performance.eventLoopUtilization(elu);
    elu = performance.eventLoopUtilization();
    const nextCpu = process.cpuUsage(cpu);
    cpu = process.cpuUsage();
    const line: DriverSecond = {
      kind: 'second',
      driver: start.driver,
      at: Date.now(),
      states: counters.second.states,
      gapMaxMs: Math.round(counters.second.gapMaxUs) / 1000,
      presses: counters.second.presses,
      bytesIn: bytesIn - lastBytes,
      stages,
      // The histogram holds whole 10 ms timer intervals; the lag is what goes beyond them.
      loopDelayP99Ms: delay.count ? Math.max(0, Math.round(delay.percentile(99) / 1e4) / 100 - 10) : 0,
      loopDelayMaxMs: delay.count ? Math.max(0, Math.round(delay.max / 1e4) / 100 - 10) : 0,
      elu: Math.round(nextElu.utilization * 1000) / 1000,
      cpuMs: Math.round((nextCpu.user + nextCpu.system) / 1000),
    };
    lastBytes = bytesIn;
    counters.second = { states: 0, gapMaxUs: 0, presses: 0 };
    delay.reset();
    process.send!(line);
  }, 1000);

  const results = await Promise.all(
    participants.map(async (p, i) => {
      await new Promise((r) => setTimeout(r, Math.max(0, start.clients[i]!.startAt - Date.now())));
      return p.run();
    }),
  );
  clearInterval(report);
  const done: DriverDone = {
    kind: 'done',
    driver: start.driver,
    results,
    hist: {
      stateGapUs: counters.stateGapUs.toJSON(),
      deliveryUs: counters.deliveryUs.toJSON(),
      rttUs: counters.rttUs.toJSON(),
      httpUs: counters.httpUs.toJSON(),
      toSeatedUs: counters.toSeatedUs.toJSON(),
      toFirstStateUs: counters.toFirstStateUs.toJSON(),
    },
    bytesIn,
    framesIn,
  };
  process.send!(done, () => process.exit(0));
}

process.once('message', (message: DriverStart) => {
  main(message).catch((error: unknown) => {
    console.error(`driver ${message.driver} failed:`, error);
    process.exit(1);
  });
});
