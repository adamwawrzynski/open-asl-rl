import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { loadavg as osLoadavg } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadValueModel, type SearchStats } from '@asl/bots';
import type { SideId } from '@asl/engine';
import type { GauntletTask } from '../gauntlet';
import { fingerprintOf, taskKey } from '../play';
import { runTasks as poolRunTasks } from '../pool';
import { toRunRef, writeManifest, type RunManifest } from '../provenance';
import { forEachRecord, gameFiles, type RecordMode } from '../record';
import { MIN_TIMEOUT_MS } from '../search/calibrateRun';
import { assertValuePhasePrefix, type ValuePhase } from '../seedPrefixes';
import { DIAGNOSTICS_FILE, readStoredDiagnostics, type Diag } from '../tune/evaluate';
import { writeAtomic } from '../tune/run';
import { readValueConfig } from '../value/trainRun';
import type { GamesCount } from './run';
import { SEARCH_SCENARIOS, searchCanaries, uniqueSorted } from './search-plan';
import { CANARY_SOURCE, type SearchConfig } from './search-run';
import { INSUFFICIENT_MESSAGE, armRow, type ArmRow, type SearchGame } from './search-verdicts';
import { MAX_WIN_RATE_DROP, NO_CONFIGURATION_MESSAGE, type ChoiceRow, candidateLabel, chooseConfiguration, valueGrid, type ArmSummary, type ChoiceResult, type ValueCandidate } from './value-choice';
import { VALUE_SEEDS, buildValuePlan, estimateValueCoreSeconds, type ValueArm, type ValueGroupId, type ValueSeeds } from './value-plan';
import { renderValueReport } from './value-report';
import { VALUE_THRESHOLDS, decideValue, type ValueDecision, type ValueEvidence } from './value-verdicts';

/**
 * The run of the value validation (`arena validate --mode value`): the SELECT phase (VEX-004) and the ACCEPT phase (VEX-005), each
 * played through the arena's worker pool into one output directory, resumable (a rerun of the same `--out` plays only the games
 * without a record), written as `validation.json` and a markdown report. The layout is that of R3's `arena validate --mode search`:
 *
 *   games-NNNN.jsonl.gz   the game records (written by the pool)
 *   run.json, diffs/      the provenance of the run (the earlier invocations stay in `previousRuns`)
 *   validation.json       the result of the phase
 *
 * The cost of a game is the record's `ms` (its wall time in its worker) / 1000. A game without a record (failed, crashed, timed
 * out) is a PLACEHOLDER outcome in its arm: a non-win without cost, so the games of every arm keep their keys and pair.
 */

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

/** `experiments/r4-value.json` as far as the validation needs it. */
export interface ValueExperimentConfig {
  file: string;
  lambdas: number[];
  validationModulo: number;
  /** As written in the file (relative to the RL repo root). */
  modelPath: string;
  /** The absolute path of the model: what the candidates' specs carry. */
  modelFile: string;
  modelHash: string;
  enginePin: string;
  /** The `chosen` key is in the file (whatever it holds). */
  chosenPresent: boolean;
  /** The chosen configuration when it is well-formed; the accept phase refuses a config where it is null. */
  chosen: ValueCandidate | null;
}

export interface LoadValueConfigOptions {
  /** The R3 config: its pin must equal the config's, its primary budget P gives the grid the chosen configuration must be in. */
  r3: SearchConfig;
  phase: ValuePhase;
  /** The RL repo root the model path is relative to. Default: this checkout. */
  repoRoot?: string;
  /** The engine as it is now: when given, it must be the pin, clean (as `checkValueEngine`). */
  engine?: { commit: string | null; dirty: boolean };
}

/** A refusal before any game is played or anything is written: the CLI reports it as a usage error (exit 2). */
export class ValueRefusal extends Error {}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** Refuses an engine that is not a clean commit or not the recorded pin (no override: VEX-001). */
export function checkValueEngine(engine: { commit: string | null; dirty: boolean }, pin: string): void {
  if (engine.commit === null) throw new Error('cannot read the engine commit: the value validation is run on a recorded engine commit');
  if (engine.commit !== pin) throw new Error(`the engine is at ${engine.commit}, the recorded pin is ${pin} (experiments/r4-value.json, equal to the pin of experiments/r3-search.json): every phase runs at one engine pin (VEX-001), so the engine must be at ${pin}`);
  if (engine.dirty) throw new Error(`the engine working tree is dirty (it must be the recorded commit ${engine.commit} itself)`);
}

