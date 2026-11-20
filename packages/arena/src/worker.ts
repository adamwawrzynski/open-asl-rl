import { parentPort } from 'node:worker_threads';
import { diagnosticsSince, readDiagnostics, type GameDiagnostics } from './diagnostics';
import { playGame, type GameTask, type PlayOptions } from './play';
import type { GameRecord } from './record';

/** What the pool sends to a worker: one game to play. */
export interface WorkerJob {
  task: GameTask;
  opts: PlayOptions;
}

/**
 * What a worker sends back. `started` comes first, as soon as the job is received: the pool's watchdog times the game
 * from then, not from the dispatch, so loading the worker's code never counts against the limit. The final reply
 * carries the game's `diagnostics` (swallowed planner and fire-outcome errors, as deltas around this game).
 */
export type WorkerReply = { started: true } | { record: GameRecord; diagnostics: GameDiagnostics } | { error: string; diagnostics: GameDiagnostics };

/** Entry point of a pool worker thread: plays each received job and replies `{ started }`, then `{ record, diagnostics }` or `{ error, diagnostics }`. */
if (parentPort) {
  const port = parentPort;
  port.on('message', async (job: WorkerJob) => {
    port.postMessage({ started: true } satisfies WorkerReply);
    const before = readDiagnostics();
    try {
      const record = await playGame(job.task, job.opts);
      port.postMessage({ record, diagnostics: diagnosticsSince(before) } satisfies WorkerReply);
    } catch (e) {
      port.postMessage({ error: e instanceof Error ? e.message : String(e), diagnostics: diagnosticsSince(before) } satisfies WorkerReply);
    }
  });
}
