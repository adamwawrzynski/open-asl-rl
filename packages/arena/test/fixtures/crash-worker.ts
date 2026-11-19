import { parentPort } from 'node:worker_threads';
import { playGame, type GameTask, type PlayOptions } from '../../src/play';

/** A test stand-in for `src/worker.ts`: the task whose seed is `boom` throws outside any handler, which ends the worker thread. */
parentPort!.on('message', async (job: { task: GameTask; opts: PlayOptions }) => {
  // The async listener rejects here, and the worker thread ends because Node's default is to treat an unhandled rejection as fatal.
  if (job.task.seed.startsWith('boom')) throw new Error('worker blew up');
  try {
    parentPort!.postMessage({ record: await playGame(job.task, job.opts) });
  } catch (e) {
    parentPort!.postMessage({ error: e instanceof Error ? e.message : String(e) });
  }
});
