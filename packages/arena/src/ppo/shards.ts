import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Transition } from './episode';

/**
 * The shards of a rollout (PPO-003): flat little-endian typed arrays, one record per LEARNER decision (forced ones included, flagged), decisions ordered by episode and then by time.
 * D = decisions, C = candidates over all decisions, FC = context features, FK = candidate numeric features (both from the model's name lists, never constants). The binding layout is in
 * `.superpowers/sdd/tasks/interfaces.md`:
 *
 *     context.f32 float32 D x FC     cand_numeric.f32 float32 C x FK     cand_type.i32 int32 C     cand_offset.i32 int32 D + 1 (decision i owns [off[i], off[i+1]))
 *     chosen.i32 int32 D (index WITHIN the decision's candidates)          logp.f32 / value.f32 / reward.f32 float32 D
 *     forced.u8 uint8 D (1 = exactly one legal action)                     episode.i32 int32 D (episode ordinal)          done.u8 uint8 D (1 on an episode's last decision)
 *
 * Every float is converted to float32 (round to nearest) and refused when that is not finite, so the bytes are a function of the numbers alone: the arrays are made per episode and concatenated
 * in task order by the main thread, which is what makes them identical for any number of workers.
 */
export const ROLLOUT_FILES = ['context.f32', 'cand_numeric.f32', 'cand_type.i32', 'cand_offset.i32', 'chosen.i32', 'logp.f32', 'value.f32', 'reward.f32', 'forced.u8', 'episode.i32', 'done.u8'] as const;
export type RolloutFile = (typeof ROLLOUT_FILES)[number];

export interface ShardSizes {
  /** Context features per decision. */
  FC: number;
  /** Numeric features per candidate. */
  FK: number;
}

/** One episode's decisions as typed arrays (what a worker sends back). `candCount[i]` is the number of candidates of decision i. */
export interface EpisodeArrays {
  decisions: number;
  candidates: number;
  context: Float32Array;
  candNumeric: Float32Array;
  candType: Int32Array;
  candCount: Int32Array;
  chosen: Int32Array;
  logp: Float32Array;
  value: Float32Array;
  reward: Float32Array;
  forced: Uint8Array;
}

/** The shards of a whole rollout. */
export interface RolloutArrays {
  decisions: number;
  candidates: number;
  context: Float32Array;
  candNumeric: Float32Array;
  candType: Int32Array;
  candOffset: Int32Array;
  chosen: Int32Array;
  logp: Float32Array;
  value: Float32Array;
  reward: Float32Array;
  forced: Uint8Array;
  episode: Int32Array;
  done: Uint8Array;
}

const f32 = (x: number, what: string): number => {
  const r = Math.fround(x);
  if (!Number.isFinite(r)) throw new Error(`${what} ${String(x)} is not a finite float32`);
  return r;
};

/** The arrays of one episode's transitions. Throws on a wrong feature length, a non-finite float32 or a type index that is no int32. */
export function encodeEpisode(transitions: readonly Transition[], sizes: ShardSizes): EpisodeArrays {
  const D = transitions.length;
  let C = 0;
  for (const t of transitions) C += t.typeIndices.length;
  const out: EpisodeArrays = {
    decisions: D,
    candidates: C,
    context: new Float32Array(D * sizes.FC),
    candNumeric: new Float32Array(C * sizes.FK),
    candType: new Int32Array(C),
    candCount: new Int32Array(D),
    chosen: new Int32Array(D),
    logp: new Float32Array(D),
    value: new Float32Array(D),
    reward: new Float32Array(D),
    forced: new Uint8Array(D),
  };
  let c = 0;
  transitions.forEach((t, i) => {
    if (t.context.length !== sizes.FC) throw new Error(`decision ${i}: the context has ${t.context.length} features, expected ${sizes.FC}`);
    t.context.forEach((x, j) => void (out.context[i * sizes.FC + j] = f32(x, `context feature ${j} of decision ${i}`)));
    if (t.typeIndices.length === 0) throw new Error(`decision ${i} has no candidates`);
    t.typeIndices.forEach((type, k) => {
      const numeric = t.numerics[k]!;
      if (numeric.length !== sizes.FK) throw new Error(`decision ${i} candidate ${k}: ${numeric.length} numeric features, expected ${sizes.FK}`);
      if (!Number.isInteger(type)) throw new Error(`decision ${i} candidate ${k}: the type index ${String(type)} is not an integer`);
      out.candType[c] = type;
      numeric.forEach((x, j) => void (out.candNumeric[c * sizes.FK + j] = f32(x, `candidate feature ${j} of decision ${i} candidate ${k}`)));
      c++;
    });
    out.candCount[i] = t.typeIndices.length;
    out.chosen[i] = t.chosen;
    out.logp[i] = f32(t.logp, `logp of decision ${i}`);
    out.value[i] = f32(t.value, `value of decision ${i}`);
    out.reward[i] = f32(t.reward, `reward of decision ${i}`);
    out.forced[i] = t.forced ? 1 : 0;
  });
  return out;
}

