import { rngFor } from '@asl/bots';
import type { ImitationModel } from '@asl/bots';
import type { SideId } from '@asl/engine';
import { runEpisode } from './episode';
import { makeForcedValue, makeSamplingPolicy } from './policy';
import type { EpisodeShaping } from './episode';
import type { EpisodeOutcome } from './reward';
import { encodeEpisode, type EpisodeArrays } from './shards';

/** What the rollout fixes for every episode (the same in the worker threads and in the main thread). */
export interface EpisodeInit {
  scenarioId: string;
  side: string;
  opponent: string;
  gamma: number;
  maxSteps: number;
}

/** One episode of the rollout: its position in task order, the seed of its game and whether it is the seed's mirrored game. */
export interface EpisodeTask {
  ord: number;
  seed: string;
  mirror: boolean;
}

/** What one episode yields: the arrays of its decisions and its counts (all plain data, so it travels from a worker thread). */
export interface EpisodeOutput {
  ord: number;
  arrays: EpisodeArrays;
  result: EpisodeOutcome;
  forced: number;
  capped: boolean;
  /** The shaping diagnostics of the episode (PPO-006 check 5). */
  shaping: EpisodeShaping;
  opponentFingerprint: string;
}

/**
 * Plays episodes with the policy of `model` (the model is loaded ONCE by the caller). The sampling stream of an episode is `rngFor(seed, side, 'ppo')`, one generator per episode, consumed once per
 * non-forced decision (`makeSamplingPolicy`); the game and the opponent are seeded by the task seed exactly as the arena's games are (`runEpisode`). A failure of the game, of the features or of the model
 * rejects with the episode's seed in the message.
 */
export function makeEpisodePlayer(model: ImitationModel, init: EpisodeInit): (task: EpisodeTask) => Promise<EpisodeOutput> {
  const sizes = { FC: model.contextFeatureNames.length, FK: model.candidateFeatureNames.length };
  const forcedValue = makeForcedValue(model);
  return async (task) => {
    const where = `episode ${task.ord} (seed ${task.seed}${task.mirror ? ', mirror' : ''})`;
    const episode = await runEpisode({
      scenarioId: init.scenarioId,
      balance: [],
      side: init.side as SideId,
      opponentSpec: init.opponent,
      seed: task.seed,
      mirror: task.mirror,
      los: 'grid',
      policy: makeSamplingPolicy(model, rngFor(task.seed, init.side as SideId, 'ppo')),
      forcedValue,
      gamma: init.gamma,
      maxSteps: init.maxSteps,
    });
    let arrays: EpisodeArrays;
    try {
      arrays = encodeEpisode(episode.transitions, sizes);
    } catch (e) {
      throw new Error(`ppo rollout ${where}: ${e instanceof Error ? e.message : String(e)}`);
    }
    return { ord: task.ord, arrays, result: episode.result, forced: episode.counts.forced, capped: episode.counts.capped === 1, shaping: episode.shaping, opponentFingerprint: episode.opponentFingerprint };
  };
}
