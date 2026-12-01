import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { REMOTE_PREFIX, findBot, type BotRuntime, type ImitationModel } from '@asl/bots';
import { newGame, scenarioById } from '@asl/content';
import { botFingerprint } from '../play';
import { assertPpoPrefix } from '../seedPrefixes';
import { isVariantSpec, resolveVariant } from '../variant';
import { DEFAULT_MAX_STEPS } from './episode';
import { loadRolloutModel } from './policy';
import type { EpisodeOutput, EpisodeTask } from './rolloutEpisode';
import { ROLLOUT_FILES, assembleRollout, writeShards, type RolloutFile } from './shards';
import type { RolloutJob, RolloutReply, RolloutWorkerData } from './rolloutWorker';

/** A bad request (PPO-003): refused before any game is played, with nothing written. The command maps it to exit code 2. */
export class RolloutRefusal extends Error {}

const refuse = (message: string): never => {
  throw new RolloutRefusal(message);
};

export interface RolloutOptions {
  /** The model JSON: feature schema 2 with a value head. */
  modelPath: string;
  scenarioId: string;
  /** The learner's side. */
  side: string;
  /** The opponent's bot spec (it plays every other side of the scenario). */
  opponent: string;
  /** The seed prefix, `r6trn*`. Episode seed `i` is `<prefix>-<i>`, or `<prefix>-<iteration>-<i>` with `iteration`. */
  seedPrefix: string;
  /** Episodes. With `mirror` it must be even: `games / 2` seeds, each played with its mirror. */
  games: number;
  mirror: boolean;
  /** The rollout directory: created, or an existing EMPTY directory. */
  outDir: string;
  iteration?: number;
  /** The discount of the shaped reward (PPO-002), in (0, 1]. */
  gamma: number;
  /** Worker threads (clamped to the number of episodes). */
  workers: number;
  /** Step limit of an episode; default 6000 (the arena's). 0 is allowed here (every episode is then empty: a test of the empty-episode count). */
  maxSteps?: number;
  /** The engine commit the rollout is played with (recorded in the manifest). */
  engineCommit: string;
  /** Test hook: the pool counts the worker threads it starts and sees exit. */
  workerCounts?: { started: number; exited?: number };
}

/** The manifest (PPO-003; `schema` 1). `maxSteps` is the one key beyond the interface file: the step limit changes the data (capped episodes). Nothing in it depends on the machine or the time. */
export interface RolloutManifest {
  schema: 1;
  featureSchema: 2;
  modelSha256: string;
  scenarioId: string;
  side: string;
  opponent: string;
  opponentFingerprint: string;
  seeds: string[];
  mirror: boolean;
  gamma: number;
  engineCommit: string;
  maxSteps: number;
  counts: { episodes: number; decisions: number; forced: number; candidates: number; wins: number; losses: number; draws: number; capped: number; emptyEpisodes: number };
  files: Record<RolloutFile, string>;
  contextNames: string[];
  candidateNames: string[];
  /** Per episode: `phiStart` (Phi at the first learner decision, null for an empty episode), `shapingSum` (the shaped terms, the terminal excluded) and `terminal` (the terminal term) are diagnostics for the pilot (PPO-006 check 5), written with 12 significant digits. */
  episodes: { ord: number; seed: string; mirror: boolean; result: string; decisions: number; capped: boolean; phiStart: number | null; shapingSum: number; terminal: number }[];
}

/** A diagnostic float of the manifest: 12 significant digits (deterministic, and free of the last bits of a sum); -0 is written as 0. */
const diagnostic = (x: number): number => Number(x.toPrecision(12)) + 0;

export interface RolloutResult {
  manifest: RolloutManifest;
  outDir: string;
}

export interface ResolvedOpponent {
  bot: BotRuntime;
  /** `id@version#paramsHash`, as the arena keys its games. */
  fingerprint: string;
}

