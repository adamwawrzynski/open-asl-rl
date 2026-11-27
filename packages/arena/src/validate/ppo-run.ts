import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { loadavg as osLoadavg } from 'node:os';
import { join, resolve } from 'node:path';
import type { GauntletTask } from '../gauntlet';
import { fingerprintOf, taskKey } from '../play';
import { runTasks as poolRunTasks } from '../pool';
import { PpoTrainRefusal, loadPpoConfig, type PpoConfig } from '../ppo/config';
import { DEFAULT_MAX_STEPS } from '../ppo/episode';
import { assertFullRunDir } from '../ppo/pilot';
import { CHOSEN_FILE, type Chosen } from '../ppo/select';
import { toRunRef, writeManifest, type RunManifest } from '../provenance';
import { forEachRecord, gameFiles } from '../record';
import { writeAtomic } from '../tune/run';
import { encodeVariant } from '../variant';
import { PPO_R1_SPEC, PPO_REFERENCE_SPEC, buildPpoAcceptPlan, formatPpoAcceptPlan, type PpoCellId, type PpoPlan } from './ppo-plan';
import { renderPpoReport } from './ppo-report';
import { PPO_RESAMPLES, PPO_THRESHOLDS, decidePpo, type CriterionStatus, type PpoDecision, type PpoEvidence } from './ppo-verdicts';
import type { SearchGame } from './search-verdicts';
import { wilson } from './value-report';

/**
 * The run of the acceptance of a PPO checkpoint (`arena validate --mode ppo`, PPO-007): reads `chosen.json` and the run directory it names, checks that everything lines up, plays the games of the plan
 * that have no record yet through the arena's worker pool (full records with the provenance of this run) into `--out`, and writes `validation.json` and `validation.md` there. Once per cell: the
 * verdict is recorded in `<out>/validation.json` and the cell's run directory gets `acceptance.json` (config hash, prefix, the sha256 of the choice, the `--out`) before the first game; another
 * `--out` or another choice for the same run is refused. The same `--out` may be run again only while its verdict is open: PA1 `insufficient` (a game of cell A without a record) or another cell
 * incomplete; the rerun plays the games without a record on the SAME seeds (no cluster is ever added) and a decided PA1 is carried over unchanged. Every refusal is a `PpoValidationRefusal`, raised
 * before any game is played or anything is written.
 */

export class PpoValidationRefusal extends Error {}

const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const refuse = (m: string): never => {
  throw new PpoValidationRefusal(m);
};

function readJsonIfExists(path: string): Record<string, unknown> | null {
  if (!existsSync(path)) return null;
  try {
    const v = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    return isObj(v) ? v : null;
  } catch {
    return refuse(`${path} is not readable JSON`);
  }
}

/** What the acceptance takes from `chosen.json` and the run directory it names, all checked. */
export interface PpoAcceptance {
  chosenFile: string;
  /** sha256 of the `chosen.json` bytes. */
  chosenSha256: string;
  chosen: Chosen;
  runDir: string;
  run: Record<string, unknown>;
  config: PpoConfig;
  configHash: string;
  modelPath: string;
  modelSha256: string;
  /** The learner's spec: the `imit` bot of the model, as the selection plays it. */
  learnerSpec: string;
  /** `seedPrefixes.accept` of the run's frozen configuration. */
  prefix: string;
}

/**
 * Reads `chosen.json` and checks it against the run directory (PPO-006, PPO-007): the run is a full run (`assertFullRunDir`) that has FINISHED; the config hash of `chosen.json`, of `run.json` and of
 * the run's own `config.json` are one; the cell named is the configuration's; the chosen model is `models/iter-<k>.json` of that run and the sha256 of the FILE is the one `chosen.json`, `run.json`
 * and the run's `selection.jsonl` line of iteration k record.
 */