/**
 * Reads and strictly validates `experiments/r4-value.json`: the model (`modelPath`, relative to the RL repo root) must exist and
 * load through the engine's `loadValueModel`, its hash must be `modelHash`, `enginePin` must equal the pin of the R3 config and,
 * when `engine` is given, be the running engine's clean commit. The accept phase needs `chosen` (`{ sims, opponentTurns }`, a member
 * of the grid of R3's primary budget); the select phase only records whether the key is there.
 */
export function loadValueConfig(path: string, o: LoadValueConfigOptions): ValueExperimentConfig {
  if (!existsSync(path)) throw new Error(`the experiment config ${path} does not exist`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(`the experiment config ${path} is not valid JSON: ${(e as Error).message}`);
  }
  if (!isObject(raw)) throw new Error(`the experiment config ${path} is not a JSON object`);
  const base = readValueConfig(path);
  const modelPath = raw['modelPath'];
  if (typeof modelPath !== 'string' || modelPath.length === 0) throw new Error(`the experiment config ${path} has no modelPath (the path of the committed model JSON, relative to the RL repo root)`);
  const modelFile = isAbsolute(modelPath) ? modelPath : resolve(o.repoRoot ?? REPO_ROOT, modelPath);
  if (!existsSync(modelFile)) throw new Error(`the model ${modelPath} named by ${path} does not exist (looked for ${modelFile})`);
  let model: ReturnType<typeof loadValueModel>;
  try {
    model = loadValueModel(JSON.parse(readFileSync(modelFile, 'utf8')));
  } catch (e) {
    throw new Error(`the model ${modelFile} cannot be loaded: ${(e as Error).message}`);
  }
  const modelHash = raw['modelHash'];
  if (typeof modelHash !== 'string' || modelHash.length === 0) throw new Error(`the experiment config ${path} has no modelHash`);
  if (model.hash !== modelHash) throw new Error(`the model ${modelFile} has hash ${model.hash}, the experiment config ${path} says modelHash ${modelHash}: the model is not the one the experiment was frozen with`);
  const pin = raw['enginePin'];
  if (typeof pin !== 'string' || pin.length === 0) throw new Error(`the experiment config ${path} has no enginePin`);
  if (pin !== o.r3.enginePin) throw new Error(`the enginePin ${pin} of ${path} is not the engine pin ${o.r3.enginePin} of ${o.r3.file}: the two experiments run at one engine pin (VEX-001, SEA-006)`);
  if (o.engine !== undefined) checkValueEngine(o.engine, pin);

  const chosenPresent = raw['chosen'] !== undefined;
  let chosen: ValueCandidate | null = null;
  const c = raw['chosen'];
  if (isObject(c) && typeof c['sims'] === 'number' && Number.isInteger(c['sims']) && (c['opponentTurns'] === 0 || c['opponentTurns'] === 1)) chosen = { sims: c['sims'], opponentTurns: c['opponentTurns'] };
  if (o.phase === 'accept') {
    if (!chosenPresent) throw new Error(`the experiment config ${path} has no chosen configuration: run the select phase first (VEX-004)`);
    if (chosen === null) throw new Error(`the chosen configuration of ${path} is malformed (${JSON.stringify(c)}): it must be { sims, opponentTurns } with opponentTurns 0 or 1`);
    const grid = valueGrid(o.r3.primaryBudget);
    if (!grid.some((g) => g.sims === chosen!.sims && g.opponentTurns === chosen!.opponentTurns)) {
      throw new Error(`the chosen configuration (${candidateLabel(chosen)}) of ${path} is not in the grid of the primary budget ${o.r3.primaryBudget} (${grid.map(candidateLabel).join('; ')}): run the select phase first`);
    }
  }
  return { file: path, lambdas: base.lambdas, validationModulo: base.validationModulo, modelPath, modelFile, modelHash, enginePin: pin, chosenPresent, chosen };
}

export interface ValueValidateOptions {
  phase: ValuePhase;
  outDir: string;
  /** Seed prefix: `r4sel` (select) or `r4acc` (accept). */
  prefix: string;
  workers: number;
  maxSteps: number;
  /** Wall-clock limit per game; must be above the 300 core-second line of the calibration, so that a slow game is never censored. */
  taskTimeoutMs: number;
  record: RecordMode;
  /** Bootstrap resamples of the accept phase. */
  resamples: number;
  r3: SearchConfig;
  config: ValueExperimentConfig;
  /** Where to write the markdown report; none when absent. */
  reportPath?: string;
  /** Select phase: overwrite an existing `chosen` of the config. */
  force?: boolean;
  /** Test hook: seeds per scenario of each group. */
  seeds?: Partial<ValueSeeds>;
}