/**
 * The bot an opponent spec names, validated as the arena resolves specs (`resolveSpec`): a `heuristic2+...`, `greedy2`, `mcts2` or `imit` spec (well-formed AND valid, `resolveVariant`), else a
 * REGISTERED bot id (`findBot`). Unlike the registry's `resolveBot`, an unknown id is refused here instead of silently becoming `random`. A `remote:` bot is refused: the rollout must be
 * reproducible byte for byte, and a bot served elsewhere is not under its control.
 */
export function resolveOpponent(spec: string): ResolvedOpponent {
  if (spec.length === 0) return refuse('the opponent spec is empty');
  if (spec.startsWith(REMOTE_PREFIX)) return refuse(`the opponent "${spec}" is a remote bot: a rollout plays local bots only (it must be reproducible byte for byte)`);
  let bot: BotRuntime | undefined;
  if (isVariantSpec(spec)) {
    try {
      bot = resolveVariant(spec);
    } catch (e) {
      return refuse(`the opponent "${spec}" is not a bot the arena can resolve: ${e instanceof Error ? e.message : String(e)}`);
    }
  } else {
    bot = findBot(spec);
    if (bot === undefined) return refuse(`the opponent "${spec}" is not a registered bot id, nor a heuristic2+<overrides> / mcts2+<overrides> variant spec`);
  }
  return { bot, fingerprint: botFingerprint(bot) };
}

const TSX_LOADER = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

/** The episode seeds of a rollout, in task order: seed `i` followed by its mirror when `mirror`. */
export function planEpisodes(opts: Pick<RolloutOptions, 'seedPrefix' | 'games' | 'mirror' | 'iteration'>): { seeds: string[]; tasks: EpisodeTask[] } {
  const count = opts.mirror ? opts.games / 2 : opts.games;
  const seeds = Array.from({ length: count }, (_, i) => (opts.iteration === undefined ? `${opts.seedPrefix}-${i}` : `${opts.seedPrefix}-${opts.iteration}-${i}`));
  const tasks: EpisodeTask[] = [];
  for (const seed of seeds) {
    tasks.push({ ord: tasks.length, seed, mirror: false });
    if (opts.mirror) tasks.push({ ord: tasks.length, seed, mirror: true });
  }
  return { seeds, tasks };
}

/** Every refusal of PPO-003, in one place, before any game and before anything is written. Returns what the run needs. */
function check(opts: RolloutOptions): { modelBytes: Buffer; opponent: ResolvedOpponent; maxSteps: number; contextNames: string[]; candidateNames: string[] } {
  if (!Number.isSafeInteger(opts.games) || opts.games < 1) refuse(`games must be a positive integer, got ${String(opts.games)}`);
  if (opts.mirror && opts.games % 2 !== 0) refuse(`games must be even with mirror (games/2 seeds, each with its mirror), got ${opts.games}`);
  if (!Number.isFinite(opts.gamma) || opts.gamma <= 0 || opts.gamma > 1) refuse(`gamma must be in (0, 1], got ${String(opts.gamma)}`);
  if (!Number.isSafeInteger(opts.workers) || opts.workers < 1) refuse(`workers must be a positive integer, got ${String(opts.workers)}`);
  const maxSteps = opts.maxSteps ?? DEFAULT_MAX_STEPS;
  if (!Number.isSafeInteger(maxSteps) || maxSteps < 0) refuse(`maxSteps must be a non-negative integer, got ${String(maxSteps)}`);
  if (opts.iteration !== undefined && (!Number.isSafeInteger(opts.iteration) || opts.iteration < 0)) refuse(`iteration must be a non-negative integer, got ${String(opts.iteration)}`);
  if (opts.engineCommit.length === 0) refuse('the engine commit is unknown (it is recorded in the manifest)');
  try {
    assertPpoPrefix(opts.seedPrefix, 'ppo-rollout');
  } catch (e) {
    refuse((e as Error).message);
  }

  let modelBytes: Buffer;
  let model: ImitationModel;
  try {
    modelBytes = readFileSync(opts.modelPath);
  } catch (e) {
    return refuse(`the model ${opts.modelPath} cannot be read: ${(e as Error).message}`);
  }
  try {
    model = loadRolloutModel(modelBytes, opts.modelPath);
  } catch (e) {
    return refuse((e as Error).message);
  }

  const scenario = scenarioById(opts.scenarioId);
  if (!scenario) return refuse(`unknown scenario ${opts.scenarioId}`);
  const sides = [...newGame(scenario, 'ppo-rollout-check', { los: 'grid' }).state.sides];
  if (!sides.includes(opts.side as (typeof sides)[number])) return refuse(`${opts.side} is not a side of ${opts.scenarioId} (${sides.join(', ')})`);
  const opponent = resolveOpponent(opts.opponent);
  for (const s of sides) {
    if (s !== opts.side && !opponent.bot.supports(scenario, s)) refuse(`the opponent ${opponent.bot.id} does not support side ${s} of ${opts.scenarioId}`);
  }

  if (existsSync(opts.outDir)) {
    if (!statSync(opts.outDir).isDirectory()) refuse(`--out ${opts.outDir} exists and is not a directory`);
    if (readdirSync(opts.outDir).length > 0) refuse(`--out ${opts.outDir} is not empty: a rollout never overwrites or mixes with files already there`);
  }
  return { modelBytes, opponent, maxSteps, contextNames: [...model.contextFeatureNames], candidateNames: [...model.candidateFeatureNames] };
}