export function loadPpoAcceptance(chosenPath: string): PpoAcceptance {
  const chosenFile = resolve(chosenPath);
  if (!existsSync(chosenFile)) refuse(`${chosenFile} does not exist: no checkpoint is chosen for the cell (arena ppo-select names it before any acceptance game)`);
  const bytes = readFileSync(chosenFile);
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString('utf8'));
  } catch (e) {
    return refuse(`${chosenFile} is not JSON: ${(e as Error).message}`);
  }
  if (!isObj(raw) || raw['schema'] !== 1) return refuse(`${chosenFile} is not a choice of arena ppo-select: schema must be 1, got ${JSON.stringify(isObj(raw) ? (raw['schema'] ?? null) : null)}`);
  const c = raw as unknown as Chosen;
  if (typeof c.runDir !== 'string' || typeof c.modelPath !== 'string' || typeof c.modelSha256 !== 'string' || typeof c.configHash !== 'string' || !Number.isSafeInteger(c.iteration) || !isObj(c.cell)) {
    refuse(`${chosenFile} is not a choice of arena ppo-select: runDir, iteration, modelPath, modelSha256, configHash and cell are required`);
  }
  const runDir = resolve(c.runDir);
  let run: Record<string, unknown>;
  try {
    run = assertFullRunDir(runDir);
  } catch (e) {
    return refuse((e as Error).message);
  }
  if (run['status'] !== 'finished') refuse(`${runDir} is not a finished run (run.json says status ${JSON.stringify(run['status'] ?? null)}): a run that was killed stays "running", and only a finished run is accepted`);
  const recorded = join(runDir, CHOSEN_FILE);
  if (!existsSync(recorded)) refuse(`no checkpoint is recorded in the run directory ${runDir} (${recorded} is missing): the chosen arm and checkpoint are named there by arena ppo-select before any acceptance game (PPO-007)`);
  if (!readFileSync(recorded).equals(bytes)) refuse(`${chosenFile} is not byte-identical to the choice recorded in the run directory (${recorded}): only the recorded choice is accepted`);
  let loaded: ReturnType<typeof loadPpoConfig>;
  try {
    loaded = loadPpoConfig(join(runDir, 'config.json'));
  } catch (e) {
    return refuse((e as Error).message);
  }
  if (run['configHash'] !== loaded.hash) refuse(`${join(runDir, 'config.json')} hashes to ${loaded.hash}, run.json records the config hash ${String(run['configHash'])}: it is not the frozen configuration of the run`);
  if (c.configHash !== loaded.hash) refuse(`${chosenFile} names the config hash ${c.configHash}, the run ${runDir} has ${loaded.hash}: the choice is not of this run`);
  const { config } = loaded;
  for (const k of ['scenarioId', 'side', 'opponent'] as const) {
    if (c.cell[k] !== config[k]) refuse(`${chosenFile} names ${k} ${JSON.stringify(c.cell[k])}, the run's configuration says ${JSON.stringify(config[k])}`);
  }
  const modelPath = join(runDir, 'models', `iter-${c.iteration}.json`);
  if (resolve(c.modelPath) !== modelPath) refuse(`${chosenFile} names the model ${c.modelPath}, not ${modelPath} (iteration ${c.iteration} of the run)`);
  if (!existsSync(modelPath)) refuse(`the chosen model ${modelPath} does not exist`);
  const actual = sha256(readFileSync(modelPath));
  if (actual !== c.modelSha256) refuse(`the chosen model ${modelPath} has sha256 ${actual}, ${chosenFile} says ${c.modelSha256}: the model file is not the one chosen`);
  const models = isObj(run['models']) ? run['models'] : {};
  if (models[String(c.iteration)] !== actual) refuse(`the chosen model ${modelPath} has sha256 ${actual}, run.json records ${String(models[String(c.iteration)] ?? 'nothing')} for iteration ${c.iteration}`);
  const selPath = join(runDir, 'selection.jsonl');
  const line = existsSync(selPath)
    ? readFileSync(selPath, 'utf8')
        .split('\n')
        .filter((l) => l.trim().length > 0)
        .map((l) => JSON.parse(l) as Record<string, unknown>)
        .find((l) => l['iteration'] === c.iteration)
    : undefined;
  if (line === undefined) refuse(`${selPath} has no selection line for iteration ${c.iteration}: the chosen checkpoint was never evaluated by the selection`);
  if (line!['modelSha256'] !== actual) refuse(`the chosen model ${modelPath} has sha256 ${actual}, its selection line in ${selPath} says ${String(line!['modelSha256'])}`);
  return {
    chosenFile,
    chosenSha256: sha256(bytes),
    chosen: c,
    runDir,
    run,
    config,
    configHash: loaded.hash,
    modelPath,
    modelSha256: actual,
    learnerSpec: encodeVariant('imit', { model: modelPath }),
    prefix: config.seedPrefixes.accept,
  };
}

