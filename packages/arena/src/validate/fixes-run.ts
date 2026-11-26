import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DEFAULT_PARAMS2 } from '@asl/bots';
import type { SideId } from '@asl/engine';
import type { GauntletTask } from '../gauntlet';
import { fingerprintOf, taskKey } from '../play';
import { runTasks as poolRunTasks } from '../pool';
import { writeManifest, toRunRef, type RunManifest } from '../provenance';
import { gameFiles, readSummaries, type RecordMode } from '../record';
import { DIAGNOSTICS_FILE, readStoredDiagnostics, type Diag } from '../tune/evaluate';
import { writeAtomic } from '../tune/run';
import { buildFixesPlan, FIX_ARM_IDS, FIX_ARM_SEEDS, FIX_FLAGS, fullCandidate, singleFlagCandidates, type FixArmId, type FixCandidate, type FixFlag, type FixesPlan } from './fixes-plan';
import { renderFixesReport } from './fixes-report';
import { decideFixes, evaluateFixesCandidate, FIX_THRESHOLDS, type FixArmPair, type FixesDecision, type FixesEvidence, type FixesVerdict, type FixGame } from './fixes-verdicts';
import type { GamesCount } from './run';

/**
 * The run of the pre-registered validation of the Heuristic 2 play fixes (FIX-008): plays the default `heuristic2` and the
 * full candidate (the six flags at 1) on the same fresh seeds through the arena's worker pool, scores F1-F5 and writes
 * `validation.json` (and the markdown report). Only when the full candidate is rejected are the six single-flag variants
 * played and judged with the same checks, the two target clauses (F1 trio, F3 lma-6) only in each flag's target scenarios (the default's games are the same ones and are not played again). Everything
 * lives in one output directory that holds
 *
 *   games-NNNN.jsonl.gz   the game records (written by the pool; a rerun of the same directory plays only the missing games)
 *   diagnostics.jsonl     swallowed planner and fire-outcome errors by game (a record does not carry them)
 *   run.json, diffs/      the provenance of the run (the earlier invocations stay in `previousRuns`)
 *   validation.json       the result
 */

export interface FixesValidateOptions {
  outDir: string;
  /** Seed prefix of the games (`fixv`). */
  prefix: string;
  workers: number;
  maxSteps: number;
  taskTimeoutMs: number;
  record: RecordMode;
  /** Bootstrap resamples (`DEFAULT_VALIDATE_RESAMPLES` in the CLI). */
  resamples: number;
  /** The engine commit the validation is pinned to (`--engine-pin`); none: any clean engine that knows the flags. */
  enginePin?: string | null;
  /** Where to write the markdown report; none when absent. */
  reportPath?: string;
  /** Test hook: seeds per scenario of each arm. */
  seeds?: Readonly<Record<FixArmId, number>>;
}

export interface FixesValidateDeps {
  /** The pool entry; tests inject a stub that returns scripted records through `onRecord`. Default: the real `runTasks`. */
  runTasks?: typeof poolRunTasks;
  /** Provenance of this invocation (both repositories, command, host). */
  manifest: RunManifest;
  /** The dirty diff of the arena repository, stored at `manifest.diffFile`. */
  diff?: string | null;
  /** The engine as it is now. */
  engine: { commit: string | null; dirty: boolean };
  /** The fingerprint (`id@version#paramsHash`) a bot spec resolves to. Default: the arena's (resolves the variant, so it throws on a key the engine does not know). */
  fingerprint?: (spec: string) => string;
  /** The parameter keys the engine knows. Default: those of `DEFAULT_PARAMS2` of the engine in the working tree. */
  paramKeys?: () => readonly string[];
  log?(message: string): void;
}

export interface FixesCandidateReport {
  /** `full` or the flag name. */
  label: string;
  flags: FixFlag[];
  spec: string;
  overrides: FixCandidate['overrides'];
  games: GamesCount;
  verdicts: FixesVerdict;
  verdict: FixesVerdict['verdict'];
  accepted: boolean;
  /** `accepted`, `rejected` or `insufficient data (rerun the same --out)`. */
  message: string;
  provenance: { engineCommit: string | null; gitCommit: string | null; gitBranch: string | null; gitDirty: boolean; gitDiffHash: string | null; diffFile: string | null; command: string; runId: string };
}

