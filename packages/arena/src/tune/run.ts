import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_PARAMS2, mergeParams2, type Heuristic2Params } from '@asl/bots';
import type { MlflowClient, MlflowMetric, RunArtifact } from '../mlflow';
import { toRunRef, type RunManifest, type RunRef } from '../provenance';
import type { VariantOverrides } from '../variant';
import { CmaEs, type CmaState } from './cmaes';
import type { EvalConfig } from './config';
import type { CandidateResult, WinCount } from './evaluate';
import { TuneMlflow, paramText } from './log';
import { decode, encode, vectorHash, type SearchSpace } from './space';

/**
 * The tuning run (TUN-004, TUN-006): ask a population of CMA-ES, evaluate it, tell the objectives, and checkpoint, one
 * generation after another, in an output directory that holds
 *
 *   state.json     the CMA state after the generation, the next generation, the number of history lines it covers, the
 *                  run's identity (space, config, seed, ...) and the stop reason; written atomically
 *   history.jsonl  one line per candidate and generation (no timing: equal runs give equal bytes)
 *   best.json      the best candidate, derived from the history
 *   run.json       the provenance of the run
 *   gen-NNN/       the game records of a generation (written by the evaluator)
 *
 * Commit protocol of a generation: (1) append its lines to history.jsonl, (2) write state.json atomically with the
 * number of history lines it covers. A crash between the two leaves lines in the history that the state does not cover;
 * a resume cuts the history back to the state, so a generation is never duplicated and never lost. The CMA state that the
 * next generation starts from is the one written in step 2, and the evaluator may be asked again for the interrupted
 * generation (it skips the games whose records are on disk).
 */

/** The `ALL_IN` probe of the feasibility evaluation: the reckless end of the parameters, clamped to the space by `encode`. */
export const ALL_IN_PROBE: Readonly<Record<string, number>> = {
  wPathExposure: 0,
  pStopThreat: 1e9,
  pAllInTurns: 99,
  pManeuverSurplus: 99,
  wVetoRisk: 0,
  wLossRatio: 0,
};

export type ProbeName = 'default' | 'all-in';

/** One candidate of one generation, as a line of `history.jsonl`. */
export interface HistoryEntry {
  generation: number;
  /** Position in the generation's population. */
  index: number;
  /** Set for the two probes of generation 0. */
  probe?: ProbeName;
  /** The point of the unit cube that was evaluated (what the CMA update used). */
  x: number[];
  /** The decoded override vector (genes and fixed parameters). */
  params: VariantOverrides;
  hash: string;
  objective: number;
  perOpponent: Record<string, WinCount>;
  perScenario: Record<string, WinCount>;
  failed: number;
  diagnostics: { outcomeThrows: number; dispatchErrors: number };
  flagged: boolean;
}

/** `best.json`. */
export interface BestRecord {
  generation: number;
  index: number;
  objective: number;
  /** `paramsHash` of the merged vector (equal to `hash`). */
  paramsHash: string;
  hash: string;
  probe?: ProbeName;
  x: number[];
  /** The decoded overrides. */
  overrides: VariantOverrides;
  /** The merged vector (41 fields before FIX-007, 47 since) (`mergeParams2` of the overrides). */
  params: Heuristic2Params;
}

export interface GenerationStat {
  generation: number;
  best: number;
  mean: number;
  median: number;
  worst: number;
  sigma: number;
  games: number;
  failed: number;
  flagged: number;
  /** Training scenarios in which every candidate of the generation has the same wins (DEF-002); they stay in the objective. */
  flat: number;
  wallSeconds: number;
}

/** What a resumed run must have in common with the run it continues. */
interface Identity {
  space: unknown;
  config: unknown;
  seed: number;
  popSize: number;
  sigma0: number;
}

interface TuneState {
  version: 1;
  identity: Identity;
  engineCommit: string | null;
  /** The generation budget of the last invocation (information; the stop rules are evaluated with the current one). */
  generations: number;
  nextGeneration: number;
  historyLines: number;
  stopReason: string | null;
  stats: GenerationStat[];
  cma: CmaState;
}

// ---------------------------------------------------------------------------------------------------------------------
// Stopping rules (TUN-006)