/** Plays `tasks` on worker threads (each loads the model once) and returns the outputs in task order. The first failure stops the run and rejects (the seed is in the message); every thread is gone when this settles. */
function playOnWorkers(tasks: EpisodeTask[], data: RolloutWorkerData, workers: number, counts: RolloutOptions['workerCounts']): Promise<EpisodeOutput[]> {
  const script = new URL('./rolloutWorker.ts', import.meta.url);
  const outputs = new Array<EpisodeOutput>(tasks.length);
  const started: { worker: Worker; exited: Promise<void> }[] = [];
  return new Promise<EpisodeOutput[]>((resolve, reject) => {
    let next = 0;
    let finished = 0;
    let over = false;
    const stop = (done: () => void): void => {
      if (over) return;
      over = true;
      for (const { worker } of started) void worker.terminate();
      void Promise.all(started.map((w) => w.exited)).then(done);
    };
    const fail = (message: string): void => stop(() => reject(new Error(message)));

    const startWorker = (): void => {
      const worker = new Worker(script, { execArgv: ['--import', TSX_LOADER], workerData: data });
      if (counts) counts.started++;
      let markExited = (): void => {};
      started.push({ worker, exited: new Promise<void>((r) => (markExited = r)) });
      let current: EpisodeTask | null = null;
      const dispatch = (): void => {
        if (over) return;
        const task = tasks[next++];
        if (!task) {
          current = null;
          void worker.terminate();
          return;
        }
        current = task;
        worker.postMessage({ task } satisfies RolloutJob);
      };
      worker.on('message', (reply: RolloutReply) => {
        if (over) return;
        if ('error' in reply) return fail(`ppo-rollout: episode ${reply.ord} failed: ${reply.error}`);
        outputs[reply.ord] = reply.output;
        current = null;
        if (++finished === tasks.length) return stop(() => resolve(outputs));
        dispatch();
      });
      worker.on('error', (e) => fail(`ppo-rollout: a worker failed${current ? ` on episode ${current.ord} (seed ${current.seed})` : ''}: ${e instanceof Error ? e.message : String(e)}`));
      worker.on('exit', (code) => {
        if (counts) counts.exited = (counts.exited ?? 0) + 1;
        markExited();
        if (!over && current) fail(`ppo-rollout: a worker exited with code ${code} on episode ${current.ord} (seed ${current.seed})`);
      });
      dispatch();
    };
    const count = Math.max(1, Math.min(workers, tasks.length));
    for (let i = 0; i < count; i++) startWorker();
  });
}

