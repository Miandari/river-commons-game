// Plays many games at once in worker threads. With one thread it plays them in this thread.
import { Worker } from 'node:worker_threads';
import type { MapDef } from '../map/index.js';
import type { Settings } from '../settings/index.js';
import type { BotConfig } from '../types.js';
import { playGame, type GameResult } from './simulate.js';

export interface GamesJob {
  settings: Settings;
  map: MapDef;
  bots: readonly BotConfig[];
  seeds: readonly number[];
}

/** A worker's answer to one GamesJob. */
export type WorkerReply = { results: GameResult[] } | { error: string };

export interface GamePool {
  readonly threads: number;
  /** The results in the order of job.seeds. */
  play(job: GamesJob): Promise<GameResult[]>;
  close(): Promise<void>;
}

export function createPool(threads: number): GamePool {
  if (threads <= 1) {
    return {
      threads: 1,
      play: async ({ settings, map, bots, seeds }) => seeds.map((seed) => playGame(settings, map, bots, seed)),
      close: async () => {},
    };
  }
  const workers = Array.from({ length: threads }, startWorker);
  return {
    threads,
    async play(job) {
      // Small chunks, handed out as workers come free, keep every thread busy to the end.
      const size = Math.max(1, Math.ceil(job.seeds.length / (threads * 4)));
      const chunks: (readonly number[])[] = [];
      for (let i = 0; i < job.seeds.length; i += size) chunks.push(job.seeds.slice(i, i + size));
      const results: GameResult[][] = [];
      let next = 0;
      await Promise.all(
        workers.map(async (worker) => {
          while (next < chunks.length) {
            const index = next++;
            results[index] = await ask(worker, { ...job, seeds: chunks[index]! });
          }
        }),
      );
      return results.flat();
    },
    async close() {
      await Promise.all(workers.map((w) => w.terminate()));
    },
  };
}

function startWorker(): Worker {
  const entry = new URL('./worker.ts', import.meta.url).href;
  // Worker threads do not inherit tsx's loader, so each worker registers it before loading its entry.
  const tsx = import.meta.resolve('tsx/esm/api');
  const boot = `import(${JSON.stringify(tsx)}).then(({ register }) => { register(); return import(${JSON.stringify(entry)}); });`;
  return new Worker(boot, { eval: true });
}

function ask(worker: Worker, job: GamesJob): Promise<GameResult[]> {
  return new Promise((resolve, reject) => {
    const done = () => {
      worker.off('message', onMessage);
      worker.off('error', onError);
      worker.off('exit', onExit);
    };
    const onMessage = (reply: WorkerReply) => {
      done();
      if ('error' in reply) reject(new Error(`A simulated game failed: ${reply.error}`));
      else resolve(reply.results);
    };
    const onError = (error: Error) => {
      done();
      reject(error);
    };
    const onExit = (code: number) => {
      done();
      reject(new Error(`A simulation worker stopped before it finished (exit code ${code}).`));
    };
    worker.on('message', onMessage);
    worker.on('error', onError);
    worker.on('exit', onExit);
    worker.postMessage(job);
  });
}
