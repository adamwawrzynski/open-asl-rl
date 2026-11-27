import { forwardPolicyValue, loadImitationModel, type ImitationModel } from '@asl/bots';
import type { DecisionFeatures, EpisodePolicy } from './episode';

/**
 * The behaviour policy of the rollout (PPO-003): the learned model's own distribution at temperature 1, sampled.
 *
 * The forward pass is the fork's `forwardPolicyValue` (the one `scoreCandidates` of the `imit` bot is a part of) on the SAME schema 2 features the `imit` bot
 * computes (`contextFeaturesV2` / `candidateFeaturesV2`, done by `runEpisode`). The features are rounded to float32 BEFORE the forward pass: the shards store float32,
 * so the stored logits-derived `logp` and `value` are exactly what the model gives on the stored features (the trainer's check that the importance ratio is 1 at the first epoch
 * then holds up to float32 storage of `logp` and `value` themselves).
 */

/**
 * The draw rule: with `m` the largest logit, `w_i = exp(logit_i - m)` and `total = sum w_i`, the probabilities are `p_i = w_i / total` (float64); the draw is ONE uniform
 * `u` in [0, 1) and the chosen index is the first `i` (in the candidates' order) whose running sum `p_0 + .. + p_i` (float64, accumulated in index order) is greater than
 * `u`; if rounding leaves none, the last one (inverse CDF). `logp = (logit_chosen - m) - log(total)`, the log-softmax of the chosen candidate.
 * A decision with one candidate is `{ chosen: 0, logp: 0 }`.
 */
export function sampleFromLogits(logits: readonly number[], u: number): { chosen: number; logp: number } {
  let max = -Infinity;
  for (const l of logits) if (l > max) max = l;
  const weights = logits.map((l) => Math.exp(l - max));
  let total = 0;
  for (const w of weights) total += w;
  let chosen = weights.length - 1;
  let cumulative = 0;
  for (let i = 0; i < weights.length; i++) {
    cumulative += weights[i]! / total;
    if (u < cumulative) {
      chosen = i;
      break;
    }
  }
  return { chosen, logp: logits[chosen]! - max - Math.log(total) };
}

/** `value` as the shards store it: a value that does not survive float32 (overflow, NaN) is an error, never a stored infinity. */
function checkedValue(value: number | null, what: string): number {
  if (value === null) throw new Error(`the model has no value head (${what})`);
  if (!Number.isFinite(Math.fround(value))) throw new Error(`the value ${String(value)} is not a finite float32 (${what})`);
  return value;
}

const float32 = (xs: readonly number[]): Float32Array => Float32Array.from(xs);

/**
 * The policy callback of `runEpisode`: logits and value from the model's forward on the float32 features, one draw `rand()` per call (the callback is not called on forced decisions,
 * so one draw per non-forced decision, in order), the index by `sampleFromLogits`. Throws on non-finite logits or a value that is no float32.
 */
export function makeSamplingPolicy(model: ImitationModel, rand: () => number): EpisodePolicy {
  return (features: DecisionFeatures) => {
    const { logits, value } = forwardPolicyValue(
      float32(features.context),
      features.candidates.map((c) => ({ typeIndex: c.typeIndex, numeric: float32(c.numeric) })),
      model,
    );
    for (let i = 0; i < logits.length; i++) if (!Number.isFinite(logits[i])) throw new Error(`non-finite logit ${String(logits[i])} for legal action ${i}`);
    const v = checkedValue(value, 'policy');
    const { chosen, logp } = sampleFromLogits(logits, rand());
    return { chosen, logp, value: v };
  };
}

/** The value recorded on a forced decision: the model's value of the state (it depends on the context only), so GAE sees the value head there, not 0. */
export function makeForcedValue(model: ImitationModel): (features: DecisionFeatures) => number {
  return (features) => checkedValue(forwardPolicyValue(float32(features.context), [], model).value, 'forced decision');
}

/** Loads a model document for the rollout: the fork's loader (it validates everything), schema 2, with a value head. Throws an Error naming the reason. */
export function loadRolloutModel(bytes: Buffer, label: string): ImitationModel {
  let doc: unknown;
  try {
    doc = JSON.parse(bytes.toString('utf8'));
  } catch (e) {
    throw new Error(`the model ${label} is not valid JSON: ${(e as Error).message}`);
  }
  let model: ImitationModel;
  try {
    model = loadImitationModel(doc);
  } catch (e) {
    throw new Error(`the model ${label} does not load: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (model.featureSchema !== 2) throw new Error(`the model ${label} has feature schema ${model.featureSchema}: the rollout needs feature schema 2`);
  if (model.value === undefined) throw new Error(`the model ${label} has no value head: the rollout needs the value (PPO-001)`);
  return model;
}
