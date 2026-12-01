import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { forwardPolicyValue, loadImitationModel, passBot, registerBot, rngFor, unregisterBot, type ImitationModel } from '@asl/bots';
import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { main, type CliIo } from '../src/cli';
import { sampleFromLogits } from '../src/ppo/policy';
import { RolloutRefusal, resolveOpponent, runRollout, type RolloutOptions } from '../src/ppo/rollout';
import { assembleRollout, encodeEpisode, ROLLOUT_FILES } from '../src/ppo/shards';
import type { Transition } from '../src/ppo/episode';
import { imitationModelJson, writeModelFile } from './imitationModelFile';

/**
 * [PPO-003] The rollout command: the shards of the learner's decisions and the manifest. The files are read back here by an independent reader (a DataView over
 * the documented layout of `.superpowers/sdd/tasks/interfaces.md`), never by the code under test. The games are tiny: `sk-s7`, side `am`, against `pass`,
 * stopped after `MAX_STEPS` actions, and the model is the committed policy-value parity fixture of the fork.
 */

// The tests start worker threads (the tsx loader needs about a second each); under the load of the whole suite the default 5 s is too tight.
vi.setConfig({ testTimeout: 60_000 });

const FIXTURE = resolve(fileURLToPath(new URL('../../../vendor/open-asl/packages/bots/test/fixtures/imitation-parity-value/model.json', import.meta.url)));
const COMMIT = 'e'.repeat(40);
const MAX_STEPS = 150;
const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');

let root: string;
let n = 0;
const fresh = (name = 'out'): string => join(root, `${name}-${n++}`);

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'ppo-rollout-'));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const options = (over: Partial<RolloutOptions> = {}): RolloutOptions => ({
  modelPath: FIXTURE,
  scenarioId: 'sk-s7',
  side: 'am',
  opponent: 'pass',
  seedPrefix: 'r6trn-t',
  games: 4,
  mirror: true,
  outDir: fresh(),
  gamma: 0.99,
  workers: 1,
  maxSteps: MAX_STEPS,
  engineCommit: COMMIT,
  ...over,
});

// ---- the independent reader --------------------------------------------------------------------------------------------------------------------------------

interface Manifest {
  schema: number;
  featureSchema: number;
  modelSha256: string;
  scenarioId: string;
  side: string;
  opponent: string;
  opponentFingerprint: string;
  seeds: string[];
  mirror: boolean;
  gamma: number;
  engineCommit: string;
  counts: { episodes: number; decisions: number; forced: number; candidates: number; wins: number; losses: number; draws: number; capped: number; emptyEpisodes: number };
  files: Record<string, string>;
  contextNames: string[];
  candidateNames: string[];
  episodes: { ord: number; seed: string; mirror: boolean; result: string; decisions: number; capped: boolean; phiStart: number | null; shapingSum: number; terminal: number }[];
}

interface Rollout {
  dir: string;
  manifest: Manifest;
  D: number;
  C: number;
  FC: number;
  FK: number;
  context: number[];
  candNumeric: number[];
  candType: number[];
  off: number[];
  chosen: number[];
  logp: number[];
  value: number[];
  reward: number[];
  forced: number[];
  episode: number[];
  done: number[];
}

function array(dir: string, name: string, kind: 'f32' | 'i32' | 'u8'): number[] {
  const b = readFileSync(join(dir, name));
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out: number[] = [];
  if (kind === 'u8') for (let i = 0; i < b.length; i++) out.push(dv.getUint8(i));
  else for (let i = 0; i < b.length / 4; i++) out.push(kind === 'f32' ? dv.getFloat32(i * 4, true) : dv.getInt32(i * 4, true));
  return out;
}

