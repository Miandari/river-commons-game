// A simulation worker thread: plays the games the pool sends it and answers with their results.
import { parentPort } from 'node:worker_threads';
import type { GamesJob, WorkerReply } from './pool.js';
import { playGame } from './simulate.js';

const port = parentPort!;
port.on('message', ({ settings, map, bots, seeds }: GamesJob) => {
  let reply: WorkerReply;
  try {
    reply = { results: seeds.map((seed) => playGame(settings, map, bots, seed)) };
  } catch (error) {
    reply = { error: error instanceof Error ? (error.stack ?? error.message) : String(error) };
  }
  port.postMessage(reply);
});
