import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { loadavg as osLoadavg } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MLFLOW_EXPERIMENT, MlflowClient, type MlflowMetric } from '../mlflow';
import type { EnvInfo, GitInfo, RunManifest } from '../provenance';
import { newRunId } from '../provenance';
import { writeAtomic } from '../tune/run';
import { loadPpoConfig, PpoTrainRefusal, type PpoConfig } from './config';
import { DEFAULT_MAX_STEPS } from './episode';
import { RolloutRefusal, runRollout, type RolloutOptions, type RolloutResult } from './rollout';
import { SelectionRefusal, evaluateCheckpoint, type EvaluateOptions, type SelectionResult } from './selection';

export { PpoTrainRefusal };

/** Iterations of a pilot (PPO-006). */
export const PILOT_ITERATIONS = 3;
export const DEFAULT_PYTHON_CMD = 'uv run --no-sync python';
export const TRAINING_GAMES_NOTE = 'reproducible from (seed, model sha256, opponent, engine commit)';
const DEFAULT_MLFLOW_URI = 'http://127.0.0.1:5000';
const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

/** The run failed after it started (a trainer, a rollout or an evaluation failure): `run.json` says `failed`. `exitCode` 2 for a refusal of the trainer or the rollout, 1 otherwise. */
export class PpoTrainFailure extends Error {
  constructor(
    message: string,
    readonly exitCode: 1 | 2,
  ) {
    super(message);
  }
}

/** The trainer process (or its stand-in) failed; `exitCode` is the process's. */
export class TrainerError extends Error {
  constructor(
    message: string,
    readonly exitCode: number,
  ) {
    super(message);
  }
}

/** One call of the Python trainer, as the CLI of `asl_rl.train_ppo` takes it: the initialisation of iteration 0 (`--init`) or one update. Every path is absolute. */
export type TrainerCall =
  | { kind: 'init'; init: string; config: string; outModel: string; outState: string }
  | { kind: 'update'; iteration: number; rollout: string; stateIn: string; config: string; outModel: string; outState: string; metricsOut: string };

/** Runs one trainer call; it writes its outputs itself (as the real trainer does) and rejects with a `TrainerError` when it fails. */
export type TrainFn = (call: TrainerCall) => Promise<void>;

/** The arguments of `python -m asl_rl.train_ppo` for a call. */
export function trainerArgs(call: TrainerCall): string[] {
  if (call.kind === 'init') return ['-m', 'asl_rl.train_ppo', '--init', call.init, '--config', call.config, '--out-model', call.outModel, '--out-state', call.outState];
  return ['-m', 'asl_rl.train_ppo', '--rollout', call.rollout, '--state-in', call.stateIn, '--iteration', String(call.iteration), '--out-model', call.outModel, '--out-state', call.outState, '--config', call.config, '--metrics-out', call.metricsOut];
}

/**
 * The real trainer: `<pythonCmd> -m asl_rl.train_ppo ...` as a subprocess in `cwd` (the `python/` directory), the environment passing through. `pythonCmd` is split on white space (`uv run --no-sync python`).
 * A non-zero exit rejects with a `TrainerError` carrying the exit code and the end of stderr (the trainer's `train_ppo: refused: ...` line) next to the arguments.
 */