function readRollout(dir: string): Rollout {
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as Manifest;
  const FC = manifest.contextNames.length;
  const FK = manifest.candidateNames.length;
  return {
    dir,
    manifest,
    D: manifest.counts.decisions,
    C: manifest.counts.candidates,
    FC,
    FK,
    context: array(dir, 'context.f32', 'f32'),
    candNumeric: array(dir, 'cand_numeric.f32', 'f32'),
    candType: array(dir, 'cand_type.i32', 'i32'),
    off: array(dir, 'cand_offset.i32', 'i32'),
    chosen: array(dir, 'chosen.i32', 'i32'),
    logp: array(dir, 'logp.f32', 'f32'),
    value: array(dir, 'value.f32', 'f32'),
    reward: array(dir, 'reward.f32', 'f32'),
    forced: array(dir, 'forced.u8', 'u8'),
    episode: array(dir, 'episode.i32', 'i32'),
    done: array(dir, 'done.u8', 'u8'),
  };
}

const model = (): ImitationModel => loadImitationModel(JSON.parse(readFileSync(FIXTURE, 'utf8')));

/** The model's logits and value for decision `i` of a rollout, from the STORED (float32) features. */
function forwardAt(r: Rollout, m: ImitationModel, i: number): { logits: number[]; value: number } {
  const context = r.context.slice(i * r.FC, (i + 1) * r.FC);
  const candidates = [];
  for (let c = r.off[i]!; c < r.off[i + 1]!; c++) candidates.push({ typeIndex: r.candType[c]!, numeric: r.candNumeric.slice(c * r.FK, (c + 1) * r.FK) });
  const out = forwardPolicyValue(context, candidates, m);
  return { logits: out.logits, value: out.value! };
}

const filesOf = (dir: string): string[] => readdirSync(dir).sort();

// ---- the shared runs ------------------------------------------------------------------------------------------------------------------------------------------

let A: Rollout; // one worker
let B: Rollout; // four workers
let aDir: string;
let bDir: string;

beforeAll(async () => {
  aDir = fresh('a');
  bDir = fresh('b');
  await runRollout(options({ outDir: aDir, workers: 1 }));
  await runRollout(options({ outDir: bDir, workers: 4 }));
  A = readRollout(aDir);
  B = readRollout(bDir);
}, 120_000);