function checkEngine(engine: { commit: string | null; dirty: boolean }, pin: string): void {
  if (engine.commit === null) refuse('the commit of the engine checkout cannot be read: the acceptance runs on the pinned engine of the run');
  const same = engine.commit === pin || (pin.length >= 7 && engine.commit!.startsWith(pin));
  if (!same) refuse(`the engine is at ${engine.commit}, the run's configuration is pinned to ${pin}: the acceptance runs on the engine the checkpoint was trained and selected on`);
  if (engine.dirty) refuse(`the engine working tree is dirty (it must be the pinned commit ${engine.commit} itself)`);
}

export interface PpoValidateOptions {
  chosenPath: string;
  outDir: string;
  /** Default: `workers` of the run's configuration. */
  workers?: number;
  /** Bootstrap resamples; default 10000 (PPO-007). Test hook. */
  resamples?: number;
  /** TEST HOOK (not on the command line): play only these cells (the smoke skips the slow mcts2 cells); the verdict is then insufficient. */
  onlyCells?: readonly PpoCellId[];
}

export interface PpoValidateDeps {
  /** The pool entry; tests inject a stand-in. Default: the real `runTasks`. */
  runTasks?: typeof poolRunTasks;
  manifest: RunManifest;
  diff?: string | null;
  engine: { commit: string | null; dirty: boolean };
  /** The fingerprint of a bot spec. Default: the arena's (resolves the variant, loads the model). */
  fingerprint?: (spec: string) => string;
  loadavg?: () => number[];
  now?: () => Date;
  log?: (message: string) => void;
}

export interface PpoPrepared {
  acceptance: PpoAcceptance;
  plan: PpoPlan;
  fingerprints: Record<string, string>;
  workers: number;
  previous: (Partial<RunManifest> & { previousRuns?: unknown[] }) | null;
  /** `<out>/validation.json` of an earlier invocation (an open verdict), or null. */
  storedVerdict: Record<string, unknown> | null;
  /** The plan text (`--plan-only`). */
  planText: string;
}

const MARKER = 'acceptance.json';

/**
 * Every check of the acceptance, without writing or playing anything: the choice and the run (`loadPpoAcceptance`), the engine, the seed prefix (through the plan), the output directory (another
 * mode, another choice, another prefix, another engine; a verdict that is decided and complete) and the cell's marker in the run directory (an acceptance of the run in another `--out` or of
 * another choice). Returns the plan of this invocation and the stored verdict, if any (its decided PA1 must survive the rerun).
 */