export interface ValueValidateDeps {
  /** The pool entry; tests inject a stub that returns scripted records. Default: the real `runTasks`. */
  runTasks?: typeof poolRunTasks;
  manifest: RunManifest;
  /** The dirty diff of the arena repository, stored at `manifest.diffFile`. */
  diff?: string | null;
  /** The engine as it is now. */
  engine: { commit: string | null; dirty: boolean };
  /** The fingerprint (`id@version#paramsHash`) a bot spec resolves to. Default: the arena's (resolves the variant, loads the model). */
  fingerprint?: (spec: string) => string;
  /** The load average (1, 5, 15 minutes), taken before the play and before the result is written. Default: the machine's. */
  loadavg?: () => number[];
  now?: () => Date;
  log?(message: string): void;
}

export interface ValueFailure {
  arm: string;
  group: ValueGroupId;
  scenario: string;
  seed: string;
  mirror: boolean;
  reason: 'error' | 'crash' | 'timeout';
  error: string;
}

export interface ValueArmRow extends ArmRow {
  group: ValueGroupId;
  arm: string;
  label: string;
  spec: string;
  kind: ValueArm['kind'];
  /** Errors swallowed in the games of the arm: its `searchStats` plus the engine diagnostics of its games. */
  swallowedErrors: number;
}

export interface ValueSeatStats {
  games: number;
  searches: number;
  rollouts: number;
  wallMs: number;
  fallbacks: number;
  swallowedErrors: number;
  truncatedRollouts: number;
}

/** The swallowed errors over ALL games of ALL arms (VC6), split by where they were counted. */
export interface ValueIntegrity {
  /** `searchStats.swallowedErrors` of the search seats (the candidate's and A0's games). */
  searchStats: number;
  /** The engine's diagnostics of any game (`dispatchErrors`, `outcomeThrows`), as R3 collects them through `onRecord` into `diagnostics.jsonl`. */
  dispatchErrors: number;
  outcomeThrows: number;
  total: number;
}

export interface ValueCandidateReport {
  spec: string;
  fingerprint: string;
  /** The parameter hash of the fingerprint (`id@version#paramsHash`). */
  paramsHash: string;
  modelHash: string;
  config: ValueCandidate;
  games: GamesCount;
  searchStats: ValueSeatStats;
}

export interface ValueScenarioRow {
  scenario: string;
  games: number;
  candidateWins: number;
  a0Wins: number;
  h2Wins: number;
}

export type ValueOutcome = 'chosen' | 'none' | 'insufficient data' | 'accepted' | 'rejected';

export interface ValueValidationFile {
  version: 1;
  mode: 'value';
  phase: ValuePhase;
  run: RunManifest & { previousRuns?: unknown[] };
  engine: { commit: string | null; pin: string };
  config: {
    seedPrefix: string;
    record: RecordMode;
    los: 'grid';
    maxSteps: number;
    taskTimeoutMs: number;
    workers: number;
    resamples: number;
    thresholds: Record<string, unknown>;
    seeds: ValueSeeds;
    experimentConfig: { file: string; modelPath: string; modelFile: string; modelHash: string; enginePin: string };
    r3Config: { file: string; primaryBudget: number; enginePin: string };
  };
  plan: { totalGames: number; perGroup: Partial<Record<ValueGroupId, number>>; perArm: Record<string, number>; estCoreSeconds: number | null; uncalibratedArms: number };
  canaries: { source: string; scenarios: string[] };
  loadAverage: { before: number[]; after: number[] };
  integrity: ValueIntegrity;
  /** Every arm in every group it plays: win rate with median and p90 core-seconds per game. */
  arms: ValueArmRow[];
  /** Select phase: the choice with the table of why each arm qualifies or not; null in the accept phase. */
  choice: ChoiceResult | null;
  /** Select phase, when a configuration was chosen. */
  chosen?: { sims: number; opponentTurns: number; spec: string; decidedAt: string };
  /** Accept phase: the candidate and the verdicts; null in the select phase. */
  candidate: ValueCandidateReport | null;
  sv1Scenarios: ValueScenarioRow[];
  decision: ValueDecision | null;
  /** The games without a record (never dropped). */
  failures: ValueFailure[];
  outcome: ValueOutcome;
  /** One line: what the phase concluded. */
  summary: string;
}