describe('[PPO-003] the shards and the manifest', () => {
  it('[PPO-003] round trip: the shapes follow the documented layout and the manifest counts equal the sums computed from the arrays', () => {
    expect(filesOf(aDir)).toEqual([...ROLLOUT_FILES, 'manifest.json'].sort());
    const { D, C, FC, FK } = A;
    expect(FC).toBe(52);
    expect(FK).toBe(33);
    expect(D).toBeGreaterThan(10);
    expect(A.context).toHaveLength(D * FC);
    expect(A.candNumeric).toHaveLength(C * FK);
    expect(A.candType).toHaveLength(C);
    expect(A.off).toHaveLength(D + 1);
    for (const k of ['chosen', 'logp', 'value', 'reward', 'forced', 'episode', 'done'] as const) expect(A[k], k).toHaveLength(D);
    expect(A.off[0]).toBe(0);
    expect(A.off[D]).toBe(C);
    for (let i = 0; i < D; i++) {
      expect(A.off[i + 1]! > A.off[i]!, `offset ${i}`).toBe(true); // monotone, and a decision has at least one candidate
      expect(A.chosen[i]! >= 0 && A.chosen[i]! < A.off[i + 1]! - A.off[i]!, `chosen ${i}`).toBe(true);
      expect(A.forced[i], `forced ${i}`).toBe(A.off[i + 1]! - A.off[i]! === 1 ? 1 : 0);
    }
    for (const x of [...A.context, ...A.candNumeric, ...A.logp, ...A.value, ...A.reward]) expect(Number.isFinite(x)).toBe(true);
    const types = Math.max(...A.candType);
    expect(Math.min(...A.candType)).toBeGreaterThanOrEqual(0);
    expect(types).toBeLessThan(65);

    // episodes: ordinals non-decreasing, `done` on the last decision of each, per-episode decision counts equal the manifest's
    const m = A.manifest;
    const perEpisode = m.episodes.map(() => 0);
    for (let i = 0; i < D; i++) {
      perEpisode[A.episode[i]!]!++;
      const last = i === D - 1 || A.episode[i + 1] !== A.episode[i];
      expect(A.done[i], `done ${i}`).toBe(last ? 1 : 0);
      if (i > 0) expect(A.episode[i]! >= A.episode[i - 1]!).toBe(true);
    }
    expect(m.episodes.map((e) => e.decisions)).toEqual(perEpisode);
    expect(m.counts.episodes).toBe(m.episodes.length);
    expect(m.counts.decisions).toBe(D);
    expect(m.counts.candidates).toBe(C);
    expect(m.counts.forced).toBe(A.forced.reduce((s, x) => s + x, 0));
    const results = (r: string): number => m.episodes.filter((e) => e.result === r).length;
    expect(m.counts.wins).toBe(results('win'));
    expect(m.counts.losses).toBe(results('loss'));
    expect(m.counts.draws).toBe(results('draw'));
    expect(m.counts.capped).toBe(results('capped'));
    expect(m.counts.capped).toBe(m.episodes.filter((e) => e.capped).length);
    expect(m.counts.wins + m.counts.losses + m.counts.draws + m.counts.capped).toBe(m.counts.episodes);
    expect(m.counts.emptyEpisodes).toBe(m.episodes.filter((e) => e.decisions === 0).length);
  });

  it('[PPO-003] round trip of the shaping diagnostics of every episode (PPO-006 check 5): phiStart, shapingSum and terminal agree with the rewards in the shards', () => {
    const m = A.manifest;
    const sums = m.episodes.map(() => 0);
    for (let i = 0; i < A.D; i++) sums[A.episode[i]!]! += A.reward[i]!;
    for (const e of m.episodes) {
      expect(Object.keys(e)).toEqual(expect.arrayContaining(['phiStart', 'shapingSum', 'terminal']));
      expect(e.terminal, `terminal ${e.ord}`).toBe(e.decisions === 0 ? 0 : e.result === 'win' ? 1 : e.result === 'draw' ? 0 : -1);
      if (e.decisions === 0) expect(e.phiStart).toBeNull();
      else expect(e.phiStart! >= 0 && e.phiStart! <= 1, `phiStart ${e.ord}`).toBe(true);
      // the shards hold float32 rewards: their sum is the shaped sum plus the terminal term within float32 rounding
      expect(Math.abs(sums[e.ord]! - (e.shapingSum + e.terminal)), `episode ${e.ord}`).toBeLessThan(1e-4 * Math.max(1, e.decisions));
    }
    expect(m.episodes.some((e) => e.phiStart !== null && e.phiStart > 0)).toBe(true);
  });

  it('[PPO-003] the manifest names the model, scenario, side, opponent, seeds, gamma and engine; every file has its sha256', () => {
    const m = A.manifest;
    expect(m.schema).toBe(1);
    expect(m.featureSchema).toBe(2);
    expect(m.modelSha256).toBe(sha256(readFileSync(FIXTURE)));
    expect(m.scenarioId).toBe('sk-s7');
    expect(m.side).toBe('am');
    expect(m.opponent).toBe('pass');
    expect(m.opponentFingerprint).toBe(`${passBot.id}@${passBot.version}#${passBot.describe().paramsHash}`);
    expect(m.mirror).toBe(true);
    expect(m.gamma).toBe(0.99);
    expect(m.engineCommit).toBe(COMMIT);
    const loaded = model();
    expect(m.contextNames).toEqual([...loaded.contextFeatureNames]);
    expect(m.candidateNames).toEqual([...loaded.candidateFeatureNames]);
    expect(Object.keys(m.files).sort()).toEqual([...ROLLOUT_FILES].sort());
    for (const [name, hash] of Object.entries(m.files)) expect(hash, name).toBe(sha256(readFileSync(join(aDir, name))));
  });

  it('[PPO-003] mirror: games is the number of episodes, games/2 seeds each followed by its mirror; seeds are <prefix>-<i>', () => {
    const m = A.manifest;
    expect(m.counts.episodes).toBe(4);
    expect(m.seeds).toEqual(['r6trn-t-0', 'r6trn-t-1']);
    expect(m.episodes.map((e) => [e.ord, e.seed, e.mirror])).toEqual([
      [0, 'r6trn-t-0', false],
      [1, 'r6trn-t-0', true],
      [2, 'r6trn-t-1', false],
      [3, 'r6trn-t-1', true],
    ]);
  });

  it('[PPO-003] without mirror: games seeds, none mirrored; --iteration k gives <prefix>-<k>-<i>; an existing EMPTY out directory is fine', async () => {
    const out = fresh('plain');
    mkdirSync(out);
    await runRollout(options({ outDir: out, games: 3, mirror: false, iteration: 7 }));
    const r = readRollout(out);
    expect(r.manifest.mirror).toBe(false);
    expect(r.manifest.seeds).toEqual(['r6trn-t-7-0', 'r6trn-t-7-1', 'r6trn-t-7-2']);
    expect(r.manifest.episodes.map((e) => [e.ord, e.seed, e.mirror])).toEqual([
      [0, 'r6trn-t-7-0', false],
      [1, 'r6trn-t-7-1', false],
      [2, 'r6trn-t-7-2', false],
    ]);
  });

  it('[PPO-003] the pilot seeds r6trn-pilot-<k>-<i> are plain r6trn seeds (the prefix check is startsWith)', async () => {
    const out = fresh('pilot');
    await runRollout(options({ outDir: out, games: 1, mirror: false, iteration: 3, seedPrefix: 'r6trn-pilot', maxSteps: 20 }));
    expect(readRollout(out).manifest.seeds).toEqual(['r6trn-pilot-3-0']);
  });
});