export function preparePpoValidation(opts: PpoValidateOptions, deps: Pick<PpoValidateDeps, 'engine' | 'fingerprint'>): PpoPrepared {
  try {
    const acceptance = loadPpoAcceptance(opts.chosenPath);
    const { config } = acceptance;
    checkEngine(deps.engine, config.enginePin);
    const outDir = resolve(opts.outDir);
    const verdict = readJsonIfExists(join(outDir, 'validation.json'));
    const previous = readJsonIfExists(join(outDir, 'run.json')) as (Partial<RunManifest> & { previousRuns?: unknown[] }) | null;
    const params = (previous?.params ?? {}) as { mode?: unknown; chosenSha256?: unknown; seedPrefix?: unknown; maxSteps?: unknown };
    if (verdict !== null && verdict['mode'] !== 'ppo') refuse(`${outDir} holds the result of another validation (${String(verdict['mode'])}, validation.json): use a new --out`);
    if (previous !== null && params.mode !== 'ppo') refuse(`${outDir} holds the run of another kind of command (mode ${JSON.stringify(params.mode ?? null)}): use a new --out`);
    const earlierChosen = isObj(verdict?.['chosen']) ? (verdict['chosen'] as Record<string, unknown>)['sha256'] : params.chosenSha256;
    if (earlierChosen !== undefined && earlierChosen !== acceptance.chosenSha256) {
      refuse(`${outDir} holds the acceptance of another chosen.json (sha256 ${String(earlierChosen)}, this one is ${acceptance.chosenSha256}): a different checkpoint is never accepted in the same --out`);
    }
    const earlierPrefix = isObj(verdict?.['config']) ? (verdict['config'] as Record<string, unknown>)['seedPrefix'] : params.seedPrefix;
    if (earlierPrefix !== undefined && earlierPrefix !== acceptance.prefix) refuse(`${outDir} was played on the seed prefix ${String(earlierPrefix)}, not ${acceptance.prefix}: use a new --out`);
    const earlierEngine = previous?.engineGit?.commit ?? null;
    if (earlierEngine !== null && earlierEngine !== deps.engine.commit) refuse(`${outDir} holds games played with another engine commit (${earlierEngine}, now ${String(deps.engine.commit)})`);

    if (verdict !== null) {
      const decision = isObj(verdict['decision']) ? verdict['decision'] : {};
      const complete = isObj(decision['completeness']) && decision['completeness']['complete'] === true;
      if (verdict['outcome'] !== 'insufficient' && complete) {
        refuse(`a verdict (${String(verdict['outcome'])}) already exists for this cell (config hash ${acceptance.configHash}, prefix ${acceptance.prefix}) in ${join(outDir, 'validation.json')} and every game has a record: the acceptance is run once per cell (PPO-007)`);
      }
    }

    const marker = readJsonIfExists(join(acceptance.runDir, MARKER));
    if (marker !== null && marker['prefix'] === acceptance.prefix && marker['out'] !== outDir) {
      refuse(`the run ${acceptance.runDir} (config hash ${acceptance.configHash}, prefix ${acceptance.prefix}) was already accepted in ${String(marker['out'])} (${join(acceptance.runDir, MARKER)}): the acceptance is run once per cell (PPO-007); rerun that --out if its verdict is open`);
    }
    if (marker !== null && marker['prefix'] === acceptance.prefix && marker['chosenSha256'] !== acceptance.chosenSha256) {
      refuse(`the run ${acceptance.runDir} was already accepted with another choice (chosen.json sha256 ${String(marker['chosenSha256'])}, this one is ${acceptance.chosenSha256}; ${join(acceptance.runDir, MARKER)}): a different checkpoint is never accepted (PPO-007)`);
    }

    let plan: PpoPlan;
    try {
      plan = buildPpoAcceptPlan({ prefix: acceptance.prefix, scenarioId: config.scenarioId, side: config.side, learnerSpec: acceptance.learnerSpec, acceptGames: config.acceptGames, ...(opts.onlyCells !== undefined ? { onlyCells: opts.onlyCells } : {}) });
    } catch (e) {
      return refuse((e as Error).message);
    }
    const fingerprint = deps.fingerprint ?? ((spec: string) => fingerprintOf(spec, undefined));
    const fingerprints: Record<string, string> = {};
    for (const t of plan.games) for (const spec of Object.values(t.bots)) fingerprints[spec] ??= fingerprint(spec);
    if (fingerprints[acceptance.learnerSpec] === fingerprints[PPO_REFERENCE_SPEC]) refuse(`the learner ${acceptance.learnerSpec} resolves to the default heuristic2 (the engine does not use the model)`);
    const workers = opts.workers ?? config.workers;
    return { acceptance, plan, fingerprints, workers, previous, storedVerdict: verdict, planText: formatPpoAcceptPlan(plan, fingerprints, workers) };
  } catch (e) {
    if (e instanceof PpoValidationRefusal) throw e;
    if (e instanceof PpoTrainRefusal) throw new PpoValidationRefusal(e.message);
    throw new PpoValidationRefusal(e instanceof Error ? e.message : String(e));
  }
}