interface Played {
  winner: SideId | null;
  capped: boolean;
  ms: number;
  stats: Omit<ValueSeatStats, 'games'> | null;
}

function readJsonIfExists(path: string): Record<string, unknown> | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * What a reused output directory may hold: the result or the games of the other phase are refused (a directory holds one phase),
 * and so is one whose earlier run used another engine commit, `--max-steps` or `--record`. Returns the earlier manifest, if any.
 */
export function checkValueOutDir(outDir: string, o: { phase: ValuePhase; engineCommit: string | null; maxSteps: number; record: RecordMode }): (Partial<RunManifest> & { previousRuns?: unknown[] }) | null {
  const other: ValuePhase = o.phase === 'select' ? 'accept' : 'select';
  const result = readJsonIfExists(join(outDir, 'validation.json'));
  const previous = readJsonIfExists(join(outDir, 'run.json')) as (Partial<RunManifest> & { previousRuns?: unknown[] }) | null;
  const earlier = (previous?.params ?? {}) as { phase?: unknown; maxSteps?: unknown; record?: unknown };
  if (result !== null && (result['mode'] !== 'value' || result['phase'] !== o.phase)) {
    throw new Error(`${outDir} holds the result of ${result['mode'] === 'value' ? `the ${String(result['phase'])} phase` : `another validation (${String(result['mode'])})`} (validation.json): the ${o.phase} phase does not mix with it; use a new --out`);
  }
  if (earlier.phase !== undefined && earlier.phase !== o.phase) {
    throw new Error(`${outDir} holds games of the ${String(earlier.phase)} phase (run.json): the ${o.phase} phase does not mix with the ${other} phase; use a new --out`);
  }
  const earlierEngine = previous?.engineGit?.commit ?? null;
  if (earlierEngine !== null && earlierEngine !== o.engineCommit) {
    throw new Error(`${outDir} holds games played with another engine commit (${earlierEngine}, now ${String(o.engineCommit)}): use a new --out`);
  }
  if (earlier.maxSteps !== undefined && earlier.maxSteps !== o.maxSteps) {
    throw new Error(`${outDir} was played with --max-steps ${String(earlier.maxSteps)}, not ${o.maxSteps}: games with another cap are not comparable; use the same value or a new --out`);
  }
  if (earlier.record !== undefined && earlier.record !== o.record) {
    throw new Error(`${outDir} was recorded with --record ${String(earlier.record)}, not ${o.record}: use the same value or a new --out`);
  }
  return previous;
}

const round2 = (xs: readonly number[]): number[] => xs.map((x) => Math.round(x * 100) / 100);
const medianOrNull = (x: number): number | null => (Number.isNaN(x) ? null : x);

/**
 * Plays the games of a phase that have no record in `outDir` yet and judges them: the select phase with `chooseConfiguration`
 * (VEX-004) and, on a choice, writes it into the config after the report; the accept phase with `decideValue` (VEX-005, VEX-006).
 * Refuses, before anything is written or played: a seed prefix of another phase, a watchdog at or under 300 s, an engine that is not
 * the recorded pin or dirty, a config whose pin is not R3's, a reused directory of the other phase or another engine, `--max-steps`
 * or `--record`, a select phase with a `chosen` already in the config (without `force`), an accept phase without one, and a
 * candidate whose spec resolves like A0 or like the default (the engine would not be using the model).
 */
