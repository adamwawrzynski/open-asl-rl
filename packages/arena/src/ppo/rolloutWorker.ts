import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { parentPort, workerData } from 'node:worker_threads';
import { loadRolloutModel } from './policy';
import { makeEpisodePlayer, type EpisodeInit, type EpisodeOutput, type EpisodeTask } from './rolloutEpisode';

/** What the main thread gives a rollout worker when it starts it: the model file (and the sha256 the main thread saw), and what every episode shares. */
export interface RolloutWorkerData extends EpisodeInit {
  modelPath: string;
  modelSha256: string;
}

export interface RolloutJob {
  task: EpisodeTask;
}

/** The answer to a job: the episode, or the message of the failure (the seed is in it). */
export type RolloutReply = { ord: number; output: EpisodeOutput } | { ord: number; error: string };

/**
 * Entry point of a rollout worker thread. The model is read and loaded ONCE, at start-up; a model file that changed since the main thread hashed it (or that no longer loads) fails every
 * job of this worker with that reason, so a rollout never mixes two models. Each job is one episode.
 */
if (parentPort) {
  const port = parentPort;
  const data = workerData as RolloutWorkerData;
  let player: ((task: EpisodeTask) => Promise<EpisodeOutput>) | undefined;
  let loadError: string | undefined;
  try {
    const bytes = readFileSync(data.modelPath);
    const sha = createHash('sha256').update(bytes).digest('hex');
    if (sha !== data.modelSha256) throw new Error(`the model ${data.modelPath} changed while the rollout was starting (sha256 ${sha}, expected ${data.modelSha256})`);
    player = makeEpisodePlayer(loadRolloutModel(bytes, data.modelPath), data);
  } catch (e) {
    loadError = e instanceof Error ? e.message : String(e);
  }
  port.on('message', async (job: RolloutJob) => {
    try {
      if (!player) throw new Error(loadError ?? 'the worker has no model');
      port.postMessage({ ord: job.task.ord, output: await player(job.task) } satisfies RolloutReply);
    } catch (e) {
      port.postMessage({ ord: job.task.ord, error: e instanceof Error ? e.message : String(e) } satisfies RolloutReply);
    }
  });
}