describe('[PPO-003] determinism', () => {
  it('[PPO-003] the same model, seeds and opponent give byte-identical files and manifest with one worker and with four', () => {
    const names = [...ROLLOUT_FILES, 'manifest.json'];
    for (const name of names) expect(readFileSync(join(aDir, name)).equals(readFileSync(join(bDir, name))), name).toBe(true);
    const text = readFileSync(join(aDir, 'manifest.json'), 'utf8');
    expect(text).not.toContain(root); // nothing of the machine
    expect(text).not.toMatch(/workers|timestamp|startedAt|\d{4}-\d{2}-\d{2}T/);
  });
});

describe('[PPO-003] the recorded distribution', () => {
  it('[PPO-003] logp is the log-softmax of the stored candidates\' logits within 1e-6, the probabilities of a decision sum to 1, value is the forward value', () => {
    const m = model();
    let free = 0;
    for (let i = 0; i < A.D; i++) {
      const { logits, value } = forwardAt(A, m, i);
      expect(Math.abs(A.value[i]! - value), `value ${i}`).toBeLessThan(1e-6);
      if (A.forced[i]) continue;
      free++;
      const mx = Math.max(...logits);
      const lse = mx + Math.log(logits.reduce((s, l) => s + Math.exp(l - mx), 0));
      const logps = logits.map((l) => l - lse);
      expect(Math.abs(A.logp[i]! - logps[A.chosen[i]!]!), `logp ${i}`).toBeLessThan(1e-6);
      expect(Math.abs(logps.reduce((s, l) => s + Math.exp(l), 0) - 1), `sum ${i}`).toBeLessThan(1e-9);
    }
    expect(free).toBeGreaterThan(5);
  });

  it('[PPO-003] forced decisions: chosen 0, logp 0, and the stored value is the model\'s value of that state (not 0)', () => {
    const m = model();
    let forced = 0;
    let nonZero = 0;
    for (let i = 0; i < A.D; i++) {
      if (!A.forced[i]) continue;
      forced++;
      expect(A.chosen[i]).toBe(0);
      expect(A.logp[i]).toBe(0);
      const { value } = forwardAt(A, m, i);
      expect(Math.abs(A.value[i]! - value), `forced value ${i}`).toBeLessThan(1e-6);
      if (Math.abs(value) > 1e-3) nonZero++;
    }
    expect(forced).toBeGreaterThan(0);
    expect(nonZero).toBeGreaterThan(0); // the check is not vacuous: the model's value there is not 0
    expect(A.manifest.counts.forced).toBe(forced);
  });

  it('[PPO-003] sampling is the inverse CDF of the softmax with one draw of rngFor(seed, side, "ppo") per non-forced decision, in order', () => {
    const m = model();
    for (const ep of A.manifest.episodes) {
      const rand = rngFor(ep.seed, 'am', 'ppo');
      for (let i = 0; i < A.D; i++) {
        if (A.episode[i] !== ep.ord || A.forced[i]) continue;
        const { logits } = forwardAt(A, m, i);
        const mx = Math.max(...logits);
        const w = logits.map((l) => Math.exp(l - mx));
        const total = w.reduce((s, x) => s + x, 0);
        const u = rand();
        let cum = 0;
        let pick = w.length - 1;
        for (let j = 0; j < w.length; j++) {
          cum += w[j]! / total;
          if (u < cum) {
            pick = j;
            break;
          }
        }
        expect(A.chosen[i], `episode ${ep.ord} decision ${i}`).toBe(pick);
      }
    }
  });

  it('[PPO-003] the draw rule on known numbers', () => {
    expect(sampleFromLogits([0, 0], 0.49).chosen).toBe(0);
    expect(sampleFromLogits([0, 0], 0.5).chosen).toBe(1);
    expect(sampleFromLogits([0, 0], 0.999999).chosen).toBe(1);
    expect(sampleFromLogits([0, 0], 0).logp).toBeCloseTo(Math.log(0.5), 12);
    const s = sampleFromLogits([1, 2, 3], 0.9);
    const z = Math.exp(1) + Math.exp(2) + Math.exp(3);
    expect(s.chosen).toBe(2);
    expect(s.logp).toBeCloseTo(3 - Math.log(z), 12);
    expect(sampleFromLogits([1000, 0, 0], 0.5).chosen).toBe(0); // no overflow
    expect(sampleFromLogits([5], 0.3)).toEqual({ chosen: 0, logp: 0 });
  });

  it('[PPO-003] different seeds give different action sequences; the same seeds and a perturbed model give another modelSha256 (and other values)', async () => {
    const other = fresh('other');
    await runRollout(options({ outDir: other, seedPrefix: 'r6trn-u', games: 2 }));
    const o = readRollout(other);
    expect(o.chosen.length === A.chosen.length && o.chosen.every((c, i) => c === A.chosen[i])).toBe(false);

    const doc = JSON.parse(readFileSync(FIXTURE, 'utf8')) as { value: { layers: { bias: number[] }[] } };
    doc.value.layers[doc.value.layers.length - 1]!.bias[0]! += 0.25;
    doc.value.layers[doc.value.layers.length - 1]!.bias[0] = Math.fround(doc.value.layers[doc.value.layers.length - 1]!.bias[0]!);
    const perturbed = writeModelFile(root, 'perturbed.json', doc);
    const out = fresh('perturbed');
    await runRollout(options({ outDir: out, modelPath: perturbed }));
    const p = readRollout(out);
    expect(p.manifest.modelSha256).not.toBe(A.manifest.modelSha256);
    expect(p.manifest.modelSha256).toBe(sha256(readFileSync(perturbed)));
    expect(p.value.some((v, i) => Math.abs(v - A.value[i]!) > 0.1)).toBe(true);
  }, 60_000);
});