/**
 * `arena ppo-rollout` as a function (PPO-003): plays the episodes of the learner with the policy of the model (softmax of the logits at temperature 1, sampled with `rngFor(seed, side, 'ppo')`)
 * against the opponent, and writes the shards and the manifest into `outDir`. Every refusal (`RolloutRefusal`) comes before any worker starts and with nothing written (an empty `outDir` that
 * did not exist is not created). The files are written only after every episode has finished, the manifest last; a failure (an episode, a worker, the disk) leaves no manifest and removes what
 * was written. The files depend only on the model, the seeds, the opponent, `gamma`, `maxSteps` and the engine, not on `workers` and not on the time or the machine.
 */
export async function runRollout(opts: RolloutOptions): Promise<RolloutResult> {
  const { modelBytes, opponent, maxSteps, contextNames, candidateNames } = check(opts);
  const modelSha256 = sha256(modelBytes);
  const { seeds, tasks } = planEpisodes(opts);
  const data: RolloutWorkerData = { modelPath: opts.modelPath, modelSha256, scenarioId: opts.scenarioId, side: opts.side, opponent: opts.opponent, gamma: opts.gamma, maxSteps };
  const outputs = await playOnWorkers(tasks, data, opts.workers, opts.workerCounts);
  for (const o of outputs) {
    if (o.opponentFingerprint !== opponent.fingerprint) {
      throw new Error(`ppo-rollout: episode ${o.ord} (seed ${tasks[o.ord]!.seed}) was played against ${o.opponentFingerprint}, but the opponent "${opts.opponent}" is ${opponent.fingerprint} here`);
    }
  }

  const sizes = { FC: contextNames.length, FK: candidateNames.length };
  const arrays = assembleRollout(
    outputs.map((o) => o.arrays),
    sizes,
  );
  const count = (result: string): number => outputs.filter((o) => o.result === result).length;
  const created = !existsSync(opts.outDir);
  const written: string[] = [];
  try {
    mkdirSync(opts.outDir, { recursive: true });
    const files = writeShards(opts.outDir, arrays, (name) => written.push(name));
    const manifest: RolloutManifest = {
      schema: 1,
      featureSchema: 2,
      modelSha256,
      scenarioId: opts.scenarioId,
      side: opts.side,
      opponent: opts.opponent,
      opponentFingerprint: opponent.fingerprint,
      seeds,
      mirror: opts.mirror,
      gamma: opts.gamma,
      engineCommit: opts.engineCommit,
      maxSteps,
      counts: {
        episodes: outputs.length,
        decisions: arrays.decisions,
        forced: outputs.reduce((s, o) => s + o.forced, 0),
        candidates: arrays.candidates,
        wins: count('win'),
        losses: count('loss'),
        draws: count('draw'),
        capped: count('capped'),
        emptyEpisodes: outputs.filter((o) => o.arrays.decisions === 0).length,
      },
      files,
      contextNames,
      candidateNames,
      episodes: outputs.map((o) => ({
        ord: o.ord,
        seed: tasks[o.ord]!.seed,
        mirror: tasks[o.ord]!.mirror,
        result: o.result,
        decisions: o.arrays.decisions,
        capped: o.capped,
        phiStart: o.shaping.phiStart === null ? null : diagnostic(o.shaping.phiStart),
        shapingSum: diagnostic(o.shaping.shapingSum),
        terminal: diagnostic(o.shaping.terminal),
      })),
    };
    writeFileSync(join(opts.outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    return { manifest, outDir: opts.outDir };
  } catch (e) {
    if (created) rmSync(opts.outDir, { recursive: true, force: true });
    else for (const name of [...written, 'manifest.json']) rmSync(join(opts.outDir, name), { force: true });
    throw e;
  }
}

export { ROLLOUT_FILES };