export async function runValueValidation(opts: ValueValidateOptions, deps: ValueValidateDeps): Promise<ValueValidationFile> {
  const log = deps.log ?? (() => {});
  const run = deps.runTasks ?? poolRunTasks;
  const fingerprint = deps.fingerprint ?? ((spec: string) => fingerprintOf(spec, undefined));
  const loadavg = deps.loadavg ?? (() => round2(osLoadavg()));
  const now = deps.now ?? (() => new Date());
  const { config } = opts;

  // every refusal below is a ValueRefusal (exit 2 in the CLI): nothing has been played or written yet
  const preflight = (): { previous: ReturnType<typeof checkValueOutDir>; plan: ReturnType<typeof buildValuePlan>; fingerprints: Record<string, string>; a0: ValueArm } => {
    assertValuePhasePrefix(opts.prefix, opts.phase);
    if (opts.taskTimeoutMs <= MIN_TIMEOUT_MS) {
      throw new Error(`--timeout-ms ${opts.taskTimeoutMs} is not above ${MIN_TIMEOUT_MS} ms (the 300 core-second line of the calibration): a watchdog at or below it would censor a slow game`);
    }
    if (config.enginePin !== opts.r3.enginePin) throw new Error(`the enginePin ${config.enginePin} of ${config.file} is not the engine pin ${opts.r3.enginePin} of ${opts.r3.file} (VEX-001)`);
    checkValueEngine(deps.engine, config.enginePin);
    if (opts.phase === 'select' && config.chosenPresent && opts.force !== true) {
      throw new Error(`${config.file} already has a chosen configuration (the select phase froze it before the acceptance): pass --force to choose again`);
    }
    if (opts.phase === 'accept' && config.chosen === null) throw new Error(`${config.file} has no chosen configuration: run the select phase first (VEX-004)`);
    const previous = checkValueOutDir(opts.outDir, { phase: opts.phase, engineCommit: deps.engine.commit, maxSteps: opts.maxSteps, record: opts.record });

    const plan = buildValuePlan({
      phase: opts.phase,
      prefix: opts.prefix,
      primaryBudget: opts.r3.primaryBudget,
      modelPath: config.modelFile,
      ...(opts.phase === 'accept' ? { chosen: config.chosen! } : {}),
      ...(opts.seeds !== undefined ? { seeds: opts.seeds } : {}),
    });
    const fingerprints: Record<string, string> = {};
    for (const t of plan.games) for (const spec of Object.values(t.bots)) fingerprints[spec] ??= fingerprint(spec);
    const a0 = plan.arms.find((a) => a.kind === 'a0')!;
    for (const arm of plan.arms.filter((a) => a.kind === 'candidate')) {
      if (fingerprints[arm.spec] === fingerprints['heuristic2']) throw new Error(`${arm.label}: its spec resolves to the default parameters of heuristic2 (the engine does not build the bot the spec names)`);
      if (fingerprints[arm.spec] === fingerprints[a0.spec]) throw new Error(`${arm.label}: its spec resolves to the same bot as A0 (the engine does not use the model the spec names)`);
    }
    return { previous, plan, fingerprints, a0 };
  };
  let pre: ReturnType<typeof preflight>;
  try {
    pre = preflight();
  } catch (e) {
    throw e instanceof ValueRefusal ? e : new ValueRefusal(e instanceof Error ? e.message : String(e));
  }
  const { previous, plan, fingerprints, a0 } = pre;
  const candidateArm = plan.arms.find((a) => a.id === 'candidate');
  const candidateFingerprint = candidateArm === undefined ? null : fingerprints[candidateArm.spec]!;

  // ---- provenance (the earlier invocations of this directory are kept)
  mkdirSync(opts.outDir, { recursive: true });
  const previousRuns = [...(previous?.previousRuns ?? []), ...(previous?.id !== undefined ? [{ id: previous.id, command: previous.command, startedAt: previous.startedAt, endedAt: previous.endedAt, git: previous.git, engineGit: previous.engineGit }] : [])];
  const manifest: RunManifest & { previousRuns?: unknown[] } = {
    ...deps.manifest,
    params: { ...deps.manifest.params, mode: 'value', phase: opts.phase, maxSteps: opts.maxSteps, record: opts.record, seedPrefix: opts.prefix, primaryBudget: opts.r3.primaryBudget },
    ...(previousRuns.length > 0 ? { previousRuns } : {}),
  };
  writeManifest(opts.outDir, manifest, deps.diff ?? null);
  const loadBefore = round2(loadavg());

  // ---- keys, what the records on disk hold
  const keyCache = new Map<string, string>();
  const keyOf = (t: GauntletTask): string => {
    const id = `${JSON.stringify(Object.entries(t.bots).sort())}|${t.scenarioId}|${t.seed}|${t.mirror}`;
    let k = keyCache.get(id);
    if (k === undefined) {
      k = taskKey(t, fingerprints);
      keyCache.set(id, k);
    }
    return k;
  };
  const wantedKeys = new Set(plan.games.map(keyOf));
  const played = new Map<string, Played>();
  const diagnosticsPath = join(opts.outDir, DIAGNOSTICS_FILE);
  const diag = new Map<string, Diag>();
  const failedNow = new Map<string, { reason: ValueFailure['reason']; error: string }>();

  const readRecords = (): void => {
    for (const file of gameFiles(opts.outDir)) {
      forEachRecord(join(opts.outDir, file), (rec) => {
        if (!wantedKeys.has(rec.key) || played.has(rec.key)) return;
        const seats = Object.values(rec.searchStats ?? {}).filter((x): x is SearchStats => x !== undefined);
        const stats =
          seats.length === 0
            ? null
            : seats.reduce(
                (a, s) => ({ searches: a.searches + s.searches, rollouts: a.rollouts + s.rollouts, wallMs: a.wallMs + s.wallMs, fallbacks: a.fallbacks + s.fallbacks, swallowedErrors: a.swallowedErrors + s.swallowedErrors, truncatedRollouts: a.truncatedRollouts + s.truncatedRollouts }),
                { searches: 0, rollouts: 0, wallMs: 0, fallbacks: 0, swallowedErrors: 0, truncatedRollouts: 0 },
              );
        played.set(rec.key, { winner: rec.result?.winner ?? null, capped: rec.capped, ms: rec.ms, stats });
      });
    }
    for (const [key, d] of readStoredDiagnostics(diagnosticsPath)) if (wantedKeys.has(key) && !diag.has(key)) diag.set(key, d);
  };

  readRecords();
  log(`${opts.phase}: ${wantedKeys.size} games planned; ${[...wantedKeys].filter((k) => played.has(k)).length} already played`);
  const result = await run([...plan.games], {
    workers: opts.workers,
    outDir: opts.outDir,
    run: toRunRef(deps.manifest),
    record: opts.record,
    maxSteps: opts.maxSteps,
    taskTimeoutMs: opts.taskTimeoutMs,
    fingerprints,
    done: new Set([...wantedKeys].filter((k) => played.has(k))),
    onProgress: (done, total) => {
      if (done === total || done % 50 === 0) log(`${opts.phase}: ${done} of ${total} games settled`);
    },
    onRecord: (rec, info) => {
      const { dispatchErrors, outcomeThrows } = info.diagnostics;
      if (dispatchErrors > 0 || outcomeThrows > 0) {
        diag.set(rec.key, { dispatchErrors, outcomeThrows });
        appendFileSync(diagnosticsPath, JSON.stringify({ key: rec.key, dispatchErrors, outcomeThrows }) + '\n');
      }
    },
  });
  for (const f of result.failed) failedNow.set(f.key, { reason: f.reason, error: f.error });
  if (result.failed.length > 0) {
    const reasons: Record<string, number> = {};
    for (const f of result.failed) reasons[f.reason] = (reasons[f.reason] ?? 0) + 1;
    log(`${opts.phase}: ${result.failed.length} failed games (${Object.entries(reasons).map(([r, n]) => `${r} ${n}`).join(', ')}): they count as non-wins; run the same command again to play them`);
  }
  readRecords();

  // ---- outcomes per game (a game without a record is a placeholder: a non-win without cost, so the keys pair)
  const gameOf = (t: GauntletTask): SearchGame => {
    const o = played.get(keyOf(t));
    return { scenario: t.scenarioId, seed: t.seed, mirror: t.mirror, win: o !== undefined && o.winner === t.candidateSide, capped: o?.capped === true, failed: o === undefined, coreSeconds: o === undefined ? null : o.ms / 1000 };
  };
  const gamesOf = (arm: string, group: ValueGroupId): SearchGame[] => plan.armTasks(arm, group).map(gameOf);
  const uniqueKeys = (tasks: readonly GauntletTask[]): string[] => [...new Set(tasks.map(keyOf))];
  const swallowedOfKey = (k: string): number => (played.get(k)?.stats?.swallowedErrors ?? 0) + (diag.get(k)?.dispatchErrors ?? 0) + (diag.get(k)?.outcomeThrows ?? 0);
  const swallowedOfArm = (arm: string): number => uniqueKeys(plan.gamesOfArm(arm)).reduce((s, k) => s + swallowedOfKey(k), 0);
  const allKeys = uniqueKeys(plan.games);
  const integrity: ValueIntegrity = {
    searchStats: allKeys.reduce((s, k) => s + (played.get(k)?.stats?.swallowedErrors ?? 0), 0),
    dispatchErrors: allKeys.reduce((s, k) => s + (diag.get(k)?.dispatchErrors ?? 0), 0),
    outcomeThrows: allKeys.reduce((s, k) => s + (diag.get(k)?.outcomeThrows ?? 0), 0),
    total: allKeys.reduce((s, k) => s + swallowedOfKey(k), 0),
  };
  const countOf = (arm: string): GamesCount => {
    const keys = uniqueKeys(plan.gamesOfArm(arm));
    return { planned: keys.length, failed: keys.filter((k) => !played.has(k)).length, capped: keys.filter((k) => played.get(k)?.capped === true).length, swallowedErrors: swallowedOfArm(arm) };
  };

  const arms: ValueArmRow[] = [];
  for (const g of plan.groups) {
    for (const id of g.armIds) {
      const arm = plan.arms.find((a) => a.id === id)!;
      arms.push({ group: g.id, arm: id, label: arm.label, spec: arm.spec, kind: arm.kind, swallowedErrors: swallowedOfArm(id), ...armRow(gamesOf(id, g.id)) });
    }
  }
  const failures: ValueFailure[] = [];
  const listed = new Set<string>();
  for (const g of plan.groups) {
    for (const id of g.armIds) {
      for (const t of plan.armTasks(id, g.id)) {
        const key = keyOf(t);
        if (played.has(key) || listed.has(key)) continue;
        listed.add(key);
        const f = failedNow.get(key);
        failures.push({ arm: id, group: g.id, scenario: t.scenarioId, seed: t.seed, mirror: t.mirror, reason: f?.reason ?? 'error', error: f?.error ?? 'no record and no failure was reported' });
      }
    }
  }

  // ---- judgement
  let choice: ChoiceResult | null = null;
  let decision: ValueDecision | null = null;
  let candidate: ValueCandidateReport | null = null;
  let sv1Scenarios: ValueScenarioRow[] = [];
  let outcome: ValueOutcome;
  let summary: string;
  let chosen: ValueValidationFile['chosen'];

  if (opts.phase === 'select') {
    const summaryOf = (arm: ValueArm): ArmSummary => {
      const r = armRow(gamesOf(arm.id, 'select'));
      return { ...(arm.config !== null ? { config: arm.config } : {}), games: r.games, wins: r.wins, failedGames: r.failed, cappedGames: r.capped, medianCoreSeconds: medianOrNull(r.median) };
    };
    const decided = chooseConfiguration(summaryOf(a0), plan.arms.filter((a) => a.kind === 'candidate').map(summaryOf));
    // a game without a record in ANY arm (a worker crash, a timeout) leaves the choice open: the pure rule would exclude a failed
    // candidate and let a pricier arm win while the cheapest lost a game, and a rerun would then be refused without --force
    const failedArms = plan.arms.filter((a) => armRow(gamesOf(a.id, 'select')).failed > 0);
    if (failedArms.length > 0 && decided.kind !== 'insufficient data') {
      const table: ChoiceRow[] = decided.table.map((r) => {
        const arm = plan.arms.find((a) => (r.config === null ? a.kind === 'a0' : a.config?.sims === r.config.sims && a.config.opponentTurns === r.config.opponentTurns))!;
        const n = armRow(gamesOf(arm.id, 'select')).failed;
        return n === 0 ? { ...r, ...(r.qualifies === true ? { qualifies: false, reason: `not decided: ${r.reason}; the choice is open because another arm has failed games` } : {}) } : { ...r, qualifies: r.config === null ? null : false, reason: `${n} failed game(s) (no record): the choice is open, rerun the same --out` };
      });
      choice = { kind: 'insufficient data', message: INSUFFICIENT_MESSAGE, table };
    } else choice = decided;
    outcome = choice.kind;
    if (choice.kind === 'chosen') {
      const c = choice.chosen;
      const arm = plan.arms.find((a) => a.config?.sims === c.sims && a.config.opponentTurns === c.opponentTurns)!;
      chosen = { sims: c.sims, opponentTurns: c.opponentTurns, spec: arm.spec, decidedAt: now().toISOString() };
      summary = `chosen: ${candidateLabel(c)} (win rate ${choice.winRate.toFixed(4)}, median ${choice.medianCoreSeconds} core-seconds)`;
    } else summary = choice.kind === 'none' ? NO_CONFIGURATION_MESSAGE : INSUFFICIENT_MESSAGE;
  } else {
    const evidence: ValueEvidence = {
      sv1: { candidate: gamesOf('candidate', 'sv1'), a0: gamesOf('a0', 'sv1'), h2: gamesOf('h2', 'sv1') },
      pass: { candidate: gamesOf('candidate', 'pass'), h2: gamesOf('h2', 'pass') },
      defender: { candidate: gamesOf('candidate', 'def'), h2: gamesOf('h2', 'def') },
      canaries: searchCanaries(),
      swallowedErrors: integrity.total,
    };
    decision = decideValue(evidence, { seed: `${opts.prefix}|value`, resamples: opts.resamples });
    outcome = decision.verdict === 'accepted' ? 'accepted' : decision.verdict === 'rejected' ? 'rejected' : 'insufficient data';
    summary = decision.summary;
    sv1Scenarios = SEARCH_SCENARIOS.map((scenario) => {
      const own = (list: readonly SearchGame[]): SearchGame[] => list.filter((g) => g.scenario === scenario);
      return { scenario, games: own(evidence.sv1.candidate).length, candidateWins: own(evidence.sv1.candidate).filter((g) => g.win).length, a0Wins: own(evidence.sv1.a0).filter((g) => g.win).length, h2Wins: own(evidence.sv1.h2).filter((g) => g.win).length };
    });
    const stats = uniqueKeys(plan.gamesOfArm('candidate')).map((k) => played.get(k)?.stats).filter((s): s is NonNullable<Played['stats']> => s !== null && s !== undefined);
    candidate = {
      spec: candidateArm!.spec,
      fingerprint: candidateFingerprint!,
      paramsHash: candidateFingerprint!.slice(candidateFingerprint!.lastIndexOf('#') + 1),
      modelHash: config.modelHash,
      config: config.chosen!,
      games: countOf('candidate'),
      searchStats: stats.reduce<ValueSeatStats>((a, s) => ({ games: a.games + 1, searches: a.searches + s.searches, rollouts: a.rollouts + s.rollouts, wallMs: a.wallMs + s.wallMs, fallbacks: a.fallbacks + s.fallbacks, swallowedErrors: a.swallowedErrors + s.swallowedErrors, truncatedRollouts: a.truncatedRollouts + s.truncatedRollouts }), { games: 0, searches: 0, rollouts: 0, wallMs: 0, fallbacks: 0, swallowedErrors: 0, truncatedRollouts: 0 }),
    };
  }

  const estimate = estimateValueCoreSeconds(plan, opts.r3.p90CoreSecondsPerGame);
  const file: ValueValidationFile = {
    version: 1,
    mode: 'value',
    phase: opts.phase,
    run: { ...manifest, endedAt: now().toISOString() },
    engine: { commit: deps.engine.commit, pin: config.enginePin },
    config: {
      seedPrefix: opts.prefix,
      record: opts.record,
      los: 'grid',
      maxSteps: opts.maxSteps,
      taskTimeoutMs: opts.taskTimeoutMs,
      workers: opts.workers,
      resamples: opts.resamples,
      thresholds: opts.phase === 'select' ? { maxWinRateDrop: MAX_WIN_RATE_DROP } : { ...VALUE_THRESHOLDS },
      seeds: { ...VALUE_SEEDS, ...opts.seeds },
      experimentConfig: { file: config.file, modelPath: config.modelPath, modelFile: config.modelFile, modelHash: config.modelHash, enginePin: config.enginePin },
      r3Config: { file: opts.r3.file, primaryBudget: opts.r3.primaryBudget, enginePin: opts.r3.enginePin },
    },
    plan: { totalGames: plan.games.length, perGroup: plan.perGroup, perArm: Object.fromEntries(plan.arms.map((a) => [a.id, plan.gamesOfArm(a.id).length])), estCoreSeconds: estimate.coreSeconds, uncalibratedArms: estimate.uncalibrated },
    canaries: { source: CANARY_SOURCE, scenarios: searchCanaries() },
    loadAverage: { before: loadBefore, after: round2(loadavg()) },
    integrity,
    arms,
    choice,
    ...(chosen !== undefined ? { chosen } : {}),
    candidate,
    sv1Scenarios,
    decision,
    failures,
    outcome,
    summary,
  };

  // the result, then the report, then (select phase, on a choice) the configuration: the choice is frozen only once it is reported
  writeAtomic(join(opts.outDir, 'validation.json'), `${JSON.stringify(file, null, 2)}\n`);
  writeManifest(opts.outDir, { ...manifest, endedAt: file.run.endedAt }, null);
  if (opts.reportPath !== undefined) {
    mkdirSync(dirname(opts.reportPath), { recursive: true });
    writeFileSync(opts.reportPath, renderValueReport(file));
  }
  if (chosen !== undefined) {
    const doc = JSON.parse(readFileSync(config.file, 'utf8')) as Record<string, unknown>;
    doc['chosen'] = chosen;
    writeAtomic(config.file, `${JSON.stringify(doc, null, 2)}\n`);
  }
  log(file.summary);
  return file;
}