describe('[PPO-003] the assembly of the arrays', () => {
  const sizes = { FC: 2, FK: 3 };
  const tr = (cands: number, chosen: number, forced = false, reward = 0.5): Transition => ({
    context: [1, 2],
    typeIndices: Array.from({ length: cands }, (_, i) => i + 1),
    numerics: Array.from({ length: cands }, (_, i) => [i, i + 0.5, -i]),
    chosen,
    logp: forced ? 0 : -0.25,
    value: 0.125,
    reward,
    forced,
    phi: 0,
  });

  it('[PPO-003] concatenates episodes in task order, with an empty episode in between: offsets, episode ordinals and done flags', () => {
    const e0 = encodeEpisode([tr(3, 2), tr(1, 0, true)], sizes);
    const e1 = encodeEpisode([], sizes);
    const e2 = encodeEpisode([tr(2, 1)], sizes);
    const r = assembleRollout([e0, e1, e2], sizes);
    expect(r.decisions).toBe(3);
    expect(r.candidates).toBe(6);
    expect(Array.from(r.candOffset)).toEqual([0, 3, 4, 6]);
    expect(Array.from(r.chosen)).toEqual([2, 0, 1]);
    expect(Array.from(r.episode)).toEqual([0, 0, 2]);
    expect(Array.from(r.done)).toEqual([0, 1, 1]);
    expect(Array.from(r.forced)).toEqual([0, 1, 0]);
    expect(Array.from(r.candType)).toEqual([1, 2, 3, 1, 1, 2]);
    expect(r.candNumeric).toHaveLength(6 * 3);
    expect(r.context).toHaveLength(3 * 2);
  });

  it('[PPO-003] a value that is not a finite float32 is refused', () => {
    expect(() => encodeEpisode([{ ...tr(2, 0), value: 1e200 }], sizes)).toThrow(/float32/);
    expect(() => encodeEpisode([{ ...tr(2, 0), context: [1, Number.NaN] }], sizes)).toThrow(/finite/);
  });
});

