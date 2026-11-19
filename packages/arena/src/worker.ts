import { parentPort } from 'node:worker_threads';
import { playGame, type GameTask, type PlayOptions } from './play';

/** What the pool sends to a worker: one game to play. */
export interface WorkerJob {
  task: GameTask;
  opts: PlayOptions;
}

/** Entry point of a pool worker thread: plays each received job and replies `{ record }` or `{ error }`. */
if (parentPort) {
  const port = parentPort;
  port.on('message', async (job: WorkerJob) => {
    try {
      port.postMessage({ record: await playGame(job.task, job.opts) });
    } catch (e) {
      port.postMessage({ error: e instanceof Error ? e.message : String(e) });
    }
  });
}