/** The rollout's arrays: the episodes concatenated in the order given (task order), with the candidate offsets, the episode ordinals (0..n-1, an empty episode owns none) and the done flags. */
export function assembleRollout(episodes: readonly EpisodeArrays[], sizes: ShardSizes): RolloutArrays {
  const D = episodes.reduce((s, e) => s + e.decisions, 0);
  const C = episodes.reduce((s, e) => s + e.candidates, 0);
  const r: RolloutArrays = {
    decisions: D,
    candidates: C,
    context: new Float32Array(D * sizes.FC),
    candNumeric: new Float32Array(C * sizes.FK),
    candType: new Int32Array(C),
    candOffset: new Int32Array(D + 1),
    chosen: new Int32Array(D),
    logp: new Float32Array(D),
    value: new Float32Array(D),
    reward: new Float32Array(D),
    forced: new Uint8Array(D),
    episode: new Int32Array(D),
    done: new Uint8Array(D),
  };
  let d = 0;
  let c = 0;
  episodes.forEach((e, ord) => {
    r.context.set(e.context, d * sizes.FC);
    r.candNumeric.set(e.candNumeric, c * sizes.FK);
    r.candType.set(e.candType, c);
    r.chosen.set(e.chosen, d);
    r.logp.set(e.logp, d);
    r.value.set(e.value, d);
    r.reward.set(e.reward, d);
    r.forced.set(e.forced, d);
    for (let i = 0; i < e.decisions; i++) {
      r.episode[d + i] = ord;
      r.candOffset[d + i] = c;
      c += e.candCount[i]!;
    }
    if (e.decisions > 0) r.done[d + e.decisions - 1] = 1;
    d += e.decisions;
  });
  r.candOffset[D] = c;
  return r;
}

const ARRAY_OF: Record<RolloutFile, (r: RolloutArrays) => ArrayBufferView> = {
  'context.f32': (r) => r.context,
  'cand_numeric.f32': (r) => r.candNumeric,
  'cand_type.i32': (r) => r.candType,
  'cand_offset.i32': (r) => r.candOffset,
  'chosen.i32': (r) => r.chosen,
  'logp.f32': (r) => r.logp,
  'value.f32': (r) => r.value,
  'reward.f32': (r) => r.reward,
  'forced.u8': (r) => r.forced,
  'episode.i32': (r) => r.episode,
  'done.u8': (r) => r.done,
};

const HOST_IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/** The little-endian bytes of a typed array (a copy with the byte order swapped on a big-endian host). */
function littleEndianBytes(view: ArrayBufferView, width: number): Buffer {
  const bytes = Buffer.from(view.buffer, view.byteOffset, view.byteLength);
  if (HOST_IS_LITTLE_ENDIAN || width === 1) return bytes;
  const out = Buffer.from(bytes);
  for (let i = 0; i < out.length; i += width) out.subarray(i, i + width).reverse();
  return out;
}

/** Writes the eleven array files into `dir` (which exists) and returns `{ name: sha256 }` in file order; `written` is told each file name after it was written. */
export function writeShards(dir: string, r: RolloutArrays, written: (name: string) => void = () => {}): Record<RolloutFile, string> {
  const files = {} as Record<RolloutFile, string>;
  for (const name of ROLLOUT_FILES) {
    const view = ARRAY_OF[name](r);
    const bytes = littleEndianBytes(view, name.endsWith('.u8') ? 1 : 4);
    writeFileSync(join(dir, name), bytes);
    written(name);
    files[name] = createHash('sha256').update(bytes).digest('hex');
  }
  return files;
}