describe('[PPO-003] empty episodes are counted, not dropped', () => {
  it('[PPO-003] a game that stops before the learner decides is an episode with 0 decisions and is counted in counts.emptyEpisodes', async () => {
    const out = fresh('empty');
    await runRollout(options({ outDir: out, games: 2, mirror: false, maxSteps: 0 }));
    const r = readRollout(out);
    expect(r.D).toBe(0);
    expect(r.off).toEqual([0]);
    expect(r.manifest.counts.episodes).toBe(2);
    expect(r.manifest.counts.emptyEpisodes).toBe(2);
    expect(r.manifest.counts.capped).toBe(2);
    expect(r.manifest.episodes.map((e) => e.decisions)).toEqual([0, 0]);
    expect(r.manifest.episodes.map((e) => [e.phiStart, e.shapingSum, e.terminal])).toEqual([
      [null, 0, 0],
      [null, 0, 0],
    ]);
    for (const name of ROLLOUT_FILES) expect(r.manifest.files[name], name).toBe(sha256(readFileSync(join(out, name))));
  });
});

// ---- refusals ---------------------------------------------------------------------------------------------------------------------------------------------------

describe('[PPO-003] refusals: before any game, with nothing written', () => {
  const nosupport = { ...passBot, id: 'ppo-nosupport', supports: () => false };
  beforeEach(() => registerBot(nosupport));
  afterEach(() => unregisterBot('ppo-nosupport'));

  const schema1 = (): string => writeModelFile(root, 'schema1.json', imitationModelJson());
  const noValue = (): string => writeModelFile(root, 'novalue.json', imitationModelJson({ featureSchema: 2 }));

  const cases: [string, () => Partial<RolloutOptions>, RegExp][] = [
    ['prefix r6acc-x', () => ({ seedPrefix: 'r6acc-x' }), /r6trn/],
    ['prefix r5acc-x', () => ({ seedPrefix: 'r5acc-x' }), /r6trn/],
    ['prefix foo', () => ({ seedPrefix: 'foo' }), /r6trn/],
    ['schema 1 model', () => ({ modelPath: schema1() }), /feature schema/i],
    ['a model without a value head', () => ({ modelPath: noValue() }), /value head/i],
    ['a missing model file', () => ({ modelPath: join(root, 'nope.json') }), /model/i],
    ['an unknown opponent', () => ({ opponent: 'nosuchbot' }), /opponent/],
    ['a malformed variant opponent', () => ({ opponent: 'heuristic2+!!!' }), /opponent/],
    ['a search variant that is not JSON', () => ({ opponent: `mcts2+${Buffer.from('not json').toString('base64url')}` }), /opponent/],
    ['a remote opponent', () => ({ opponent: 'remote:http://127.0.0.1:1' }), /opponent/],
    ['an opponent that cannot play the other seat', () => ({ opponent: 'ppo-nosupport' }), /support/],
    ['an unknown scenario', () => ({ scenarioId: 'no-such-scenario' }), /scenario/],
    ['an unknown side', () => ({ side: 'xx' }), /side/],
    ['an odd number of games with mirror', () => ({ games: 3, mirror: true }), /even/],
    ['no games', () => ({ games: 0 }), /games/],
    ['a gamma above 1', () => ({ gamma: 1.5 }), /gamma/],
    ['a gamma of 0', () => ({ gamma: 0 }), /gamma/],
    ['no workers', () => ({ workers: 0 }), /workers/],
  ];

  for (const [name, over, message] of cases) {
    it(`[PPO-003] ${name}: refused, no worker started, nothing written`, async () => {
      const counts = { started: 0 };
      const outDir = fresh('refused');
      const attempt = runRollout({ ...options({ outDir }), ...over(), workerCounts: counts });
      await expect(attempt).rejects.toBeInstanceOf(RolloutRefusal);
      await expect(attempt).rejects.toThrow(message);
      expect(counts.started).toBe(0);
      expect(existsSync(outDir)).toBe(false);
    });
  }

  it('[PPO-003] an existing non-empty out directory is refused and left untouched', async () => {
    const outDir = fresh('busy');
    mkdirSync(outDir);
    writeFileSync(join(outDir, 'keep.txt'), 'x');
    const counts = { started: 0 };
    await expect(runRollout({ ...options({ outDir }), workerCounts: counts })).rejects.toThrow(/not empty/);
    expect(counts.started).toBe(0);
    expect(filesOf(outDir)).toEqual(['keep.txt']);
  });

  it('[PPO-003] an out path that is a file is refused', async () => {
    const outDir = fresh('file');
    writeFileSync(outDir, 'x');
    await expect(runRollout(options({ outDir }))).rejects.toBeInstanceOf(RolloutRefusal);
  });

  it('[PPO-003] the opponent specs the arena resolves are accepted: registered ids, heuristic2 variants, mcts2 search variants; the fingerprint is the bot\'s own', () => {
    const specs = ['pass', 'random', 'heuristic', 'heuristic2', 'mcts2', `heuristic2+${Buffer.from('{}').toString('base64url')}`, `mcts2+${Buffer.from(JSON.stringify({ sims: 16 })).toString('base64url')}`];
    const prints = specs.map((s) => resolveOpponent(s).fingerprint);
    expect(new Set(prints).size).toBe(5); // heuristic2+{} is heuristic2 and mcts2+{sims:16} is mcts2 (16 simulations is its default): the same bots
    const sims32 = `mcts2+${Buffer.from(JSON.stringify({ sims: 32 })).toString('base64url')}`;
    expect(resolveOpponent(sims32).fingerprint).not.toBe(resolveOpponent('mcts2').fingerprint);
    expect(resolveOpponent(specs[5]!).fingerprint).toBe(resolveOpponent('heuristic2').fingerprint);
    for (const bad of ['', 'tactician', 'nosuchbot', 'imit', 'heuristic2+zz!', `mcts2+${Buffer.from(JSON.stringify({ sims: -5 })).toString('base64url')}`]) {
      expect(() => resolveOpponent(bad), bad).toThrow(RolloutRefusal);
    }
  });
});