export function subprocessTrainer(pythonCmd: string, cwd: string, env: Record<string, string | undefined>, logFile?: string): TrainFn {
  const parts = pythonCmd.trim().split(/\s+/).filter((p) => p.length > 0);
  if (parts.length === 0) throw new PpoTrainRefusal('--python-cmd is empty');
  return (call) =>
    new Promise<void>((resolveCall, reject) => {
      const args = [...parts.slice(1), ...trainerArgs(call)];
      const shown = `${parts.join(' ')} ${trainerArgs(call).join(' ')}`;
      const child = spawn(parts[0]!, args, { cwd, env: { ...process.env, ...env } as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'] });
      let tail = '';
      // the whole output of every call, successful or not, goes to the log file (the message of a failure keeps only its tail)
      const toLog = (text: string): void => {
        if (logFile === undefined) return;
        try {
          mkdirSync(dirname(logFile), { recursive: true });
          appendFileSync(logFile, text);
        } catch {
          /* a log that cannot be written never fails the training */
        }
      };
      toLog(`\n=== ${new Date().toISOString()} ${shown}\n`);
      const keep = (b: Buffer): void => {
        const text = b.toString('utf8');
        tail = (tail + text).slice(-4000);
        toLog(text);
      };
      child.stdout.on('data', keep);
      child.stderr.on('data', keep);
      child.on('error', (e) => toLog(`=== cannot start: ${e.message}\n`));
      child.on('error', (e) => reject(new TrainerError(`cannot start the trainer command "${parts[0]}" (${e.message}); command: ${shown}`, 1)));
      child.on('close', (code, signal) => {
        toLog(`=== exit ${code === null ? `signal ${String(signal)}` : `code ${code}`}\n`);
        if (code === 0) return resolveCall();
        reject(new TrainerError(`the trainer exited with ${code === null ? `signal ${String(signal)}` : `code ${code}`}: ${tail.trim() || '(no output)'}\n  command: ${shown}`, code ?? 1));
      });
    });
}

/** Where the output of the trainer of every call is appended: `<run>/logs/trainer.log`. */
export const defaultTrainerLog = (outDir: string): string => join(outDir, 'logs', 'trainer.log');

/**
 * The rollout of iteration `iteration` of a run: the one place that says which model, seeds, opponent and size an iteration is played with, shared by the loop and by the pilot's re-run of iteration 1 on one
 * worker (PPO-006 check 3), so the two cannot drift apart. A pilot plays on the seeds `<train prefix>-pilot-<k>-<i>`.
 */
export function iterationRolloutOptions(config: PpoConfig, o: { pilot: boolean; iteration: number; modelPath: string; outDir: string; workers: number; engineCommit: string }): RolloutOptions {
  return {
    modelPath: o.modelPath,
    scenarioId: config.scenarioId,
    side: config.side,
    opponent: config.opponent,
    seedPrefix: o.pilot ? `${config.seedPrefixes.train}-pilot` : config.seedPrefixes.train,
    games: config.gamesPerIteration,
    mirror: true,
    outDir: o.outDir,
    iteration: o.iteration,
    gamma: config.hyper.gamma,
    workers: o.workers,
    maxSteps: DEFAULT_MAX_STEPS,
    engineCommit: o.engineCommit,
  };
}

export interface PpoTrainOptions {
  /** `experiments/r6-ppo-<cell>.json`. */
  configPath: string;
  /** The run directory: created, or an existing empty one; with `resume` an existing run. */
  outDir: string;
  resume?: boolean;
  /** PPO-006: 3 iterations of the configured size on `r6trn-pilot-<k>-<i>`, no selection evaluation, `run.json` says `pilot: true`. */
  pilot?: boolean;
  /** Overrides `workers` of the configuration (it does not change a byte of the models, so it is not part of the hash). */
  workers?: number;
  /** Log to MLflow: `true` logs (also when the configuration says `mlflow: false`), `false` does not (also when it says `true`: the pilot), absent follows the configuration. */
  mlflow?: boolean;
  /** Keep `rollouts/iter-<k>` whatever the configuration says (the pilot's check 3 needs the rollout of iteration 1); absent follows `keepRollouts` of the configuration. Not part of the configuration hash. */
  keepRollouts?: boolean;
  /** The trainer command; default `uv run --no-sync python`, run in `<repo>/python`. */
  pythonCmd?: string;
  pythonCwd?: string;
  /** Extra environment variables of the trainer process (the process's own pass through). */
  env?: Record<string, string | undefined>;
  /** Library-only: stop after this iteration has finished (its selection included), as a run killed there would be; `run.json` stays `running`. 0 stops after the initialisation. */
  stopAfter?: number;
  commandLine: string;
  argv: string[];
  cwd: string;
  provenance: { git: GitInfo; engineGit: GitInfo; env: EnvInfo };
}

export interface PpoTrainDeps {
  rollout?: (options: RolloutOptions) => Promise<RolloutResult>;
  train?: TrainFn;
  evaluate?: (options: EvaluateOptions) => Promise<SelectionResult>;
  /** Milliseconds; default `Date.now`. */
  now?: () => number;
  /** Default `os.loadavg`. */
  loadavg?: () => number[];
  mlflowClient?: MlflowClient | null;
  /** Applied to what is sent to MLflow (the CLI redacts the home directory). */
  redact?: <T>(value: T) => T;
  log?: (message: string) => void;
}

export interface PpoTrainResult {
  status: 'finished' | 'running';
  iterationsDone: number;
  runDir: string;
  mlflowRunId?: string;
}

type Obj = Record<string, unknown>;

interface RunJson extends RunManifest {
  configHash: string;
  pilot: boolean;
  status: 'running' | 'finished' | 'failed';
  iterations: number;
  iterationsDone: number;
  /** sha256 of the model file of every iteration, `"0"` (the initial model) included. */
  models: Record<string, string>;
  initialModel: Obj;
  trainingGames: string;
  maxSteps: number;
  error?: string;
  failedIteration?: number;
  resumes?: Obj[];
}

const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');
const fileSha = (path: string): string => sha256(readFileSync(path));
const refuse = (message: string): never => {
  throw new PpoTrainRefusal(message);
};

/** Reads a JSONL file; a torn last line (the writer was killed in the middle of it) is cut off the file, any other malformed line is a refusal. */
function readJsonl(path: string): Obj[] {
  if (!existsSync(path)) return [];
  let text = readFileSync(path, 'utf8');
  if (text.length > 0 && !text.endsWith('\n')) {
    const cut = text.lastIndexOf('\n') + 1;
    try {
      JSON.parse(text.slice(cut));
      appendFileSync(path, '\n');
      text += '\n';
    } catch {
      truncateSync(path, Buffer.byteLength(text.slice(0, cut)));
      text = text.slice(0, cut);
    }
  }
  return text
    .split('\n')
    .filter((l) => l.length > 0)
    .map((l, i) => {
      try {
        return JSON.parse(l) as Obj;
      } catch {
        return refuse(`${path} line ${i + 1} is not JSON: the run directory is damaged`);
      }
    });
}

function checkEngine(engine: GitInfo, pin: string): void {
  if (engine.commit === null) refuse('the commit of the engine checkout cannot be read (the games are reproducible from it)');
  const same = engine.commit === pin || (pin.length >= 7 && engine.commit!.startsWith(pin));
  if (!same) refuse(`the engine is at ${engine.commit}, the configuration is pinned to ${pin}: the training games run on the pinned engine`);
  if (engine.dirty) refuse(`the engine working tree is dirty (it must be the pinned commit ${engine.commit} itself)`);
}

/** The values a metric is logged under: numbers only, nested keys joined with `.`, arrays by index. */
function flattenNumbers(prefix: string, v: unknown, out: Map<string, number>): void {
  if (typeof v === 'number') {
    if (Number.isFinite(v)) out.set(prefix, v);
  } else if (Array.isArray(v)) v.forEach((x, i) => flattenNumbers(`${prefix}.${i}`, x, out));
  else if (v !== null && typeof v === 'object') for (const [k, x] of Object.entries(v)) flattenNumbers(`${prefix}.${k}`, x, out);
}

/**
 * The training loop (PPO-005): `arena ppo-train` as a function. Per iteration `k`: the rollout of the model `iter-(k-1)` on the seeds of that iteration, one trainer update to `iter-k` (+ state), the
 * rollout directory deleted (unless `keepRollouts`), ONE line in `metrics.jsonl` (written last; the run directory is the state), and, every `selectEvery` iterations of a full run, the selection evaluation
 * of the checkpoint. A resumed run produces the same models as an uninterrupted one: an iteration without a metrics line is redone from its start (its leftovers are removed), and the chain of models up to
 * the last metrics line is verified first. Throws `PpoTrainRefusal` before any game (bad or changed configuration, directory, engine) and `PpoTrainFailure` when the run fails after it started.
 */
export async function runPpoTrain(opts: PpoTrainOptions, deps: PpoTrainDeps = {}): Promise<PpoTrainResult> {
  const now = deps.now ?? Date.now;
  const loadavg = deps.loadavg ?? (() => osLoadavg());
  const log = deps.log ?? (() => {});
  const rollout = deps.rollout ?? runRollout;
  const evaluate = deps.evaluate ?? ((o: EvaluateOptions) => evaluateCheckpoint(o));
  const outDir = resolve(opts.outDir);
  const pilot = opts.pilot === true;

  // ---- everything that can be refused comes before the first game and before anything is created
  const loaded = loadPpoConfig(opts.configPath);
  const config: PpoConfig = loaded.config;
  const workers = opts.workers ?? config.workers;
  if (!Number.isSafeInteger(workers) || workers < 1) refuse(`workers must be a positive integer, got ${String(workers)}`);
  if (opts.stopAfter !== undefined && (!Number.isSafeInteger(opts.stopAfter) || opts.stopAfter < 0)) refuse(`stopAfter must be a non-negative integer, got ${String(opts.stopAfter)}`);
  checkEngine(opts.provenance.engineGit, config.enginePin);
  const total = pilot ? PILOT_ITERATIONS : config.iterations;
  const limit = Math.min(total, opts.stopAfter ?? total);
  const runJsonPath = join(outDir, 'run.json');
  const hyperPath = join(outDir, 'ppo-hyper.json');
  const metricsPath = join(outDir, 'metrics.jsonl');
  const selectionPath = join(outDir, 'selection.jsonl');
  const modelPath = (k: number): string => join(outDir, 'models', `iter-${k}.json`);
  const statePath = (k: number): string => join(outDir, 'models', `iter-${k}.pt`);

  const initial = config.initialModel;
  const initialPath = 'path' in initial ? resolve(initial.path) : undefined;
  const normalisationPath = 'scratch' in initial ? resolve(initial.normalisationFrom) : undefined;
  const checkInitial = (): Obj => {
    if (initialPath !== undefined && 'path' in initial) {
      if (!existsSync(initialPath)) return refuse(`the initial model ${initialPath} does not exist`);
      const actual = fileSha(initialPath);
      if (actual !== initial.sha256) return refuse(`the initial model ${initialPath} has sha256 ${actual}, the configuration says ${initial.sha256}`);
      return { path: initialPath, sha256: actual };
    }
    if (!existsSync(normalisationPath!)) return refuse(`the normalisation source ${normalisationPath} (initialModel.normalisationFrom) does not exist`);
    return { scratch: true, normalisationFrom: normalisationPath, normalisationFromSha256: fileSha(normalisationPath!) };
  };

  let run: RunJson;
  let metrics: Obj[] = [];
  let selections: Obj[] = [];
  if (opts.resume === true) {
    if (!existsSync(runJsonPath)) return refuse(`--resume: ${outDir} has no run.json (nothing to resume)`);
    try {
      run = JSON.parse(readFileSync(runJsonPath, 'utf8')) as RunJson;
    } catch (e) {
      return refuse(`${runJsonPath} is not JSON: ${(e as Error).message}`);
    }
    if (run.configHash !== loaded.hash) refuse(`the configuration hash ${loaded.hash} differs from the one recorded in ${runJsonPath} (${run.configHash}): a run is resumed with the configuration it was started with`);
    if ((run.pilot === true) !== pilot) refuse(`${outDir} is ${run.pilot === true ? 'a pilot' : 'a full'} run and this is ${pilot ? 'a pilot' : 'a full'} invocation (pilot flag of run.json)`);
    if (!existsSync(join(outDir, 'config.json')) || loadPpoConfig(join(outDir, 'config.json')).hash !== run.configHash) refuse(`${join(outDir, 'config.json')} is missing or is not the frozen configuration of this run`);
    if (!existsSync(hyperPath)) refuse(`${hyperPath} is missing: the run directory is damaged`);
    metrics = readJsonl(metricsPath);
    selections = readJsonl(selectionPath);
    metrics.forEach((m, i) => {
      if (m['iteration'] !== i + 1) refuse(`${metricsPath}: line ${i + 1} is iteration ${String(m['iteration'])}, expected ${i + 1}`);
    });
    if (metrics.length > total) refuse(`${metricsPath} has ${metrics.length} iterations, the run has ${total}`);
    // the chain: every model and state up to the last metrics line, and their hashes
    for (let k = 0; k <= metrics.length; k++) {
      if (k === 0 && metrics.length === 0) break; // iteration 0 alone is checked below (it may be half-built)
      for (const p of [modelPath(k), statePath(k)]) if (!existsSync(p)) refuse(`the chain of models is broken: ${p} is missing`);
      const expected = k === 0 ? run.models['0'] : (metrics[k - 1]!['modelSha256'] as string);
      const actual = fileSha(modelPath(k));
      if (expected !== undefined && actual !== expected) refuse(`${modelPath(k)} has sha256 ${actual}, the run recorded ${expected}`);
      if (k > 0) {
        const stateExpected = metrics[k - 1]!['stateSha256'];
        if (typeof stateExpected === 'string' && fileSha(statePath(k)) !== stateExpected) refuse(`${statePath(k)} has a different sha256 than the run recorded (${stateExpected})`);
      }
      if (run.models[String(k)] !== undefined && run.models[String(k)] !== actual) refuse(`${modelPath(k)} has sha256 ${actual}, run.json recorded ${run.models[String(k)]}`);
    }
    // the crash window between a metrics line and the save of run.json: the model of a finished iteration (its file verified against the metrics line above) is recorded now, so that selection and
    // acceptance do not find run.json recording nothing for it
    for (let k = 1; k <= metrics.length; k++) run.models[String(k)] ??= metrics[k - 1]!['modelSha256'] as string;
  } else {
    if (existsSync(outDir)) {
      if (!statSync(outDir).isDirectory()) refuse(`--out ${outDir} exists and is not a directory`);
      if (readdirSync(outDir).length > 0) refuse(`--out ${outDir} is not empty: start in a new directory, or use --resume to continue the run that is there`);
    }
    run = undefined as unknown as RunJson; // created below, after the initial model is checked
  }

  const started = now();
  const git = opts.provenance.git;
  const engineGit = opts.provenance.engineGit;
  const initialRecord = opts.resume === true ? run!.initialModel : checkInitial();
  if (opts.resume !== true) {
    mkdirSync(join(outDir, 'models'), { recursive: true });
    writeFileSync(join(outDir, 'config.json'), loaded.text);
    const hyper = { ...config.hyper, network: { valueHidden: config.hyper.network.valueHidden, ...(normalisationPath !== undefined ? { normalisationFrom: normalisationPath } : {}) } };
    writeFileSync(hyperPath, `${JSON.stringify(hyper, null, 2)}\n`);
    if (git.diff !== null) {
      mkdirSync(join(outDir, 'diffs'), { recursive: true });
      writeFileSync(join(outDir, 'diffs', `${git.diffHash}.patch`), git.diff);
    }
    run = {
      id: newRunId(new Date(started)),
      command: opts.commandLine,
      argv: [...opts.argv],
      cwd: opts.cwd,
      params: { mode: 'ppo-train', config: resolve(opts.configPath), workers, pythonCmd: opts.pythonCmd ?? DEFAULT_PYTHON_CMD, maxSteps: DEFAULT_MAX_STEPS, pilot, iterations: total, enginePin: config.enginePin },
      startedAt: new Date(started).toISOString(),
      env: opts.provenance.env,
      git: { commit: git.commit, branch: git.branch, dirty: git.dirty, diffHash: git.diffHash },
      engineGit: { commit: engineGit.commit, branch: engineGit.branch, dirty: engineGit.dirty, diffHash: engineGit.diffHash },
      diffFile: git.diff !== null ? `diffs/${git.diffHash}.patch` : null,
      configHash: loaded.hash,
      pilot,
      status: 'running',
      iterations: total,
      iterationsDone: 0,
      models: {},
      initialModel: initialRecord,
      trainingGames: TRAINING_GAMES_NOTE,
      maxSteps: DEFAULT_MAX_STEPS,
    };
  } else {
    run!.status = 'running';
    delete run!.error;
    delete run!.failedIteration;
    delete run!.endedAt;
    run!.iterationsDone = metrics.length;
    run!.resumes = [...(run!.resumes ?? []), { at: new Date(started).toISOString(), argv: [...opts.argv], command: opts.commandLine, iterationsDone: metrics.length, git: { commit: git.commit, dirty: git.dirty, diffHash: git.diffHash }, engineCommit: engineGit.commit }];
    if (git.diff !== null && git.diffHash !== null) {
      mkdirSync(join(outDir, 'diffs'), { recursive: true });
      writeFileSync(join(outDir, 'diffs', `${git.diffHash}.patch`), git.diff);
    }
  }
  const save = (): void => writeAtomic(runJsonPath, `${JSON.stringify(run, null, 2)}\n`);
  save();

  // ---- MLflow, live: the run is created when the first iteration starts (its id goes into run.json at once, so a resume continues it), every metrics line and every selection result is sent as it is
  // written, the artifacts and the end of the run last. One failure switches MLflow off for the rest of the invocation (the loop is never slowed by a server that is down) and the data is kept in
  // mlflow-pending.json; nothing here ever throws.
  const mlflowOn = opts.mlflow ?? config.mlflow;
  const client = mlflowOn ? (deps.mlflowClient === undefined ? new MlflowClient(DEFAULT_MLFLOW_URI) : deps.mlflowClient) : null;
  const redact = deps.redact ?? (<T>(v: T): T => v);
  let mlflowRunId: string | undefined = client === null ? undefined : run.mlflowRunId;
  let mlflowDown: string | undefined;
  const mlflowParams = (): Record<string, string> => {
    const params: Record<string, string> = {};
    for (const [k, v] of Object.entries(redact({ ...(config as unknown as Obj), configHash: run.configHash, pilot, runDir: outDir, workers }))) params[k] = (typeof v === 'string' ? v : (JSON.stringify(v) ?? String(v))).slice(0, 6000);
    return params;
  };
  const series = (prefix: string, line: Obj): MlflowMetric[] => {
    const flat = new Map<string, number>();
    for (const [key, value] of Object.entries(line)) if (key !== 'iteration' && key !== 'schema') flattenNumbers(`${prefix}.${key}`, value, flat);
    return [...flat].map(([key, value]) => ({ key: key.replace(/[^A-Za-z0-9_\-./]/g, '_'), value, step: line['iteration'] as number }));
  };
  const history = (): MlflowMetric[] => [...metrics.flatMap((m) => series('ppo', m)), ...selections.flatMap((s) => series('selection', s))];
  const markDown = (e: unknown): void => {
    mlflowDown ??= e instanceof Error ? e.message : String(e);
    process.stderr.write(`warning: MLflow logging failed (${mlflowDown}); the data is kept in ${join(outDir, 'mlflow-pending.json')}\n`);
  };
  /** Creates the MLflow run when there is none yet, with the parameters and the history so far; true when it was created just now. */
  const mlflowEnsure = async (): Promise<boolean> => {
    if (client === null || mlflowDown !== undefined || mlflowRunId !== undefined) return false;
    try {
      const experiment = await client.getOrCreateExperiment(MLFLOW_EXPERIMENT);
      const tags = { 'git.commit': run.git.commit ?? 'unknown', 'git.dirty': String(run.git.dirty), 'engine.commit': run.engineGit.commit ?? 'unknown', host: run.env.hostname, stage: 'R6', pilot: String(pilot) };
      mlflowRunId = await client.createRun(experiment, run.id, tags, Date.parse(run.startedAt));
      run.mlflowRunId = mlflowRunId;
      save();
      await client.logBatch(mlflowRunId, { params: mlflowParams(), metrics: history() });
      return true;
    } catch (e) {
      markDown(e);
      return false;
    }
  };
  /** Sends what was just written (the history sent at creation already holds it when the run was created now). */
  const mlflowLog = async (fresh: MlflowMetric[]): Promise<void> => {
    if (client === null || mlflowDown !== undefined) return;
    if (await mlflowEnsure()) return;
    if (mlflowRunId === undefined || mlflowDown !== undefined) return;
    try {
      await client.logBatch(mlflowRunId, { metrics: fresh });
    } catch (e) {
      markDown(e);
    }
  };
  const mlflowEnd = async (): Promise<void> => {
    if (client === null) return;
    try {
      if (mlflowDown === undefined && mlflowRunId !== undefined && run.status !== 'running') {
        for (const name of ['run.json', 'config.json', 'metrics.jsonl', 'selection.jsonl']) {
          const p = join(outDir, name);
          if (!existsSync(p)) continue;
          const data = name === 'run.json' ? Buffer.from(`${JSON.stringify(redact(JSON.parse(readFileSync(p, 'utf8'))), null, 2)}\n`) : readFileSync(p);
          await client.uploadArtifact(mlflowRunId, name, data);
        }
        await client.finish(mlflowRunId, run.status === 'failed' ? 'FAILED' : 'FINISHED');
      }
    } catch (e) {
      markDown(e);
    }
    if (mlflowDown !== undefined) {
      try {
        writeFileSync(join(outDir, 'mlflow-pending.json'), `${JSON.stringify({ error: mlflowDown, failedAt: new Date().toISOString(), params: mlflowParams(), metrics: history() }, null, 2)}\n`);
      } catch {
        /* reported on stderr above */
      }
    }
  };

  const train: TrainFn = deps.train ?? subprocessTrainer(opts.pythonCmd ?? DEFAULT_PYTHON_CMD, opts.pythonCwd ?? join(REPO_ROOT, 'python'), opts.env ?? {}, defaultTrainerLog(outDir));
  const selectionDue = (k: number): boolean => !pilot && k % config.selectEvery === 0;
  let ran = 0;
  let current: number | null = null;

  const markFailed = (e: unknown): PpoTrainFailure => {
    const exitCode: 1 | 2 = e instanceof TrainerError ? (e.exitCode === 2 ? 2 : 1) : e instanceof RolloutRefusal || e instanceof SelectionRefusal ? 2 : 1;
    const where = current === null ? '' : ` in iteration ${current}`;
    const message = e instanceof TrainerError ? `the trainer failed${where}: ${e.message}` : `${e instanceof Error ? e.message : String(e)}${where === '' ? '' : ` (${where.slice(1)})`}`;
    run.status = 'failed';
    run.error = message;
    if (current !== null) run.failedIteration = current;
    run.endedAt = new Date(now()).toISOString();
    save();
    return new PpoTrainFailure(message, exitCode);
  };

  const evaluateAndAppend = async (k: number): Promise<void> => {
    current = k;
    const r = await evaluate({ run: outDir, iteration: k, workers });
    const line = { iteration: r.iteration, modelSha256: r.modelSha256, games: r.games, wins: r.wins, losses: r.losses, draws: r.draws, capped: r.capped, winRate: r.winRate };
    appendFileSync(selectionPath, `${JSON.stringify(line)}\n`);
    selections.push(line);
    ran++;
    await mlflowLog(series('selection', line));
    log(`selection ${k}: win rate ${r.winRate.toFixed(3)} (${r.wins}/${r.games})`);
  };

  try {
    // ---- iteration 0: the initial model, built by the trainer's --init before iteration 1
    if (metrics.length === 0) {
      const have = [modelPath(0), statePath(0)].map((p) => existsSync(p));
      if (have[0] && have[1] && run.models['0'] === undefined) run.models['0'] = fileSha(modelPath(0));
      if (!(have[0] && have[1])) {
        for (const p of [modelPath(0), statePath(0)]) rmSync(p, { force: true });
        if (opts.resume === true) checkInitial();
        current = 0;
        await train({ kind: 'init', init: initialPath !== undefined ? `init:model:${initialPath}` : 'init:scratch', config: hyperPath, outModel: modelPath(0), outState: statePath(0) });
        run.models['0'] = fileSha(modelPath(0));
        ran++;
      }
      save();
      current = null;
    }

    // ---- an evaluation owed by an earlier invocation (killed or failed between a metrics line and its evaluation)
    for (let k = 1; k <= metrics.length; k++) {
      if (selectionDue(k) && !selections.some((s) => s['iteration'] === k)) {
        await evaluateAndAppend(k);
      }
    }

    // ---- the iterations
    for (let k = metrics.length + 1; k <= limit; k++) {
      current = k;
      await mlflowEnsure();
      const t0 = now();
      const loadStart = loadavg();
      const rolloutDir = join(outDir, 'rollouts', `iter-${k}`);
      const work = join(outDir, 'work');
      const metricsOut = join(work, `iter-${k}.metrics.json`);
      // a half-finished iteration (no metrics line) is redone from its start: its leftovers go
      for (const p of [rolloutDir, modelPath(k), statePath(k), metricsOut]) rmSync(p, { recursive: true, force: true });
      mkdirSync(work, { recursive: true });

      const r0 = now();
      await rollout(iterationRolloutOptions(config, { pilot, iteration: k, modelPath: modelPath(k - 1), outDir: rolloutDir, workers, engineCommit: engineGit.commit! }));
      const r1 = now();
      await train({ kind: 'update', iteration: k, rollout: rolloutDir, stateIn: statePath(k - 1), config: hyperPath, outModel: modelPath(k), outState: statePath(k), metricsOut });
      const r2 = now();

      let trainerMetrics: Obj;
      try {
        trainerMetrics = JSON.parse(readFileSync(metricsOut, 'utf8')) as Obj;
      } catch (e) {
        throw new Error(`the trainer's metrics ${metricsOut} cannot be read: ${(e as Error).message}`);
      }
      if (typeof trainerMetrics !== 'object' || trainerMetrics === null || Array.isArray(trainerMetrics)) throw new Error(`the trainer's metrics ${metricsOut} are not an object`);
      const modelSha256 = fileSha(modelPath(k));
      if (trainerMetrics['modelSha256Out'] !== undefined && trainerMetrics['modelSha256Out'] !== modelSha256) {
        throw new Error(`the trainer's metrics say the model of iteration ${k} has sha256 ${String(trainerMetrics['modelSha256Out'])}, the file has ${modelSha256}`);
      }
      const stateSha256 = fileSha(statePath(k));
      if (!(opts.keepRollouts ?? config.keepRollouts)) rmSync(rolloutDir, { recursive: true, force: true });
      rmSync(metricsOut, { force: true });
      try {
        rmdirSync(work);
      } catch {
        /* not empty or gone: harmless */
      }
      const loadEnd = loadavg();
      const t1 = now();
      // the metrics line is written LAST: it is what makes the iteration finished
      const line = { ...trainerMetrics, iteration: k, modelSha256, stateSha256, rolloutMs: r1 - r0, trainMs: r2 - r1, iterationMs: t1 - t0, loadavgStart: loadStart, loadavgEnd: loadEnd, pilot };
      appendFileSync(metricsPath, `${JSON.stringify(line)}\n`);
      metrics.push(line);
      run.models[String(k)] = modelSha256;
      run.iterationsDone = k;
      save();
      ran++;
      await mlflowLog(series('ppo', line));
      log(`iteration ${k}/${total}: ${((t1 - t0) / 1000).toFixed(1)} s (rollout ${((r1 - r0) / 1000).toFixed(1)} s, update ${((r2 - r1) / 1000).toFixed(1)} s)`);

      if (selectionDue(k)) await evaluateAndAppend(k);
    }
    current = null;
    if (metrics.length === total) {
      run.status = 'finished';
      run.endedAt = new Date(now()).toISOString();
    }
    save();
  } catch (e) {
    const failure = markFailed(e);
    await mlflowEnd();
    throw failure;
  }

  await mlflowEnd();
  return { status: run.status === 'finished' ? 'finished' : 'running', iterationsDone: metrics.length, runDir: outDir, ...(mlflowRunId !== undefined ? { mlflowRunId } : {}) };
}
