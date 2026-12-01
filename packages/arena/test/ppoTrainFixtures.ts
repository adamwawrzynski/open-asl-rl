import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { EnvInfo, GitInfo } from '../src/provenance';
import { planEpisodes, type RolloutOptions, type RolloutResult } from '../src/ppo/rollout';
import type { PpoTrainDeps, PpoTrainOptions, TrainerCall } from '../src/ppo/train';
import { TrainerError } from '../src/ppo/train';
import type { SelectionResult } from '../src/ppo/selection';

/** Fixtures of the training-driver tests: a config, a fake rollout and a fake trainer that are deterministic in their inputs, and the provenance the CLI would collect. */

export const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');
export const ENGINE_COMMIT = 'e'.repeat(40);

export const GIT: GitInfo = { commit: 'a'.repeat(40), branch: 'feat/test', dirty: false, diffHash: null, diff: null };
export const ENGINE_GIT: GitInfo = { commit: ENGINE_COMMIT, branch: null, dirty: false, diffHash: null, diff: null };
export const ENV: EnvInfo = { hostname: 'h', platform: 'linux', arch: 'x64', cpus: 4, node: 'v22', gpu: null };

/** A complete configuration (every key of PPO-005); `over` replaces top-level keys. */
export function configObject(initialModelPath: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  // iterations must be a multiple of selectEvery: a config that names only the iterations is evaluated once, at its end
  const iterations = (over['iterations'] as number | undefined) ?? 6;
  return {
    scenarioId: 'sk-s7',
    side: 'am',
    opponent: 'heuristic',
    initialModel: { path: initialModelPath, sha256: sha256(readFileSync(initialModelPath)) },
    hyper: { gamma: 0.99, lambda: 0.95, epsilon: 0.2, entropyCoef: 0.01, valueCoef: 0.5, lr: 0.0003, epochs: 2, minibatch: 64, gradClip: 0.5, seed: 7, threads: 1, network: { valueHidden: [8] } },
    gamesPerIteration: 4,
    iterations,
    selectEvery: over['iterations'] === undefined ? 2 : iterations,
    selectGames: 4,
    acceptGames: 8,
    seedPrefixes: { train: 'r6trn', select: 'r6sel', accept: 'r6acc' },
    workers: 2,
    enginePin: ENGINE_COMMIT,
    ...over,
  };
}

export function writeJson(path: string, value: unknown): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
  return path;
}

/** The options of a library run (no CLI): provenance is fixed, so nothing depends on the checkout the tests run in. */
export function trainOptions(configPath: string, outDir: string, over: Partial<PpoTrainOptions> = {}): PpoTrainOptions {
  return {
    configPath,
    outDir,
    commandLine: `arena ppo-train --config ${configPath} --out ${outDir}`,
    argv: ['ppo-train', '--config', configPath, '--out', outDir],
    cwd: '/work',
    provenance: { git: GIT, engineGit: ENGINE_GIT, env: ENV },
    ...over,
  };
}

export interface Calls {
  /** One entry per call, in order: `init`, `rollout 1`, `train 1`, `evaluate 2`, ... */
  log: string[];
  rollouts: RolloutOptions[];
  trainerCalls: TrainerCall[];
  evaluations: { run: string; iteration: number }[];
}

export interface FakeOptions {
  /** The trainer throws this in the update of iteration `k` (after writing its outputs when `writeBefore`). */
  failTrainAt?: { iteration: number; exitCode: number; message: string; writeBefore?: boolean };
  /** The evaluation throws in iteration `k`. */
  failEvaluateAt?: number;
  /** What `evaluate` returns beyond the identity fields. */
  wins?: (iteration: number) => number;
  /** A hook run inside `evaluate`, before it answers. */
  onEvaluate?: (iteration: number) => void;
  /** A hook run inside the trainer before it writes (`kind` is `init` or `update`). */
  onTrain?: (call: TrainerCall) => void;
}

/**
 * Fakes that behave like the real ones as far as the loop can tell: the rollout writes a manifest from (seeds, model sha256), the trainer derives the next model from (state in, rollout manifest) and
 * refuses to overwrite an output (as the real trainer does), the evaluation answers from the model of its iteration. Same inputs, same bytes; the models are not real models.
 */