// ---- the command ----------------------------------------------------------------------------------------------------------------------------------------------

function io(): CliIo & { out: string; err: string } {
  const o = {
    out: '',
    err: '',
    stdout: { write: (s: string) => ((o.out += s), true) },
    stderr: { write: (s: string) => ((o.err += s), true) },
    env: {} as Record<string, string>,
    hooks: { engine: () => ({ commit: COMMIT, dirty: false }) },
  };
  return o;
}

const cli = (outDir: string, extra: string[] = []): string[] => [
  'ppo-rollout',
  '--model', FIXTURE,
  '--scenario', 'sk-s7',
  '--side', 'am',
  '--opponent', 'pass',
  '--seeds', 'r6trn-c',
  '--games', '2',
  '--max-steps', String(MAX_STEPS),
  '--workers', '1',
  '--out', outDir,
  ...extra,
];

describe('[PPO-003] arena ppo-rollout', () => {
  it('[PPO-003] plays the episodes and writes the rollout directory (exit 0); the usage text names the command', async () => {
    const out = fresh('cli');
    const c = io();
    expect(await main(cli(out, ['--iteration', '2', '--gamma', '0.9']), c)).toBe(0);
    const r = readRollout(out);
    expect(r.manifest.seeds).toEqual(['r6trn-c-2-0', 'r6trn-c-2-1']);
    expect(r.manifest.gamma).toBe(0.9);
    expect(r.manifest.engineCommit).toBe(COMMIT);
    expect(c.out).toMatch(/ppo-rollout/);
    const help = io();
    expect(await main(['--help'], help)).toBe(0);
    expect(help.out).toMatch(/arena ppo-rollout --model <model.json> --scenario <id> --side <id> --opponent <spec> --seeds <prefix> --games <n>/);
  });

  it('[PPO-003] bad invocations exit with code 2 and write nothing: a wrong seed family, a schema 1 model, a model without a value head, an odd mirror, an unknown opponent', async () => {
    const attempts: [string, string[], RegExp][] = [
      ['family', ['--seeds', 'r6acc-x'], /r6trn/],
      ['family 5', ['--seeds', 'r5acc-x'], /r6trn/],
      ['family foo', ['--seeds', 'foo'], /r6trn/],
      ['schema 1', ['--model', writeModelFile(root, 'schema1.json', imitationModelJson())], /feature schema/i],
      ['no value head', ['--model', writeModelFile(root, 'novalue.json', imitationModelJson({ featureSchema: 2 }))], /value head/i],
      ['odd mirror', ['--games', '3', '--mirror'], /even/],
      ['opponent', ['--opponent', 'nosuchbot'], /opponent/],
      ['scenario', ['--scenario', 'nope'], /scenario/],
      ['side', ['--side', 'zz'], /side/],
      ['games', ['--games', 'abc'], /games/],
    ];
    for (const [name, extra, message] of attempts) {
      const out = fresh('cli-bad');
      const c = io();
      const code = await main([...cli(out), ...extra], c);
      expect(code, name).toBe(2);
      expect(c.err, name).toMatch(message);
      expect(existsSync(out), name).toBe(false);
    }
    const out = fresh('cli-busy');
    mkdirSync(out);
    writeFileSync(join(out, 'keep.txt'), 'x');
    expect(await main(cli(out), io())).toBe(2);
    expect(filesOf(out)).toEqual(['keep.txt']);
    for (const flag of ['--model', '--scenario', '--side', '--opponent', '--seeds', '--games', '--out']) {
      const argv = cli(fresh('cli-missing'));
      const at = argv.indexOf(flag);
      argv.splice(at, 2);
      const c = io();
      expect(await main(argv, c), flag).toBe(2);
      expect(c.err, flag).toContain(flag);
    }
  });

  it('[PPO-003] a learner failure (a value that is no float32) fails the game with the seed in the message, exits non-zero and leaves no manifest', async () => {
    const doc = JSON.parse(readFileSync(FIXTURE, 'utf8')) as { value: { layers: { weight?: number[][]; weights?: number[][]; bias: number[] }[] } };
    const layers = doc.value.layers;
    const first = layers[layers.length - 2]!; // the last hidden layer: weights 0, bias 1, so its outputs are 1
    const lastLayer = layers[layers.length - 1]!;
    const rows = (first.weight ?? first.weights)!;
    for (const row of rows) row.fill(0);
    first.bias.fill(1);
    const big = Math.fround(3e38);
    const lastRows = (lastLayer.weight ?? lastLayer.weights)!;
    for (const row of lastRows) row.fill(big); // 4 x 3e38 overflows float32 (finite in float64)
    const broken = writeModelFile(root, 'broken-value.json', doc);

    const out = fresh('fail');
    await expect(runRollout(options({ outDir: out, modelPath: broken, seedPrefix: 'r6trn-f', games: 2, mirror: false }))).rejects.toThrow(/r6trn-f-0/);
    expect(existsSync(out)).toBe(false);

    const out2 = fresh('fail-cli');
    const c = io();
    const code = await main([...cli(out2, ['--model', broken, '--seeds', 'r6trn-f'])], c);
    expect(code).not.toBe(0);
    expect(code).not.toBe(2);
    expect(c.err).toContain('r6trn-f-0');
    expect(existsSync(join(out2, 'manifest.json'))).toBe(false);
  }, 60_000);
});
