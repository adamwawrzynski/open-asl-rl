import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { findBot, type SearchStats } from '@asl/bots';
import type { SideId } from '@asl/engine';
import type { GauntletTask } from '../gauntlet';
import { fingerprintOf, taskKey } from '../play';
import { runTasks as poolRunTasks } from '../pool';
import { toRunRef, writeManifest, type RunManifest } from '../provenance';
import { forEachRecord, gameFiles, type RecordMode } from '../record';
import { MIN_TIMEOUT_MS } from '../search/calibrateRun';
import { gridFor } from '../search/calibration';
import { DIAGNOSTICS_FILE, readStoredDiagnostics, type Diag } from '../tune/evaluate';
import { writeAtomic } from '../tune/run';
import { pairedBootstrap, seedFrom } from './stats';
import {
  CURVE_SEEDS,
  SEARCH_ARM_IDS,
  SEARCH_ARM_SEEDS,
  SEARCH_SCENARIOS,
  assertSearchSeedPrefix,
  buildSearchPlan,
  estimateSearchCoreSeconds,
  searchCanaries,
  searchTaskId,
  uniqueSorted,
  type SearchArmId,
  type SearchPlan,
  type SearchPlanBot,
} from './search-plan';
import { renderSearchReport } from './search-report';
import { SEARCH_THRESHOLDS, armRow, decideSearch, evaluateSearchCandidate, type ArmRow, type SearchDecision, type SearchEvidence, type SearchGame, type SearchVerdict } from './search-verdicts';
import type { GamesCount } from './run';

/**
 * The run of the acceptance validation of the search bot (SEA-004): plays the default `heuristic2`, `mcts2` at the primary
 * budget of the calibration and, when it exists, `heuristic2-t1` on the same fresh seeds through the arena's worker pool, scores
 * SV1-SV5 and writes `validation.json` (and the markdown report); then the exploratory curve (`greedy2`, `mcts2` at the other
 * budgets of the grid). Everything lives in one output directory that holds
 *
 *   games-NNNN.jsonl.gz   the game records (written by the pool; a rerun of the same directory plays only the missing games)
 *   diagnostics.jsonl     swallowed planner and fire-outcome errors by game (a record does not carry them)
 *   run.json, diffs/      the provenance of the run (the earlier invocations stay in `previousRuns`)
 *   validation.json       the result (`validation-exploratory.json` for an exploratory-only run)
 *
 * The cost of a game is the record's `ms` (its wall time in its worker) / 1000, read from the records on disk, so a rerun
 * reports the games of every earlier invocation too.
 */

/** The committed experiment config of the calibration, as far as the validation needs it. */
export interface SearchConfig {
  /** The file it was read from. */
  file: string;
  /** The primary budget of SEA-003: 4, 8, 16 or 32. */
  primaryBudget: number;
  grid: number[];
  /** The engine commit the calibration ran at; the validation runs at the same one (SEA-006). */
  enginePin: string;
  /** The pooled p90 core-seconds per game of each calibrated budget (for the estimate of the plan). */
  p90CoreSecondsPerGame?: Record<number, number>;
}

const NOT_AFFORDABLE_TEXT = 'search not affordable';
const PRIMARY_BUDGETS = [4, 8, 16, 32];

/**
 * Reads `experiments/r3-search.json` (or the `--config` given). Refuses, naming the file, a missing file, one that is not JSON,
 * a partial one (a smoke run of the calibration), "search not affordable", a primary budget outside 4, 8, 16, 32, a grid without
 * the primary budget and a file without the engine pin: the validation is only defined for a primary budget the calibration chose.
 */
