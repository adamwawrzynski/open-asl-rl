import { parentPort } from 'node:worker_threads';
import { playGame, taskKey, type GameTask, type PlayOptions } from '../../src/play';
import type { WorkerReply } from '../../src/worker';
import { fakeRecord } from '../fixtures';
import { registerStubBots } from './stub-bots';

/**
 * A test stand-in for `src/worker.ts` for watchdog tests with a short limit. A game with a hanging stub bot is played
 * for real (and never ends); every other game is answered at once with a synthetic record, so that how fast the real
 * engine is on a loaded machine cannot turn a good game into a timeout.
 */
registerStubBots();
parentPort!.on('message', async (job: { task: GameTask; opts: PlayOptions }) => {
  const port = parentPort!;
  port.postMessage({ started: true } satisfies WorkerReply);
  const { task } = job;
  const diagnostics = { dispatchErrors: 0, outcomeThrows: 0 };
  if (Object.values(task.bots).some((spec) => spec.startsWith('hang-'))) {
    port.postMessage({ record: await playGame(task, job.opts), diagnostics } satisfies WorkerReply); // never reached
    return;
  }
  const record = fakeRecord({ scenarioId: task.scenarioId, bots: task.bots, seed: task.seed, mirror: task.mirror, winner: Object.keys(task.bots)[0]! });
  port.postMessage({ record: { ...record, key: taskKey(task) }, diagnostics } satisfies WorkerReply);
});