export interface FixesPlanSummary {
  totalGames: number;
  perArm: FixesPlan['perArm'];
  uniquePerBot: FixesPlan['uniquePerBot'];
  estCoreSeconds: number;
}

export interface FixesValidationFile {
  version: 1;
  mode: 'fixes';
  run: RunManifest & { previousRuns?: unknown[] };
  engine: { commit: string | null; pin: string | null };
  config: {
    seedPrefix: string;
    record: RecordMode;
    maxSteps: number;
    taskTimeoutMs: number;
    workers: number;
    resamples: number;
    thresholds: typeof FIX_THRESHOLDS;
    armSeeds: Record<FixArmId, number>;
  };
  plan: { full: FixesPlanSummary; flags?: FixesPlanSummary };
  default: { spec: string; games: GamesCount };
  /** The full candidate, then (only when it was rejected) each flag alone. */
  candidates: FixesCandidateReport[];
  /** Whether the flag-by-flag fallback was run. */
  fallback: boolean;
  decision: FixesDecision;
  /** The flags of `heuristic2-f1`; empty when nothing was accepted. */
  accepted: FixFlag[];
  /** One line: what the validation concluded. */
  summary: string;
}

/** Refuses an engine that is not a clean commit, or not the one the validation was pinned to (`--engine-pin`). */
export function checkFixesEngine(engine: { commit: string | null; dirty: boolean }, pin: string | null | undefined): void {
  if (engine.commit === null) throw new Error('cannot read the engine commit: the validation is run on a recorded engine commit');
  if (pin !== undefined && pin !== null && engine.commit !== pin && !engine.commit.startsWith(pin)) {
    throw new Error(`the engine is at ${engine.commit}, the validation is pinned to ${pin}: the engine must stay frozen during the validation`);
  }
  if (engine.dirty) throw new Error(`the engine working tree is dirty (it must be the recorded commit ${engine.commit} itself)`);
}

/** Refuses an engine that does not know the six flags (a pin from before the flags): the variants would be refused, or silently play the default. */
export function checkEngineKnowsFlags(keys: readonly string[], commit: string | null): void {
  const missing = FIX_FLAGS.filter((flag) => !keys.includes(flag));
  if (missing.length > 0) {
    throw new Error(`the engine${commit !== null ? ` at ${commit}` : ''} does not know the parameter(s) ${missing.join(', ')}: bump the engine pin to the fork commit that has the six flags before the run (the plan does not need them)`);
  }
}

interface Outcome {
  winner: SideId | null;
  capped: boolean;
}

function readJsonIfExists(path: string): Record<string, unknown> | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

const summaryOf = (plan: FixesPlan): FixesPlanSummary => ({ totalGames: plan.totalGames, perArm: plan.perArm, uniquePerBot: plan.uniquePerBot, estCoreSeconds: plan.estCoreSeconds });

/**
 * Plays the validation games (those that have no record in `outDir` yet), scores the full candidate against the default on
 * the same games and, when it is rejected, each flag alone; writes `validation.json`. Failed and capped games count as
 * non-wins and stay in the denominators. Refuses, before anything is written or played, an engine that is dirty, not the
 * pin, or does not know the six flags, a reused directory whose earlier run used another engine, and a seed prefix of
 * another phase.
 */