export interface StopOptions {
  /** The generation budget. */
  generations: number;
  /** Generations the best objective is given to improve in. Default 8. */
  plateauWindow?: number;
  /** The improvement that counts. Default 0.01. */
  plateauMinGain?: number;
  /** The share of failed games above which the run stops. Default 0.05. */
  maxFailedShare?: number;
}

const PLATEAU_WINDOW = 8;
const PLATEAU_MIN_GAIN = 0.01;
const MAX_FAILED_SHARE = 0.05;
/** Slack for "improved by at least 0.01" (0.51 - 0.50 is not exactly 0.01 in floating point). */
const GAIN_TOLERANCE = 1e-12;

const gamesOf = (e: HistoryEntry): number => Object.values(e.perOpponent).reduce((s, w) => s + w.games, 0);

/**
 * Why a tuning run should stop after the generations in `history`, or null to go on. In this order: more than 5% of all
 * games so far failed; the best objective so far improved by less than 0.01 over the last 8 generations (it is judged
 * only once 9 generations exist: the best after the newest minus the best after the generation 8 earlier); the
 * generation budget is done. Pure: the same history gives the same answer, so a resumed run stops where an
 * uninterrupted one does.
 */
export function stopReason(history: readonly HistoryEntry[], opts: StopOptions): string | null {
  if (history.length === 0) return null;
  const window = opts.plateauWindow ?? PLATEAU_WINDOW;
  const minGain = opts.plateauMinGain ?? PLATEAU_MIN_GAIN;
  const maxShare = opts.maxFailedShare ?? MAX_FAILED_SHARE;

  let games = 0;
  let failed = 0;
  const bestOf = new Map<number, number>();
  for (const e of history) {
    games += gamesOf(e);
    failed += e.failed;
    bestOf.set(e.generation, Math.max(bestOf.get(e.generation) ?? -Infinity, e.objective));
  }
  if (games > 0 && failed / games > maxShare) {
    return `failed games: ${failed} of ${games} (${((100 * failed) / games).toFixed(1)}%) exceed ${100 * maxShare}%`;
  }

  const done = history[history.length - 1]!.generation + 1;
  const curve: number[] = []; // best objective after each generation
  for (let g = 0; g < done; g++) curve.push(Math.max(curve[g - 1] ?? -Infinity, bestOf.get(g) ?? -Infinity));
  if (done >= window + 1) {
    const gain = curve[done - 1]! - curve[done - 1 - window]!;
    if (gain < minGain - GAIN_TOLERANCE) {
      return `plateau: the best objective improved by ${gain.toFixed(4)} (less than ${minGain}) over the last ${window} generations`;
    }
  }
  if (done >= opts.generations) return `budget: ${done} generations done`;
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Files

/** The two file operations of an atomic write; tests replace them to make a write fail. */
export interface FileOps {
  writeFile(path: string, data: string | Uint8Array): void;
  rename(from: string, to: string): void;
}

const REAL_FILE_OPS: FileOps = { writeFile: (p, d) => writeFileSync(p, d), rename: renameSync };

/**
 * Writes `data` to a temporary sibling and renames it over `path`, so a failure at any point leaves the previous
 * complete file (or none) in place and never a half-written one. A failed write removes its temporary file.
 */
export function writeAtomic(path: string, data: string | Uint8Array, ops: FileOps = REAL_FILE_OPS): void {
  const tmp = `${path}.tmp-${process.pid}`;
  try {
    ops.writeFile(tmp, data);
    ops.rename(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

const genDirName = (g: number): string => `gen-${String(g).padStart(3, '0')}`;

/** Sorted-key JSON: equal values of any key order give one text. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

function readJson(path: string, what: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch (e) {
    throw new Error(`cannot read ${what} (${path}): ${(e as Error).message}`);
  }
}

function readState(path: string): TuneState {
  const s = readJson(path, 'state.json') as Partial<TuneState> | null;
  const ok =
    s !== null &&
    typeof s === 'object' &&
    s.version === 1 &&
    typeof s.identity === 'object' &&
    Number.isInteger(s.nextGeneration) &&
    Number.isInteger(s.historyLines) &&
    Array.isArray(s.stats) &&
    typeof s.cma === 'object';
  if (!ok) throw new Error(`state.json (${path}) is not a tuning state`);
  return s as TuneState;
}

/**
 * The history lines the state covers. Lines after them (a generation that was appended but not committed) and a torn last
 * line are cut off the file.
 */
function loadHistory(path: string, covered: number, ops: FileOps): HistoryEntry[] {
  const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const parts = text.split('\n');
  const complete = parts.slice(0, -1);
  if (complete.length < covered) throw new Error(`history.jsonl holds ${complete.length} complete lines, state.json covers ${covered}: the history is damaged`);
  const keep = complete.slice(0, covered);
  if (complete.length !== covered || parts[parts.length - 1] !== '') writeAtomic(path, keep.length > 0 ? `${keep.join('\n')}\n` : '', ops);
  return keep.map((l, i) => {
    try {
      return JSON.parse(l) as HistoryEntry;
    } catch {
      throw new Error(`history.jsonl line ${i + 1} is not JSON: the history is damaged`);
    }
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// The run

/** Evaluates one generation: the objective of every candidate, in order (`evaluateGeneration` with its config bound). */
export type Evaluator = (candidates: VariantOverrides[], generation: number, ctx: { outDir: string; run: RunRef }) => Promise<CandidateResult[]>;

export interface TuneOptions {
  space: SearchSpace;
  config: EvalConfig;
  /** The budget of generations (TUN-006). */
  generations: number;
  popSize: number;
  sigma0: number;
  seed: number;
  outDir: string;
  resume: boolean;
}

export interface TuneDeps {
  evaluate: Evaluator;
  /** Provenance of this invocation (git of both repositories, command, host); `params` get the run's options added. */
  manifest: RunManifest;
  /** The dirty diff of the tuner's repository, stored at `manifest.diffFile` when both are set. */
  diff?: string | null;
  /** A local MLflow server and the tags of the run; absent: no MLflow. */
  mlflow?: { client: MlflowClient; tags: Record<string, string> } | null;
  log?(message: string): void;
  /** Milliseconds; tests pass a counter. */
  clock?(): number;
  fileOps?: FileOps;
}

export interface TuneResult {
  /** Generations completed over the whole run (resumed ones included). */
  generationsDone: number;
  stopReason: string;
  best: BestRecord | null;
  /** The run had finished before this call (a resume that did nothing). */
  alreadyFinished: boolean;
}

/** `run.json`: the run manifest plus what the tuner adds. */
type TuneManifest = RunManifest & { engineCommit: string | null; stopReason: string | null; generationsDone: number; previousRuns?: unknown[] };

function serialiseConfig(cfg: EvalConfig): Record<string, unknown> {
  const { seedPrefix: _fn, ...rest } = cfg;
  return rest;
}

/** The first best entry: the highest objective, the earliest generation and index on ties. */
function bestOf(history: readonly HistoryEntry[]): BestRecord | null {
  let best: HistoryEntry | undefined;
  for (const e of history) if (best === undefined || e.objective > best.objective) best = e;
  if (best === undefined) return null;
  return {
    generation: best.generation,
    index: best.index,
    objective: best.objective,
    paramsHash: best.hash,
    hash: best.hash,
    ...(best.probe !== undefined ? { probe: best.probe } : {}),
    x: best.x,
    overrides: best.params,
    params: mergeParams2(best.params as Partial<Heuristic2Params>),
  };
}

/** The scenarios in which every candidate has the same wins; 0 for fewer than two candidates (nothing to compare). */
export function flatCells(entries: readonly Pick<HistoryEntry, 'perScenario'>[]): number {
  if (entries.length < 2) return 0;
  return Object.keys(entries[0]!.perScenario).filter((sc) => entries.every((e) => e.perScenario[sc]?.wins === entries[0]!.perScenario[sc]!.wins)).length;
}

function statOf(generation: number, entries: readonly HistoryEntry[], sigma: number, wallSeconds: number): GenerationStat {
  const objectives = entries.map((e) => e.objective).sort((a, b) => a - b);
  const n = objectives.length;
  const median = n % 2 === 1 ? objectives[(n - 1) / 2]! : (objectives[n / 2 - 1]! + objectives[n / 2]!) / 2;
  return {
    generation,
    best: objectives[n - 1]!,
    mean: objectives.reduce((s, v) => s + v, 0) / n,
    median,
    worst: objectives[0]!,
    sigma,
    games: entries.reduce((s, e) => s + gamesOf(e), 0),
    failed: entries.reduce((s, e) => s + e.failed, 0),
    flagged: entries.filter((e) => e.flagged).length,
    flat: flatCells(entries),
    wallSeconds,
  };
}

const metricsOf = (s: GenerationStat): MlflowMetric[] => [
  { key: 'best_objective', value: s.best, step: s.generation },
  { key: 'mean_objective', value: s.mean, step: s.generation },
  { key: 'median_objective', value: s.median, step: s.generation },
  { key: 'worst_objective', value: s.worst, step: s.generation },
  { key: 'sigma', value: s.sigma, step: s.generation },
  { key: 'games', value: s.games, step: s.generation },
  { key: 'failed_games', value: s.failed, step: s.generation },
  { key: 'flagged', value: s.flagged, step: s.generation },
  { key: 'wall_seconds', value: s.wallSeconds, step: s.generation },
];

/** The files uploaded to MLflow at the end of a run. */
function artifactsOf(outDir: string): RunArtifact[] {
  return ['best.json', 'history.jsonl'].filter((n) => existsSync(join(outDir, n))).map((n) => ({ path: n, data: readFileSync(join(outDir, n)) }));
}

function mlflowParams(o: TuneOptions): Record<string, string> {
  const c = o.config;
  return {
    default_vector: paramText(DEFAULT_PARAMS2),
    space: paramText(o.space),
    cma: paramText({ dim: o.space.genes.length, popSize: o.popSize, sigma0: o.sigma0, seed: o.seed, generations: o.generations }),
    scenarios: paramText(c.train),
    opponents: paramText(c.opponents),
    games_per_candidate: String(c.train.length * c.opponents.reduce((s, x) => s + x.gamesPerScenario, 0)),
    max_steps: String(c.maxSteps),
    workers: String(c.workers),
  };
}

/** Resume is refused unless this run is the one in `state`: a different space, config, seed or CMA option would change the populations. */
function checkIdentity(state: TuneState, now: Identity, engineCommit: string | null): void {
  const was = state.identity;
  const refuse = (what: string, a: unknown, b: unknown): never => {
    throw new Error(`cannot resume: the stored ${what} differs from the given one (stored ${canonical(a).slice(0, 120)}, given ${canonical(b).slice(0, 120)})`);
  };
  if (canonical(was.space) !== canonical(now.space)) refuse('search space', was.space, now.space);
  if (canonical(was.config) !== canonical(now.config)) refuse('evaluation config', was.config, now.config);
  if (was.seed !== now.seed) refuse('seed', was.seed, now.seed);
  if (was.popSize !== now.popSize) refuse('population size', was.popSize, now.popSize);
  if (was.sigma0 !== now.sigma0) refuse('sigma0', was.sigma0, now.sigma0);
  if (state.engineCommit !== null && engineCommit !== null && state.engineCommit !== engineCommit) {
    throw new Error(`cannot resume: the pinned engine commit differs (stored ${state.engineCommit}, given ${engineCommit}); the engine must stay frozen for a whole campaign`);
  }
}

export async function runTune(opts: TuneOptions, deps: TuneDeps): Promise<TuneResult> {
  const { space, config, outDir } = opts;
  const log = deps.log ?? (() => {});
  const clock = deps.clock ?? Date.now;
  const ops = deps.fileOps ?? REAL_FILE_OPS;
  const statePath = join(outDir, 'state.json');
  const historyPath = join(outDir, 'history.jsonl');
  const bestPath = join(outDir, 'best.json');
  const runPath = join(outDir, 'run.json');
  const dim = space.genes.length;
  const engineCommit = deps.manifest.engineGit.commit;
  const stopOpts: StopOptions = { generations: opts.generations };
  const identity: Identity = {
    space,
    config: { ...serialiseConfig(config), workers: undefined }, // the worker count does not change a result
    seed: opts.seed,
    popSize: opts.popSize,
    sigma0: opts.sigma0,
  };
  if (!Number.isInteger(opts.generations) || opts.generations < 1) throw new Error(`generations must be a positive integer, got ${opts.generations}`);
  if (!Number.isInteger(opts.popSize) || opts.popSize < 2) throw new Error(`the population needs at least 2 candidates (the default and the ALL_IN probe), got ${opts.popSize}`);

  const writeJson = (path: string, value: unknown): void => writeAtomic(path, `${JSON.stringify(value, null, 2)}\n`, ops);
  const writeState = (s: TuneState): void => writeAtomic(statePath, `${JSON.stringify(s)}\n`, ops);

  // ---- start or resume
  let es: CmaEs;
  let history: HistoryEntry[];
  let stats: GenerationStat[];
  let previousRuns: unknown[] = [];
  let previousMlflowRunId: string | undefined;
  if (opts.resume) {
    if (!existsSync(statePath)) throw new Error(`nothing to resume: ${statePath} does not exist`);
    const state = readState(statePath);
    checkIdentity(state, identity, engineCommit);
    history = loadHistory(historyPath, state.historyLines, ops);
    stats = state.stats;
    es = CmaEs.fromJSON(state.cma);
    const prev = existsSync(runPath) ? (readJson(runPath, 'run.json') as Partial<TuneManifest>) : {};
    previousMlflowRunId = prev.mlflowRunId;
    if (state.stopReason !== null) {
      // Finished. A kill can still have come after the final state write: complete what is derived from the history
      // (best.json), the reason and end time of run.json, and the MLflow run, so that a finished run is always complete.
      const best = bestOf(history);
      if (best !== null) writeJson(bestPath, best);
      let mlflowRunId = prev.mlflowRunId;
      if (deps.mlflow && (prev.endedAt === undefined || prev.mlflowRunId === undefined || existsSync(join(outDir, 'mlflow-pending.json')))) {
        const ml = new TuneMlflow({ client: deps.mlflow.client, tags: deps.mlflow.tags, outDir, warn: log });
        await ml.start(prev.id ?? deps.manifest.id, mlflowParams(opts), new Date(prev.startedAt ?? deps.manifest.startedAt), prev.mlflowRunId);
        if (prev.mlflowRunId === undefined) await ml.metrics(state.stats.flatMap(metricsOf));
        await ml.finish(artifactsOf(outDir), 'FINISHED');
        mlflowRunId = ml.runId ?? mlflowRunId;
      }
      const next = { ...prev, stopReason: state.stopReason, generationsDone: state.nextGeneration, endedAt: prev.endedAt ?? new Date().toISOString(), ...(mlflowRunId !== undefined ? { mlflowRunId } : {}) };
      if (canonical(next) !== canonical(prev)) writeJson(runPath, next);
      return { generationsDone: state.nextGeneration, stopReason: state.stopReason, best, alreadyFinished: true };
    }
    if (prev.id !== undefined) {
      const { previousRuns: older, ...head } = prev as TuneManifest;
      previousRuns = [...(older ?? []), { id: head.id, command: head.command, startedAt: head.startedAt, endedAt: head.endedAt, git: head.git, engineGit: head.engineGit }];
    }
    if (history.length > 0) writeJson(bestPath, bestOf(history)); // derived from the history: a crash may have left it one generation behind
    log(`resuming at generation ${es.generation()} (${history.length} candidates in the history)`);
  } else {
    if (existsSync(statePath) || existsSync(historyPath)) {
      throw new Error(`${outDir} already holds a tuning run: use --resume to continue it, or a new --out`);
    }
    mkdirSync(outDir, { recursive: true });
    es = new CmaEs({ dim, sigma0: opts.sigma0, popSize: opts.popSize, seed: opts.seed, x0: encode(space, {}) });
    history = [];
    stats = [];
    writeFileSync(historyPath, '');
    writeState({ version: 1, identity, engineCommit, generations: opts.generations, nextGeneration: 0, historyLines: 0, stopReason: null, stats, cma: es.toJSON() });
  }

  // ---- provenance
  const manifest: TuneManifest = {
    ...deps.manifest,
    params: {
      ...deps.manifest.params,
      space,
      config: serialiseConfig(config),
      dim,
      popSize: opts.popSize,
      sigma0: opts.sigma0,
      seed: opts.seed,
      generations: opts.generations,
      out: outDir,
      resume: opts.resume,
    },
    engineCommit,
    stopReason: null,
    generationsDone: es.generation(),
    ...(previousRuns.length > 0 ? { previousRuns } : {}),
  };
  if (deps.diff != null && manifest.diffFile !== null) {
    mkdirSync(join(outDir, 'diffs'), { recursive: true });
    writeAtomic(join(outDir, manifest.diffFile), deps.diff, ops);
  }
  writeJson(runPath, manifest);

  // ---- MLflow (never fatal)
  let ml: TuneMlflow | null = null;
  if (deps.mlflow) {
    ml = new TuneMlflow({ client: deps.mlflow.client, tags: deps.mlflow.tags, outDir, warn: log });
    await ml.start(manifest.id, mlflowParams(opts), new Date(manifest.startedAt), previousMlflowRunId);
    if (ml.runId !== undefined) {
      manifest.mlflowRunId = ml.runId;
      writeJson(runPath, manifest);
    }
    // A resumed run that has no MLflow run yet starts one and sends the generations it already has.
    if (opts.resume && previousMlflowRunId === undefined) await ml.metrics(stats.flatMap(metricsOf));
  }

  const run = toRunRef(deps.manifest);
  let reason: string | null = stopReason(history, stopOpts);
  try {
    while (reason === null) {
      const g = es.generation();
      const t0 = clock();
      let points = es.ask();
      const probes: Record<number, ProbeName> = {};
      if (g === 0) {
        // The default vector and the ALL_IN probe take the first two places; the CMA update uses the probes' points.
        const state = es.toJSON();
        state.pending![0] = encode(space, {});
        state.pending![1] = encode(space, ALL_IN_PROBE);
        es = CmaEs.fromJSON(state);
        points = state.pending!.map((p) => p.slice());
        probes[0] = 'default';
        probes[1] = 'all-in';
      }
      const params = points.map((x) => decode(space, x));
      const results = await deps.evaluate(params, g, { outDir: join(outDir, genDirName(g)), run });
      if (results.length !== params.length) throw new Error(`the evaluator returned ${results.length} results for ${params.length} candidates in generation ${g}`);
      const entries: HistoryEntry[] = results.map((r, i) => {
        const hash = vectorHash(params[i]!);
        if (r.hash !== hash) throw new Error(`the evaluator's result ${i} of generation ${g} is for ${r.hash}, expected ${hash}`);
        if (typeof r.objective !== 'number' || !Number.isFinite(r.objective)) throw new Error(`candidate ${i} of generation ${g} has objective ${String(r.objective)}`);
        return {
          generation: g,
          index: i,
          ...(probes[i] !== undefined ? { probe: probes[i] } : {}),
          x: points[i]!,
          params: params[i]!,
          hash,
          objective: r.objective,
          perOpponent: r.perOpponent,
          perScenario: r.perScenario,
          failed: r.failed,
          diagnostics: r.diagnostics,
          flagged: r.flagged,
        };
      });
      es.tell(entries.map((e) => e.objective)); // a flagged candidate's -1 is part of the update

      // Commit: history first, then the state that covers it.
      appendFileSync(historyPath, entries.map((e) => `${JSON.stringify(e)}\n`).join(''));
      history = [...history, ...entries];
      const stat = statOf(g, entries, es.sigma(), (clock() - t0) / 1000);
      stats = [...stats, stat];
      reason = stopReason(history, stopOpts);
      writeState({ version: 1, identity, engineCommit, generations: opts.generations, nextGeneration: es.generation(), historyLines: history.length, stopReason: reason, stats, cma: es.toJSON() });
      writeJson(bestPath, bestOf(history));
      log(`generation ${g}: best ${stat.best.toFixed(4)}, mean ${stat.mean.toFixed(4)}, failed ${stat.failed}/${stat.games}, flagged ${stat.flagged}, flat ${stat.flat}, sigma ${stat.sigma.toFixed(4)}, ${stat.wallSeconds.toFixed(1)} s`);
      if (ml) await ml.metrics(metricsOf(stat));
    }
  } catch (e) {
    if (ml) await ml.finish([], 'FAILED');
    throw e;
  }

  // ---- finish
  const state = readState(statePath);
  if (state.stopReason !== reason) writeState({ ...state, generations: opts.generations, stopReason: reason }); // the budget was already used up by an earlier invocation
  manifest.stopReason = reason;
  manifest.generationsDone = es.generation();
  manifest.endedAt = new Date().toISOString();
  if (ml) {
    await ml.finish(artifactsOf(outDir), 'FINISHED');
    if (ml.runId !== undefined) manifest.mlflowRunId = ml.runId;
  }
  writeJson(runPath, manifest);
  log(`stopped after ${es.generation()} generations: ${reason}`);
  return { generationsDone: es.generation(), stopReason: reason, best: bestOf(history), alreadyFinished: false };
}