export function loadSearchConfig(path: string): SearchConfig {
  if (!existsSync(path)) throw new Error(`the experiment config ${path} does not exist: run the calibration (arena search-calibrate) first; it writes the primary budget the validation reads`);
  const text = readFileSync(path, 'utf8');
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
  } catch (e) {
    throw new Error(`the experiment config ${path} is not valid JSON: ${(e as Error).message}`);
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error(`the experiment config ${path} is not a JSON object`);
  if (raw['partial'] === true) throw new Error(`the experiment config ${path} is partial (a reduced calibration run that did not measure 4, 8, 16 and 32): it is not the experiment's config`);
  if (text.includes(NOT_AFFORDABLE_TEXT)) throw new Error(`the experiment config ${path} says "${NOT_AFFORDABLE_TEXT}": there is no primary budget to validate`);
  const budget = raw['primaryBudget'];
  if (typeof budget !== 'number' || !PRIMARY_BUDGETS.includes(budget)) {
    throw new Error(`the experiment config ${path} has no usable primary budget (${JSON.stringify(budget ?? null)}): it must be one of ${PRIMARY_BUDGETS.join(', ')}`);
  }
  const pin = raw['enginePin'];
  if (typeof pin !== 'string' || pin.length === 0) throw new Error(`the experiment config ${path} has no engine pin: calibration, validation and leaderboard run at one pin (SEA-006)`);
  let grid: number[];
  if (raw['grid'] === undefined) grid = gridFor(budget as 4 | 8 | 16 | 32);
  else {
    const g = raw['grid'];
    if (!Array.isArray(g) || g.length === 0 || !g.every((x) => typeof x === 'number' && Number.isInteger(x) && x > 0) || !g.includes(budget)) {
      throw new Error(`the experiment config ${path} has a grid (${JSON.stringify(g)}) that is not a list of whole budgets containing the primary budget ${budget}`);
    }
    grid = [...(g as number[])].sort((a, b) => a - b);
  }
  const p90 = raw['p90CoreSecondsPerGame'];
  const p90CoreSecondsPerGame =
    typeof p90 === 'object' && p90 !== null && !Array.isArray(p90) ? Object.fromEntries(Object.entries(p90).filter(([, v]) => typeof v === 'number' && Number.isFinite(v)).map(([k, v]) => [Number(k), v as number])) : undefined;
  return { file: path, primaryBudget: budget, grid, enginePin: pin, ...(p90CoreSecondsPerGame !== undefined ? { p90CoreSecondsPerGame } : {}) };
}

/** Refuses an engine that is not a clean commit, or not the one the calibration was pinned to (no override: SEA-006). */
export function checkSearchEngine(engine: { commit: string | null; dirty: boolean }, pin: string): void {
  if (engine.commit === null) throw new Error('cannot read the engine commit: the validation is run on a recorded engine commit');
  const same = engine.commit === pin || (pin.length >= 7 && engine.commit.startsWith(pin));
  if (!same) throw new Error(`the engine is at ${engine.commit}, the calibration was pinned to ${pin}: calibration, validation and leaderboard run at one engine pin (SEA-006), so the engine must be at ${pin}`);
  if (engine.dirty) throw new Error(`the engine working tree is dirty (it must be the recorded commit ${engine.commit} itself)`);
}

export interface SearchValidateOptions {
  outDir: string;
  /** Seed prefix of the games (`sval`). */
  prefix: string;
  workers: number;
  maxSteps: number;
  /** Wall-clock limit per game; must be above the 300 core-second line of the calibration, so that a slow game is never censored. */
  taskTimeoutMs: number;
  record: RecordMode;
  /** Bootstrap resamples. */
  resamples: number;
  config: SearchConfig;
  /** Where to write the markdown report; none when absent. */
  reportPath?: string;
  /** Play and report the exploratory curve only: nothing is judged and `validation.json` is not written. */
  exploratoryOnly?: boolean;
  /** Test hooks: seeds per scenario of each arm, and of the curve. */
  seeds?: Readonly<Record<SearchArmId, number>>;
  curveSeeds?: number;
}

export interface SearchValidateDeps {
  /** The pool entry; tests inject a stub that returns scripted records. Default: the real `runTasks`. */
  runTasks?: typeof poolRunTasks;
  manifest: RunManifest;
  /** The dirty diff of the arena repository, stored at `manifest.diffFile`. */
  diff?: string | null;
  /** The engine as it is now. */
  engine: { commit: string | null; dirty: boolean };
  /** The fingerprint (`id@version#paramsHash`) a bot spec resolves to. Default: the arena's (resolves the variant). */
  fingerprint?: (spec: string) => string;
  /** Whether `heuristic2-t1` is in the registry of the engine. Default: asks the registry. */
  hasT1?: () => boolean;
  log?(message: string): void;
}