export interface PpoCellRow {
  id: PpoCellId;
  label: string;
  role: 'learner' | 'reference';
  learner: string;
  opponent: string;
  games: number;
  wins: number;
  losses: number;
  draws: number;
  capped: number;
  failed: number;
  winRate: number;
  ciLo: number;
  ciHi: number;
  clusters: number;
  wilsonLo: number;
  wilsonHi: number;
  /** Swallowed errors plus fall-backs of the learner's seat over the cell's games (`searchStats` of the records; 0 for a reference cell). */
  swallowedErrors: number;
}

export interface PpoFailure {
  cell: PpoCellId;
  seed: string;
  mirror: boolean;
  reason: string;
  error: string;
}

export interface PpoValidationFile {
  version: 1;
  mode: 'ppo';
  run: RunManifest & { previousRuns?: unknown[] };
  engine: { commit: string | null; pin: string };
  chosen: { file: string; sha256: string; runDir: string; arm: string; iteration: number; modelPath: string; modelSha256: string; configHash: string; selection: unknown; learningSignal: unknown };
  /** The provenance of the training run of the checkpoint. */
  trainingRun: { id: unknown; command: unknown; startedAt: unknown; endedAt: unknown; status: unknown; git: unknown; engineGit: unknown; configHash: string };
  config: {
    scenarioId: string;
    side: string;
    trainingOpponent: string;
    /** The fixed opponent of cell A (PA1), R1 `heuristic`; the training opponent is recorded next to it and may differ (reported, never refused). */
    cellAOpponent: string;
    seedPrefix: string;
    acceptGames: number;
    clusters: number;
    seeds: string[];
    maxSteps: number;
    record: 'trajectory';
    workers: number;
    resamples: number;
    bootstrapSeed: string;
    thresholds: typeof PPO_THRESHOLDS;
  };
  plan: { totalGames: number; cells: { id: PpoCellId; label: string; learner: string; opponent: string; games: number }[] };
  fingerprints: Record<string, string>;
  cells: PpoCellRow[];
  decision: PpoDecision;
  failures: PpoFailure[];
  loadAverage: { before: number[]; after: number[] };
  outcome: CriterionStatus;
  summary: string;
}

const round2 = (xs: readonly number[]): number[] => xs.map((x) => Math.round(x * 100) / 100);