export function fakeDeps(calls: Calls, fo: FakeOptions = {}): PpoTrainDeps {
  const rollout = async (o: RolloutOptions): Promise<RolloutResult> => {
    calls.log.push(`rollout ${String(o.iteration)}`);
    calls.rollouts.push(o);
    if (existsSync(o.outDir) && readdirSync(o.outDir).length > 0) throw new Error(`fake rollout: ${o.outDir} is not empty`);
    mkdirSync(o.outDir, { recursive: true });
    const manifest = { schema: 1, modelSha256: sha256(readFileSync(o.modelPath)), seeds: planEpisodes(o).seeds, games: o.games, gamma: o.gamma, opponent: o.opponent };
    writeFileSync(join(o.outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    return { manifest: manifest as never, outDir: o.outDir };
  };
  const train = async (call: TrainerCall): Promise<void> => {
    calls.log.push(call.kind === 'init' ? 'init' : `train ${String(call.iteration)}`);
    calls.trainerCalls.push(call);
    fo.onTrain?.(call);
    for (const out of [call.outModel, call.outState]) if (existsSync(out)) throw new TrainerError(`train_ppo: refused: exists: the trainer never overwrites an output (${out})`, 2);
    mkdirSync(dirname(call.outModel), { recursive: true });
    if (call.kind === 'init') {
      const source = call.init.replace(/^init:model:/, '');
      const model = JSON.stringify({ iteration: 0, source: call.init === 'init:scratch' ? 'scratch' : sha256(readFileSync(source)) });
      writeFileSync(call.outModel, `${model}\n`);
      writeFileSync(call.outState, `state 0 ${sha256(model)}\n`);
      return;
    }
    const fail = fo.failTrainAt?.iteration === call.iteration ? fo.failTrainAt : undefined;
    const manifestBytes = readFileSync(join(call.rollout, 'manifest.json'));
    const model = JSON.stringify({ iteration: call.iteration, state: sha256(readFileSync(call.stateIn)), rollout: sha256(manifestBytes), config: sha256(readFileSync(call.config)) });
    if (fail === undefined || fail.writeBefore === true) {
      writeFileSync(call.outModel, `${model}\n`);
      writeFileSync(call.outState, `state ${String(call.iteration)} ${sha256(model)}\n`);
    }
    if (fail !== undefined) throw new TrainerError(fail.message, fail.exitCode);
    const metrics = {
      schema: 1,
      iteration: call.iteration,
      modelSha256Out: sha256(`${model}\n`),
      decisions: 100 + call.iteration,
      nonForcedDecisions: 70,
      episodes: 4,
      meanEpisodeReturn: 0.1 * call.iteration,
      winRate: 0.5,
      explainedVariance: 0.2,
      ratioCheck: { meanAbsLogRatio: 1e-7, maxAbsLogRatio: 2e-6, tolerance: 1e-3 },
      policyLoss: 0.1 * call.iteration,
      entropy: 1.2,
      approxKl: { mean: 0.001, max: 0.002 },
      clipFraction: 0.05,
    };
    writeFileSync(call.metricsOut, `${JSON.stringify(metrics)}\n`);
  };
  const evaluate = async (o: { run: string; iteration: number }): Promise<SelectionResult> => {
    calls.log.push(`evaluate ${o.iteration}`);
    calls.evaluations.push({ run: o.run, iteration: o.iteration });
    fo.onEvaluate?.(o.iteration);
    if (fo.failEvaluateAt === o.iteration) throw new Error(`fake evaluate failed at ${o.iteration}`);
    const wins = fo.wins?.(o.iteration) ?? o.iteration;
    return { iteration: o.iteration, modelSha256: sha256(readFileSync(join(o.run, 'models', `iter-${o.iteration}.json`))), games: 4, wins, losses: 4 - wins, draws: 0, capped: 0, winRate: wins / 4 };
  };
  return { rollout, train, evaluate, now: counterClock(), loadavg: () => [1, 2, 3] };
}

/** A clock that advances 5 ms per reading, so timings are deterministic. */
export function counterClock(): () => number {
  let t = 1_000;
  return () => (t += 5);
}

export const newCalls = (): Calls => ({ log: [], rollouts: [], trainerCalls: [], evaluations: [] });

export const readJsonl = (path: string): Record<string, unknown>[] =>
  readFileSync(path, 'utf8')
    .split('\n')
    .filter((l) => l.length > 0)
    .map((l) => JSON.parse(l) as Record<string, unknown>);

export const readJson = (path: string): Record<string, unknown> => JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