export interface SearchFailure {
  bot: string;
  stage: 'primary' | 'exploratory';
  scenario: string;
  seed: string;
  mirror: boolean;
  reason: 'error' | 'crash' | 'timeout';
  error: string;
}

export interface SearchSeatStats {
  games: number;
  searches: number;
  rollouts: number;
  wallMs: number;
  fallbacks: number;
  swallowedErrors: number;
  truncatedRollouts: number;
}

export interface SearchCandidateReport {
  spec: string;
  fingerprint: string;
  /** The parameter hash of the fingerprint (`id@version#paramsHash`). */
  paramsHash: string;
  /** Simulations per search. */
  budget: number;
  games: GamesCount;
  /** The statistics of the search seat summed over the games that have them. */
  searchStats: SearchSeatStats;
  verdicts: SearchVerdict;
  verdict: SearchVerdict['verdict'];
  accepted: boolean;
  /** `accepted`, `rejected` or `insufficient data (rerun the same --out)`. */
  message: string;
  provenance: { engineCommit: string | null; gitCommit: string | null; gitBranch: string | null; gitDirty: boolean; gitDiffHash: string | null; diffFile: string | null; command: string; runId: string };
}

export interface SearchArmRow extends ArmRow {
  arm: 'SV1' | 'SV2' | 'SV4';
  bot: string;
  spec: string;
}

export interface Sv1ScenarioRow {
  scenario: string;
  games: number;
  candWins: number;
  defWins: number;
  /** Wins of `heuristic2-t1`; null when it is not an arm. */
  t1Wins: number | null;
}

export interface CurveRow extends ArmRow {
  label: string;
  spec: string;
  kind: string;
  /** Simulations of an `mcts2` row; null for the others. */
  sims: number | null;
  /** Win rate minus the default's on the same games, with the paired 95% interval (reported only). */
  gain: number;
  ciLo: number;
  ciHi: number;
}

export interface SearchValidationFile {
  version: 1;
  mode: 'search';
  exploratoryOnly: boolean;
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
    thresholds: typeof SEARCH_THRESHOLDS;
    armSeeds: Record<SearchArmId, number>;
    curveSeeds: number;
    experimentConfig: { file: string; primaryBudget: number; grid: number[]; enginePin: string };
  };
  plan: { primaryGames: number; exploratoryGames: number; totalGames: number; perArm: Record<SearchArmId, number>; uniquePerBot: Record<string, number>; estCoreSeconds: number | null };
  canaries: { source: string; scenarios: string[] };
  bots: { label: string; spec: string; fingerprint: string; kind: string }[];
  /** The search bot's verdicts; null in an exploratory-only run. */
  candidate: SearchCandidateReport | null;
  /** Every bot in every arm of SV1, SV2 and SV4: win rate with median and p90 core-seconds per game. */
  arms: SearchArmRow[];
  sv1Scenarios: Sv1ScenarioRow[];
  /** The games without a record (never dropped). */
  failures: SearchFailure[];
  decision: SearchDecision | null;
  /** The exploratory curve; null before it was played. */
  curve: { seeds: number; rows: CurveRow[] } | null;
  /** One line: what the validation concluded. */
  summary: string;
}

export const CANARY_SOURCE = 'the pre-registered survey canaries (open-asl/experiments/M1-r2b-survey.md, section 4: the default attacker won 10 of 10 plain-seed games against pass) that are among the 14 SEARCH_SCENARIOS';