/** Plays the games of the plan without a record and judges all of them (see the module comment). */
export async function runPpoValidation(opts: PpoValidateOptions, deps: PpoValidateDeps): Promise<PpoValidationFile> {
  const prep = preparePpoValidation(opts, deps);
  const { acceptance: acc, plan, fingerprints, workers, previous } = prep;
  const log = deps.log ?? (() => {});
  const run = deps.runTasks ?? poolRunTasks;
  const loadavg = deps.loadavg ?? (() => osLoadavg());
  const now = deps.now ?? (() => new Date());
  const outDir = resolve(opts.outDir);
  const resamples = opts.resamples ?? PPO_RESAMPLES;
  const bootstrapSeed = `${acc.prefix}|ppo`;

  // ---- provenance, then the cell's marker in the run directory: both before the first game
  mkdirSync(outDir, { recursive: true });
  const previousRuns = [...(previous?.previousRuns ?? []), ...(previous?.id !== undefined ? [{ id: previous.id, command: previous.command, startedAt: previous.startedAt, endedAt: previous.endedAt, git: previous.git, engineGit: previous.engineGit, params: previous.params }] : [])];
  const manifest: RunManifest & { previousRuns?: unknown[] } = {
    ...deps.manifest,
    params: {
      ...deps.manifest.params,
      mode: 'ppo',
      chosen: acc.chosenFile,
      chosenSha256: acc.chosenSha256,
      runDir: acc.runDir,
      configHash: acc.configHash,
      iteration: acc.chosen.iteration,
      modelSha256: acc.modelSha256,
      seedPrefix: acc.prefix,
      clusters: plan.clusters,
      maxSteps: DEFAULT_MAX_STEPS,
      record: 'trajectory',
      workers,
    },
    ...(previousRuns.length > 0 ? { previousRuns } : {}),
  };
  writeManifest(outDir, manifest, deps.diff ?? null);
  if (!existsSync(join(acc.runDir, MARKER))) {
    writeFileSync(join(acc.runDir, MARKER), `${JSON.stringify({ schema: 1, configHash: acc.configHash, prefix: acc.prefix, chosenSha256: acc.chosenSha256, iteration: acc.chosen.iteration, out: outDir, at: now().toISOString() }, null, 2)}\n`);
  }
  const loadBefore = round2(loadavg());

  // ---- what the records on disk hold, the play, again
  const keyOf = (t: GauntletTask | (typeof plan.games)[number]): string => taskKey(t, fingerprints);
  const wanted = new Set(plan.games.map(keyOf));
  const played = new Map<string, { winner: string | null; capped: boolean; silent: number }>();
  const learnerSide = acc.config.side;
  const readRecords = (): void => {
    for (const file of gameFiles(outDir)) {
      forEachRecord(join(outDir, file), (rec) => {
        if (!wanted.has(rec.key) || played.has(rec.key)) return;
        // the learner's seat: its swallowed errors and fall-backs (Heuristic 2 played those decisions, as PC6 / VC6 of the earlier validations count them)
        const seat = rec.searchStats?.[learnerSide as keyof typeof rec.searchStats];
        played.set(rec.key, { winner: rec.result?.winner ?? null, capped: rec.capped, silent: seat === undefined ? 0 : seat.swallowedErrors + seat.fallbacks });
      });
    }
  };
  readRecords();
  log(`ppo acceptance: ${wanted.size} games planned (${plan.clusters} clusters); ${[...wanted].filter((k) => played.has(k)).length} already played`);
  const result = await run([...plan.games], {
    workers,
    outDir,
    run: toRunRef(deps.manifest),
    record: 'trajectory',
    maxSteps: DEFAULT_MAX_STEPS,
    fingerprints,
    done: new Set([...wanted].filter((k) => played.has(k))),
    onProgress: (done, total) => {
      if (done === total || done % 50 === 0) log(`ppo acceptance: ${done} of ${total} games settled`);
    },
  });
  const failedNow = new Map(result.failed.map((f) => [f.key, f]));
  readRecords();

  // ---- outcomes (a game without a record is a non-win marked failed: insufficient)
  const side = acc.config.side;
  const gameOf = (t: (typeof plan.games)[number]): SearchGame => {
    const o = played.get(keyOf(t));
    return { scenario: t.scenarioId, seed: t.seed, mirror: t.mirror, win: o !== undefined && !o.capped && o.winner === side, capped: o?.capped === true, failed: o === undefined, coreSeconds: null };
  };
  const evidence = Object.fromEntries(plan.cells.map((c) => [c.id, plan.tasks[c.id].map(gameOf)])) as PpoEvidence;
  const silentOf = (id: PpoCellId): number => {
    const c = plan.cells.find((x) => x.id === id);
    if (c === undefined || c.role !== 'learner') return 0;
    return [...new Set(plan.tasks[id].map(keyOf))].reduce((s, k) => s + (played.get(k)?.silent ?? 0), 0);
  };
  const learnerSilentFallbacks = Object.fromEntries(plan.cells.map((c) => [c.id, silentOf(c.id)])) as Record<PpoCellId, number>;
  const decision = decidePpo(evidence, { seed: bootstrapSeed, resamples, learnerSilentFallbacks });
  const cells: PpoCellRow[] = plan.cells.map((c) => {
    const outs = plan.tasks[c.id].map((t) => played.get(keyOf(t)));
    const s = decision.cells[c.id];
    const [wilsonLo, wilsonHi] = wilson(s.wins, s.n);
    return {
      id: c.id,
      label: c.label,
      role: c.role,
      learner: c.learner,
      opponent: c.opponent,
      games: s.n,
      wins: s.wins,
      losses: outs.filter((o) => o !== undefined && !o.capped && o.winner !== null && o.winner !== side).length,
      draws: outs.filter((o) => o !== undefined && !o.capped && o.winner === null).length,
      capped: s.capped,
      failed: s.failed,
      winRate: s.rate,
      ciLo: s.lo,
      ciHi: s.hi,
      clusters: s.clusters,
      wilsonLo,
      wilsonHi,
      swallowedErrors: learnerSilentFallbacks[c.id],
    };
  });
  const failures: PpoFailure[] = [];
  for (const c of plan.cells) {
    for (const t of plan.tasks[c.id]) {
      const k = keyOf(t);
      if (played.has(k)) continue;
      const f = failedNow.get(k);
      failures.push({ cell: c.id, seed: t.seed, mirror: t.mirror, reason: f?.reason ?? 'error', error: f?.error ?? 'no record and no failure was reported' });
    }
  }
  if (failures.length > 0) log(`ppo acceptance: ${failures.length} game(s) without a record: the verdict is insufficient; rerun the same --out to play them (same seeds)`);

  const c = acc.chosen;
  const r = acc.run;
  const file: PpoValidationFile = {
    version: 1,
    mode: 'ppo',
    run: { ...manifest, endedAt: now().toISOString() },
    engine: { commit: deps.engine.commit, pin: acc.config.enginePin },
    chosen: { file: acc.chosenFile, sha256: acc.chosenSha256, runDir: acc.runDir, arm: String(c.arm), iteration: c.iteration, modelPath: acc.modelPath, modelSha256: acc.modelSha256, configHash: acc.configHash, selection: c.selection, learningSignal: c.learningSignal },
    trainingRun: { id: r['id'], command: r['command'], startedAt: r['startedAt'], endedAt: r['endedAt'] ?? null, status: r['status'], git: r['git'], engineGit: r['engineGit'], configHash: acc.configHash },
    config: {
      scenarioId: acc.config.scenarioId,
      side,
      trainingOpponent: acc.config.opponent,
      cellAOpponent: plan.cells.find((x) => x.id === 'A')?.opponent ?? PPO_R1_SPEC,
      seedPrefix: acc.prefix,
      acceptGames: plan.acceptGames,
      clusters: plan.clusters,
      seeds: plan.seeds,
      maxSteps: DEFAULT_MAX_STEPS,
      record: 'trajectory',
      workers,
      resamples,
      bootstrapSeed,
      thresholds: PPO_THRESHOLDS,
    },
    plan: { totalGames: plan.games.length, cells: plan.cells.map((x) => ({ id: x.id, label: x.label, learner: x.learner, opponent: x.opponent, games: x.games })) },
    fingerprints,
    cells,
    decision,
    failures,
    loadAverage: { before: loadBefore, after: round2(loadavg()) },
    outcome: decision.outcome,
    summary: decision.summary,
  };
  // a decided PA1 (cell A complete in the stored verdict) is final: the rerun completes other cells and must reproduce it exactly
  const stored = prep.storedVerdict;
  const storedPa1 = isObj(stored?.['decision']) ? (stored['decision'] as Record<string, unknown>)['pa1'] : undefined;
  if (isObj(storedPa1) && (storedPa1['status'] === 'pass' || storedPa1['status'] === 'fail')) {
    if (JSON.stringify(storedPa1) !== JSON.stringify(decision.pa1)) {
      throw new Error(`the rerun of ${outDir} would change the decided PA1 (stored ${JSON.stringify(storedPa1)}, now ${JSON.stringify(decision.pa1)}): a decided PA1 is final; nothing was written`);
    }
  }
  writeAtomic(join(outDir, 'validation.json'), `${JSON.stringify(file, null, 2)}\n`);
  writeManifest(outDir, { ...manifest, endedAt: file.run.endedAt }, null);
  writeFileSync(join(outDir, 'validation.md'), renderPpoReport(file));
  log(file.summary);
  return file;
}