export async function runFixesValidation(opts: FixesValidateOptions, deps: FixesValidateDeps): Promise<FixesValidationFile> {
  const log = deps.log ?? (() => {});
  const run = deps.runTasks ?? poolRunTasks;
  const fingerprint = deps.fingerprint ?? ((spec: string) => fingerprintOf(spec, undefined));
  const paramKeys = deps.paramKeys ?? (() => Object.keys(DEFAULT_PARAMS2));

  checkFixesEngine(deps.engine, opts.enginePin);
  checkEngineKnowsFlags(paramKeys(), deps.engine.commit);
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

  const fullPlan = buildFixesPlan({ prefix: opts.prefix, stage: 'full', ...(opts.seeds !== undefined ? { seeds: opts.seeds } : {}) });
  const fingerprints: Record<string, string> = {};
  const fingerprintsOf = (plan: FixesPlan): void => {
    for (const t of plan.games) for (const spec of Object.values(t.bots)) fingerprints[spec] ??= fingerprint(spec);
    const base = fingerprints['heuristic2']!;
    for (const bot of plan.bots.slice(1)) {
      if (fingerprints[bot.spec] === base) throw new Error(`candidate ${bot.label}: its variant spec resolves to the default parameters (the engine ignores the flags)`);
    }
  };
  fingerprintsOf(fullPlan);

  // ---- provenance (the earlier invocations of this directory are kept)
  mkdirSync(opts.outDir, { recursive: true });
  const previousRuns = [...(previous?.previousRuns ?? []), ...(previous?.id !== undefined ? [{ id: previous.id, command: previous.command, startedAt: previous.startedAt, endedAt: previous.endedAt, git: previous.git, engineGit: previous.engineGit }] : [])];
  const manifest: RunManifest & { previousRuns?: unknown[] } = { ...deps.manifest, params: { ...deps.manifest.params, maxSteps: opts.maxSteps, record: opts.record }, ...(previousRuns.length > 0 ? { previousRuns } : {}) };
  writeManifest(opts.outDir, manifest, deps.diff ?? null);

  // ---- keys, what an earlier invocation already played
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
  const outcomes = new Map<string, Outcome>();
  const diagnosticsPath = join(opts.outDir, DIAGNOSTICS_FILE);
  const diag = new Map<string, Diag>();

  /** Plays the games of a stage that have no record yet. */
  const playStage = async (plan: FixesPlan): Promise<void> => {
    fingerprintsOf(plan);
    const wanted = new Set(plan.games.map(keyOf));
    for (const file of gameFiles(opts.outDir)) {
      readSummaries(join(opts.outDir, file), (s) => {
        if (wanted.has(s.key) && !outcomes.has(s.key)) outcomes.set(s.key, { winner: s.result?.winner ?? null, capped: s.capped });
      });
    }
    for (const [key, d] of readStoredDiagnostics(diagnosticsPath)) if (wanted.has(key) && !diag.has(key)) diag.set(key, d);
    log(`${plan.totalGames} games planned for ${plan.bots.length} bots (${plan.stage === 'full' ? 'the full candidate' : 'flag by flag'}); ${[...wanted].filter((k) => outcomes.has(k)).length} already played`);
    const result = await run(plan.games, {
      workers: opts.workers,
      outDir: opts.outDir,
      run: toRunRef(deps.manifest),
      record: opts.record,
      maxSteps: opts.maxSteps,
      taskTimeoutMs: opts.taskTimeoutMs,
      fingerprints,
      done: new Set([...wanted].filter((k) => outcomes.has(k))),
      onRecord: (rec, info) => {
        outcomes.set(rec.key, { winner: rec.result?.winner ?? null, capped: rec.capped });
        const { dispatchErrors, outcomeThrows } = info.diagnostics;
        if (dispatchErrors > 0 || outcomeThrows > 0) {
          diag.set(rec.key, { dispatchErrors, outcomeThrows });
          appendFileSync(diagnosticsPath, JSON.stringify({ key: rec.key, dispatchErrors, outcomeThrows }) + '\n');
        }
      },
    });
    if (result.failed.length > 0) {
      const reasons: Record<string, number> = {};
      for (const f of result.failed) reasons[f.reason] = (reasons[f.reason] ?? 0) + 1;
      log(`${result.failed.length} failed games (${Object.entries(reasons).map(([r, n]) => `${r} ${n}`).join(', ')}): they count as non-wins; run the same command again to play them`);
    }
  };

  // ---- evidence per bot and arm
  const outcomeOf = (t: GauntletTask): FixGame => {
    const o = outcomes.get(keyOf(t));
    return {
      scenario: t.scenarioId,
      seed: t.seed,
      mirror: t.mirror,
      win: o !== undefined && o.winner === t.candidateSide,
      oppWin: o !== undefined && o.winner !== null && o.winner !== t.candidateSide,
      capped: o?.capped === true,
      failed: o === undefined,
    };
  };
  const gamesOf = (plan: FixesPlan, bot: string): GamesCount => {
    const keys = new Set<string>();
    for (const arm of FIX_ARM_IDS) for (const t of plan.armTasks(bot, arm)) keys.add(keyOf(t));
    let failed = 0;
    let capped = 0;
    let swallowed = 0;
    for (const k of keys) {
      const o = outcomes.get(k);
      if (o === undefined) failed++;
      else if (o.capped) capped++;
      const d = diag.get(k);
      if (d) swallowed += d.dispatchErrors + d.outcomeThrows;
    }
    return { planned: keys.size, failed, capped, swallowedErrors: swallowed };
  };
  const pairOf = (plan: FixesPlan, bot: string, arm: FixArmId): FixArmPair => ({ cand: plan.armTasks(bot, arm).map(outcomeOf), def: plan.armTasks('default', arm).map(outcomeOf) });

  const reportOf = (plan: FixesPlan, candidate: FixCandidate, defaultGames: GamesCount): FixesCandidateReport => {
    const games = gamesOf(plan, candidate.label);
    const evidence: FixesEvidence = {
      f1: pairOf(plan, candidate.label, 'f1'),
      f2: pairOf(plan, candidate.label, 'f2'),
      f3h2: pairOf(plan, candidate.label, 'f3h2'),
      f3r1: pairOf(plan, candidate.label, 'f3r1'),
      f4att: pairOf(plan, candidate.label, 'f4att'),
      f4def: pairOf(plan, candidate.label, 'f4def'),
      swallowedErrors: games.swallowedErrors,
      cappedGames: games.capped,
      defaultFailed: defaultGames.failed,
      defaultCapped: defaultGames.capped,
      candidateFailed: games.failed,
    };
    const verdicts = evaluateFixesCandidate(evidence, { seed: `${opts.prefix}|${candidate.label}`, resamples: opts.resamples, ...(candidate.label === 'full' ? {} : { flag: candidate.label as FixFlag }) });
    return {
      label: candidate.label,
      flags: candidate.flags,
      spec: candidate.spec,
      overrides: candidate.overrides,
      games,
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
    };
  };

  // ---- stage 1: the full candidate
  await playStage(fullPlan);
  const defaultGames = gamesOf(fullPlan, 'default');
  const candidates: FixesCandidateReport[] = [reportOf(fullPlan, fullCandidate(), defaultGames)];
  let decision = decideFixes(candidates[0]!.verdicts);

  // ---- stage 2, only when the full candidate is rejected: each flag alone
  let flagsPlan: FixesPlan | undefined;
  if (decision.fallbackNeeded) {
    log('the full candidate is rejected: validating each flag alone');
    flagsPlan = buildFixesPlan({ prefix: opts.prefix, stage: 'flags', ...(opts.seeds !== undefined ? { seeds: opts.seeds } : {}) });
    await playStage(flagsPlan);
    const flagDefault = gamesOf(flagsPlan, 'default');
    const singles = singleFlagCandidates().map((c) => reportOf(flagsPlan!, c, flagDefault));
    candidates.push(...singles);
    decision = decideFixes(candidates[0]!.verdicts, Object.fromEntries(singles.map((s) => [s.label, s.verdicts])) as Record<FixFlag, FixesVerdict>);
  }

  const file: FixesValidationFile = {
    version: 1,
    mode: 'fixes',
    run: { ...manifest, endedAt: new Date().toISOString() },
    engine: { commit: deps.engine.commit, pin: opts.enginePin ?? null },
    config: {
      seedPrefix: opts.prefix,
      record: opts.record,
      maxSteps: opts.maxSteps,
      taskTimeoutMs: opts.taskTimeoutMs,
      workers: opts.workers,
      resamples: opts.resamples,
      thresholds: FIX_THRESHOLDS,
      armSeeds: { ...(opts.seeds ?? FIX_ARM_SEEDS) },
    },
    plan: { full: summaryOf(fullPlan), ...(flagsPlan !== undefined ? { flags: summaryOf(flagsPlan) } : {}) },
    default: { spec: 'heuristic2', games: defaultGames },
    candidates,
    fallback: flagsPlan !== undefined,
    decision,
    accepted: decision.acceptedFlags,
    summary: decision.summary,
  };
  writeAtomic(join(opts.outDir, 'validation.json'), `${JSON.stringify(file, null, 2)}\n`);
  writeManifest(opts.outDir, { ...manifest, endedAt: file.run.endedAt }, null);
  if (opts.reportPath !== undefined) {
    mkdirSync(dirname(opts.reportPath), { recursive: true });
    writeFileSync(opts.reportPath, renderFixesReport(file));
  }
  log(decision.summary);
  return file;
}