interface Played {
  winner: SideId | null;
  capped: boolean;
  ms: number;
  stats: Omit<SearchSeatStats, 'games'> | null;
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
 * Plays the validation games (those that have no record in `outDir` yet), scores the search bot against the default (and
 * `heuristic2-t1`) on the same games and writes `validation.json`; then plays the exploratory curve. Failed and capped games
 * count as non-wins and stay in the denominators. Refuses, before anything is written or played, an engine that is dirty or not
 * the calibration's pin, a watchdog at or under 300 s, a seed prefix of another phase, a reused directory whose earlier run used
 * another engine, `--max-steps` or `--record`, and a search spec that resolves to the default parameters.
 */
export async function runSearchValidation(opts: SearchValidateOptions, deps: SearchValidateDeps): Promise<SearchValidationFile> {
  const log = deps.log ?? (() => {});
  const run = deps.runTasks ?? poolRunTasks;
  const fingerprint = deps.fingerprint ?? ((spec: string) => fingerprintOf(spec, undefined));
  const hasT1 = deps.hasT1 ?? (() => findBot('heuristic2-t1') !== undefined);
  const exploratoryOnly = opts.exploratoryOnly === true;

  assertSearchSeedPrefix(opts.prefix);
  if (opts.taskTimeoutMs <= MIN_TIMEOUT_MS) {
    throw new Error(`--timeout-ms ${opts.taskTimeoutMs} is not above ${MIN_TIMEOUT_MS} ms (the 300 core-second line of the calibration): a watchdog at or below it would censor a slow game`);
  }
  checkSearchEngine(deps.engine, opts.config.enginePin);
  const runPath = join(opts.outDir, 'run.json');
  const previous = readJsonIfExists(runPath) as (Partial<RunManifest> & { previousRuns?: unknown[] }) | null;
  const earlierEngine = previous?.engineGit?.commit ?? null;
  if (earlierEngine !== null && earlierEngine !== deps.engine.commit) {
    throw new Error(`${opts.outDir} holds games played with another engine commit (${earlierEngine}, now ${String(deps.engine.commit)}): use a new --out`);
  }
  const earlier = (previous?.params ?? {}) as { maxSteps?: unknown; record?: unknown };
  if (earlier.maxSteps !== undefined && earlier.maxSteps !== opts.maxSteps) {
    throw new Error(`${opts.outDir} was played with --max-steps ${String(earlier.maxSteps)}, not ${opts.maxSteps}: games with another cap are not comparable; use the same value or a new --out`);
  }
  if (earlier.record !== undefined && earlier.record !== opts.record) {
    throw new Error(`${opts.outDir} was recorded with --record ${String(earlier.record)}, not ${opts.record}: use the same value or a new --out`);
  }

  const plan = buildSearchPlan({ prefix: opts.prefix, primaryBudget: opts.config.primaryBudget, grid: opts.config.grid, hasT1: hasT1(), ...(opts.seeds !== undefined ? { seeds: opts.seeds } : {}), ...(opts.curveSeeds !== undefined ? { curveSeeds: opts.curveSeeds } : {}) });
  const fingerprints: Record<string, string> = {};
  for (const t of plan.games) for (const spec of Object.values(t.bots)) fingerprints[spec] ??= fingerprint(spec);
  for (const bot of plan.bots.filter((b) => b.kind !== 'default')) {
    if (fingerprints[bot.spec] === fingerprints['heuristic2']) throw new Error(`bot ${bot.label}: its spec resolves to the default parameters of heuristic2 (the engine does not build the bot the spec names)`);
  }
  const candidateBot = plan.bots.find((b) => b.label === 'mcts2')!;
  const candidateFingerprint = fingerprints[candidateBot.spec]!;
  const paramsHash = candidateFingerprint.slice(candidateFingerprint.lastIndexOf('#') + 1);

  // ---- provenance (the earlier invocations of this directory are kept)
  mkdirSync(opts.outDir, { recursive: true });
  const previousRuns = [...(previous?.previousRuns ?? []), ...(previous?.id !== undefined ? [{ id: previous.id, command: previous.command, startedAt: previous.startedAt, endedAt: previous.endedAt, git: previous.git, engineGit: previous.engineGit }] : [])];
  const manifest: RunManifest & { previousRuns?: unknown[] } = {
    ...deps.manifest,
    params: { ...deps.manifest.params, mode: 'search', maxSteps: opts.maxSteps, record: opts.record, seedPrefix: opts.prefix, primaryBudget: opts.config.primaryBudget, exploratoryOnly },
    ...(previousRuns.length > 0 ? { previousRuns } : {}),
  };
  writeManifest(opts.outDir, manifest, deps.diff ?? null);

  // ---- keys, what the records on disk hold
  const keyCache = new Map<string, string>();
  const keyOf = (t: GauntletTask): string => {
    const id = searchTaskId(t);
    let k = keyCache.get(id);
    if (k === undefined) {
      k = taskKey(t, fingerprints);
      keyCache.set(id, k);
    }
    return k;
  };
  const played = new Map<string, Played>();
  const diagnosticsPath = join(opts.outDir, DIAGNOSTICS_FILE);
  const diag = new Map<string, Diag>();
  const failedNow = new Map<string, { reason: SearchFailure['reason']; error: string }>();
  let wantedKeys = new Set<string>();

  /** The records of the directory that belong to the games being judged: what each game gave and cost. */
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

  /** Plays the games of a stage that have no record yet, then reads the records again. */
  const playStage = async (games: readonly GauntletTask[], name: string): Promise<void> => {
    const wanted = new Set(games.map(keyOf));
    wantedKeys = new Set([...wantedKeys, ...wanted]);
    readRecords();
    log(`${name}: ${wanted.size} games planned; ${[...wanted].filter((k) => played.has(k)).length} already played`);
    const result = await run([...games], {
      workers: opts.workers,
      outDir: opts.outDir,
      run: toRunRef(deps.manifest),
      record: opts.record,
      maxSteps: opts.maxSteps,
      taskTimeoutMs: opts.taskTimeoutMs,
      fingerprints,
      done: new Set([...wanted].filter((k) => played.has(k))),
      onProgress: (done, total) => {
        if (done === total || done % 50 === 0) log(`${name}: ${done} of ${total} games settled`);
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
      log(`${name}: ${result.failed.length} failed games (${Object.entries(reasons).map(([r, n]) => `${r} ${n}`).join(', ')}): they count as non-wins; run the same command again to play them`);
    }
    readRecords();
  };

  // ---- evidence
  const gameOf = (t: GauntletTask): SearchGame => {
    const o = played.get(keyOf(t));
    return { scenario: t.scenarioId, seed: t.seed, mirror: t.mirror, win: o !== undefined && o.winner === t.candidateSide, capped: o?.capped === true, failed: o === undefined, coreSeconds: o === undefined ? null : o.ms / 1000 };
  };
  const swallowedOf = (key: string): number => (played.get(key)?.stats?.swallowedErrors ?? 0) + (diag.get(key)?.dispatchErrors ?? 0) + (diag.get(key)?.outcomeThrows ?? 0);
  const uniqueKeys = (tasks: readonly GauntletTask[]): string[] => [...new Set(tasks.map(keyOf))];
  const tasksOfBot = (bot: SearchPlanBot): GauntletTask[] => uniqueSorted(bot.arms.map((a) => plan.armTasks(bot.label, a)));
  const countOf = (bot: SearchPlanBot): { failed: number; capped: number; swallowed: number; planned: number } => {
    const keys = uniqueKeys(tasksOfBot(bot));
    return { planned: keys.length, failed: keys.filter((k) => !played.has(k)).length, capped: keys.filter((k) => played.get(k)?.capped === true).length, swallowed: keys.reduce((s, k) => s + swallowedOf(k), 0) };
  };
  const failuresOf = (bots: readonly SearchPlanBot[], stage: SearchFailure['stage'], tasksFor: (b: SearchPlanBot) => readonly GauntletTask[]): SearchFailure[] => {
    const out: SearchFailure[] = [];
    const seen = new Set<string>();
    for (const bot of bots) {
      for (const t of tasksFor(bot)) {
        const key = keyOf(t);
        if (played.has(key) || seen.has(key)) continue;
        seen.add(key);
        const f = failedNow.get(key);
        out.push({ bot: bot.label, stage, scenario: t.scenarioId, seed: t.seed, mirror: t.mirror, reason: f?.reason ?? 'error', error: f?.error ?? 'no record and no failure was reported' });
      }
    }
    return out;
  };

  const byLabel = (label: string): SearchPlanBot => plan.bots.find((b) => b.label === label)!;
  const primaryBots = plan.bots.filter((b) => b.kind !== 'exploratory');
  const estimate = estimateSearchCoreSeconds(plan, opts.config.p90CoreSecondsPerGame);

  interface Primary {
    candidate: SearchCandidateReport;
    decision: SearchDecision;
    arms: SearchArmRow[];
    sv1Scenarios: Sv1ScenarioRow[];
    failures: SearchFailure[];
  }

  const judgePrimary = (): Primary => {
    const pair = (arm: SearchArmId) => ({ cand: plan.armTasks('mcts2', arm).map(gameOf), def: plan.armTasks('default', arm).map(gameOf) });
    const t1Bot = plan.bots.find((b) => b.kind === 'comparator');
    const cand = countOf(byLabel('mcts2'));
    const def = countOf(byLabel('default'));
    const cmp = t1Bot === undefined ? null : countOf(t1Bot);
    const allKeys = uniqueKeys(plan.primaryGames);
    const evidence: SearchEvidence = {
      sv1: pair('sv1'),
      t1: t1Bot === undefined ? null : plan.armTasks('t1', 'sv1').map(gameOf),
      sv2: pair('sv2'),
      sv4: pair('sv4'),
      canaries: searchCanaries(),
      swallowedErrors: allKeys.reduce((s, k) => s + swallowedOf(k), 0),
      candidateCapped: cand.capped,
      defaultFailed: def.failed,
      defaultCapped: def.capped,
      candidateFailed: cand.failed,
      comparatorFailed: cmp?.failed ?? 0,
      comparatorCapped: cmp?.capped ?? 0,
    };
    const verdicts = evaluateSearchCandidate(evidence, { seed: `${opts.prefix}|mcts2`, resamples: opts.resamples });
    const decision = decideSearch(verdicts, { spec: candidateBot.spec, paramsHash, budget: opts.config.primaryBudget });
    const stats = [...new Set(tasksOfBot(byLabel('mcts2')).map(keyOf))].map((k) => played.get(k)?.stats).filter((s): s is NonNullable<Played['stats']> => s !== null && s !== undefined);
    const searchStats = stats.reduce<SearchSeatStats>((a, s) => ({ games: a.games + 1, searches: a.searches + s.searches, rollouts: a.rollouts + s.rollouts, wallMs: a.wallMs + s.wallMs, fallbacks: a.fallbacks + s.fallbacks, swallowedErrors: a.swallowedErrors + s.swallowedErrors, truncatedRollouts: a.truncatedRollouts + s.truncatedRollouts }), { games: 0, searches: 0, rollouts: 0, wallMs: 0, fallbacks: 0, swallowedErrors: 0, truncatedRollouts: 0 });
    const arms: SearchArmRow[] = [];
    for (const arm of plan.arms) {
      for (const bot of primaryBots.filter((b) => b.arms.includes(arm.id))) arms.push({ arm: arm.name as SearchArmRow['arm'], bot: bot.label, spec: bot.spec, ...armRow(plan.armTasks(bot.label, arm.id).map(gameOf)) });
    }
    const sv1Scenarios: Sv1ScenarioRow[] = SEARCH_SCENARIOS.map((scenario) => {
      const own = (list: readonly SearchGame[]): SearchGame[] => list.filter((g) => g.scenario === scenario);
      return { scenario, games: own(evidence.sv1.cand).length, candWins: own(evidence.sv1.cand).filter((g) => g.win).length, defWins: own(evidence.sv1.def).filter((g) => g.win).length, t1Wins: evidence.t1 === null ? null : own(evidence.t1).filter((g) => g.win).length };
    });
    return {
      candidate: {
        spec: candidateBot.spec,
        fingerprint: candidateFingerprint,
        paramsHash,
        budget: opts.config.primaryBudget,
        games: { planned: cand.planned, failed: cand.failed, capped: cand.capped, swallowedErrors: cand.swallowed },
        searchStats,
        verdicts,
        verdict: verdicts.verdict,
        accepted: verdicts.accepted,
        message: verdicts.message,
        provenance: {
          engineCommit: deps.manifest.engineGit.commit,
          gitCommit: deps.manifest.git.commit,
          gitBranch: deps.manifest.git.branch,
          gitDirty: deps.manifest.git.dirty,
          gitDiffHash: deps.manifest.git.diffHash,
          diffFile: deps.manifest.diffFile,
          command: deps.manifest.command,
          runId: deps.manifest.id,
        },
      },
      decision,
      arms,
      sv1Scenarios,
      failures: failuresOf(primaryBots, 'primary', tasksOfBot),
    };
  };

  const curveRows = (): CurveRow[] => {
    const defGames = plan.curveTasks('default').map(gameOf);
    return plan.curveBots.map((bot) => {
      const games = plan.curveTasks(bot.label).map(gameOf);
      const pairs = games.map((g, i) => [g.win ? 1 : 0, defGames[i]!.win ? 1 : 0] as const);
      const s = pairedBootstrap(pairs, { seed: seedFrom(opts.prefix, 'curve', bot.label), resamples: opts.resamples });
      const sims = bot.label === 'mcts2' ? opts.config.primaryBudget : /^mcts2@(\d+)$/.test(bot.label) ? Number(bot.label.slice(6)) : null;
      return { label: bot.label, spec: bot.spec, kind: bot.kind, sims, ...armRow(games), gain: s.diff, ciLo: s.lo, ciHi: s.hi };
    });
  };
  const curveGames = uniqueSorted(plan.curveBots.map((b) => plan.curveTasks(b.label)));

  const buildFile = (primary: Primary | null, curve: CurveRow[] | null, failures: SearchFailure[]): SearchValidationFile => ({
    version: 1,
    mode: 'search',
    exploratoryOnly,
    run: { ...manifest, endedAt: new Date().toISOString() },
    engine: { commit: deps.engine.commit, pin: opts.config.enginePin },
    config: {
      seedPrefix: opts.prefix,
      record: opts.record,
      los: 'grid',
      maxSteps: opts.maxSteps,
      taskTimeoutMs: opts.taskTimeoutMs,
      workers: opts.workers,
      resamples: opts.resamples,
      thresholds: SEARCH_THRESHOLDS,
      armSeeds: { ...(opts.seeds ?? SEARCH_ARM_SEEDS) },
      curveSeeds: opts.curveSeeds ?? CURVE_SEEDS,
      experimentConfig: { file: opts.config.file, primaryBudget: opts.config.primaryBudget, grid: opts.config.grid, enginePin: opts.config.enginePin },
    },
    plan: { primaryGames: plan.primaryGames.length, exploratoryGames: plan.exploratoryGames.length, totalGames: plan.games.length, perArm: plan.perArm, uniquePerBot: plan.uniquePerBot, estCoreSeconds: estimate.coreSeconds },
    canaries: { source: CANARY_SOURCE, scenarios: searchCanaries() },
    bots: plan.bots.map((b) => ({ label: b.label, spec: b.spec, fingerprint: fingerprints[b.spec]!, kind: b.kind })),
    candidate: primary?.candidate ?? null,
    arms: primary?.arms ?? [],
    sv1Scenarios: primary?.sv1Scenarios ?? [],
    failures,
    decision: primary?.decision ?? null,
    curve: curve === null ? null : { seeds: opts.curveSeeds ?? CURVE_SEEDS, rows: curve },
    summary: primary !== null ? primary.decision.summary : 'exploratory curve only: no acceptance is judged (the primary validation was not part of this run)',
  });

  const write = (file: SearchValidationFile): void => {
    writeAtomic(join(opts.outDir, exploratoryOnly ? 'validation-exploratory.json' : 'validation.json'), `${JSON.stringify(file, null, 2)}\n`);
    writeManifest(opts.outDir, { ...manifest, endedAt: file.run.endedAt }, null);
    if (opts.reportPath !== undefined) {
      mkdirSync(dirname(opts.reportPath), { recursive: true });
      writeFileSync(opts.reportPath, renderSearchReport(file));
    }
  };

  let primary: Primary | null = null;
  if (!exploratoryOnly) {
    // ---- stage 1: SV1-SV4, judged and written before the curve is played
    await playStage(plan.primaryGames, 'primary');
    primary = judgePrimary();
    write(buildFile(primary, null, primary.failures));
    log(`primary validation: ${primary.decision.summary}`);
  }

  // ---- stage 2: the exploratory curve (reported only; the default's and the primary bot's curve games are SV1's own)
  await playStage(curveGames, 'exploratory');
  const curveBotsPlan = plan.curveBots;
  // the default's and the primary bot's curve games are SV1's own: a failure of theirs is listed once, under the primary stage
  const listed = new Set((primary?.failures ?? []).map((f) => `${f.bot}|${f.scenario}|${f.seed}|${f.mirror}`));
  const curveFailures = failuresOf(curveBotsPlan, 'exploratory', (b) => plan.curveTasks(b.label)).filter((f) => !listed.has(`${f.bot}|${f.scenario}|${f.seed}|${f.mirror}`));
  const file = buildFile(primary, curveRows(), [...(primary?.failures ?? []), ...curveFailures]);
  write(file);
  log(file.summary);
  return file;
}
