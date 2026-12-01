import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DEFAULT_PARAMS2, mergeParams2, type Heuristic2Params } from '@asl/bots';
import type { SideId } from '@asl/engine';
import type { GauntletTask } from '../gauntlet';
import { fingerprintOf, taskKey } from '../play';
import { runTasks as poolRunTasks } from '../pool';
import { writeManifest, toRunRef, type RunManifest } from '../provenance';
import { forEachRecord, gameFiles, readSummaries, type GameRecord, type RecordMode } from '../record';
import { DIAGNOSTICS_FILE, readStoredDiagnostics, type Diag } from '../tune/evaluate';
import { writeAtomic } from '../tune/run';
import { vectorHash, type SearchSpace } from '../tune/space';
import type { Candidate } from './candidates';
import type { CanaryAdvisory } from './canary';
import { measureRecord, type GameMeasures } from './measure';
import { buildPlan, type ArmId, type Plan, type ValidateMode } from './plan';
import { renderValidationReport } from './report';
import { DEFENDER_THRESHOLDS, evaluateCandidate, evaluateDefenderCandidate, THRESHOLDS, type ArmPair, type CandidateEvidence, type CandidateVerdict, type DefenderVerdict, type GameOutcome } from './verdicts';

/**
 * The acceptance validation run (TUN-007, TUN-008): plays the default vector and each candidate on the same fresh seeds
 * through the arena's worker pool, scores V1-V6 and writes `validation.json` (and the markdown report). Everything lives
 * in one output directory that holds
 *
 *   games-NNNN.jsonl.gz   the game records (written by the pool; a rerun of the same directory plays only the missing games)
 *   diagnostics.jsonl     swallowed planner and fire-outcome errors by game (a record does not carry them)
 *   measures.jsonl        the V5 measures (W1 in defender mode) of the games that were replayed, by game
 *   run.json, diffs/      the provenance of the run (the earlier invocations stay in `previousRuns`)
 *   validation.json       the result
 */

export interface ValidateOptions {
  /** The Stage A validation V1-V6 (TUN-007); `DefenderValidateOptions` is the Stage B one. */
  mode?: 'attacker';
  outDir: string;
  /** Seed prefix of the games (`val`). */
  prefix: string;
  candidates: readonly Candidate[];
  /** The V3 canary scenarios in use (the pre-registered survey list, or the list given). */
  canaries: readonly string[];
  /** Where the canaries came from (for the record). */
  canarySource: string;
  /** A list derived from data, compared with the one in use. Recorded only: it never gates acceptance. */
  canaryAdvisory?: CanaryAdvisory & { source: string };
  /** What the campaign recorded: the engine pin the validation must match. */
  campaign: { file: string; runJson: string; engineCommit: string | null; top: number };
  space?: SearchSpace;
  workers: number;
  maxSteps: number;
  taskTimeoutMs: number;
  record: RecordMode;
  /** Bootstrap resamples (`DEFAULT_VALIDATE_RESAMPLES` in the CLI). */
  resamples: number;
  /** Where to write the markdown report; none when absent. */
  reportPath?: string;
  /** Test hook: seeds per scenario of each arm. */
  seeds?: Readonly<Record<ArmId, number>>;
}

/** The options of the defender validation W1-W6 (DEF-005, DEF-006): those of Stage A plus the frozen stronger attacker of W2. */
export interface DefenderValidateOptions extends Omit<ValidateOptions, 'mode'> {
  mode: 'defender';
  /** The spec of the frozen stronger attacker of W2 (the second opponent of the Stage B config). */
  strongAttacker: string;
}

/** Resamples of the validation bootstrap; 2000 left about 0.002 of Monte Carlo error on the interval ends, enough to flip a borderline V1. */
export const DEFAULT_VALIDATE_RESAMPLES = 10000;

export interface ValidateDeps {
  /** The pool entry; tests inject a stub that returns scripted records through `onRecord`. Default: the real `runTasks`. */
  runTasks?: typeof poolRunTasks;
  /** The V5 measures of a record. Default: replays its actions (`measureRecord`). */
  measure?: (rec: GameRecord) => GameMeasures;
  /** Provenance of this invocation (both repositories, command, host). */
  manifest: RunManifest;
  /** The dirty diff of the arena repository, stored at `manifest.diffFile`. */
  diff?: string | null;
  /** The engine as it is now. */
  engine: { commit: string | null; dirty: boolean };
  log?(message: string): void;
}

export interface GeneDelta {
  name: string;
  default: number;
  value: number;
  lo: number;
  hi: number;
  /** `(value - default) / (hi - lo)`. */
  move: number;
}

export interface CandidateReport {
  rank: number;
  hash: string;
  spec: string;
  source: Candidate['source'];
  /** The decoded override vector. */
  overrides: Candidate['overrides'];
  /** The merged parameter vector (41 fields before the play-fix flags of FIX-007, 47 since). */
  params: Heuristic2Params;
  /** Genes that differ from the default (needs the search space). */
  genes: GeneDelta[];
  games: GamesCount;
  verdicts: CandidateVerdict;
  verdict: CandidateVerdict['verdict'];
  accepted: boolean;
  provenance: { engineCommit: string | null; gitCommit: string | null; gitBranch: string | null; gitDirty: boolean; gitDiffHash: string | null; diffFile: string | null; command: string; runId: string };
}

/** A candidate of the defender validation: the report of Stage A with the verdicts W1-W6. */
export interface DefenderCandidateReport extends Omit<CandidateReport, 'verdicts'> {
  verdicts: DefenderVerdict;
}

/**
 * `validation.json` of the defender validation (`mode: 'defender'`, DEF-006). Stage A files have no `mode`; `base` is the
 * default heuristic2 vector in `default`.
 */
export interface DefenderValidationFile extends Omit<ValidationFile, 'candidates' | 'config'> {
  mode: 'defender';
  config: Omit<ValidationFile['config'], 'thresholds'> & { thresholds: typeof DEFENDER_THRESHOLDS; strongAttacker: string };
  candidates: DefenderCandidateReport[];
}

/** Games of one bot over all its unique games. */
export interface GamesCount {
  planned: number;
  /** Games without a record (failed, crashed, timed out): non-wins. */
  failed: number;
  /** Games that hit the step cap: non-wins. */
  capped: number;
  /** Errors Heuristic 2 swallowed in the games of this bot (an error of the opponent in the same game is counted too). */
  swallowedErrors: number;
}

export interface ValidationFile {
  version: 1;
  run: RunManifest & { previousRuns?: unknown[] };
  campaign: { file: string; runJson: string; engineCommit: string | null; top: number };
  config: {
    seedPrefix: string;
    record: RecordMode;
    maxSteps: number;
    taskTimeoutMs: number;
    workers: number;
    resamples: number;
    thresholds: typeof THRESHOLDS;
    armSeeds: Record<ArmId, number>;
  };
  canaries: string[];
  canarySource: string;
  /** The derived list compared with the one in use; absent when none was given. Advisory only. */
  canaryAdvisory?: CanaryAdvisory & { source: string };
  plan: { perArm: Plan['perArm']; uniquePerBot: Plan['uniquePerBot']; totalGames: number; estCoreSeconds: number };
  default: { hash: string; spec: string; games: GamesCount };
  candidates: CandidateReport[];
  /** Hashes of the accepted candidates. */
  accepted: string[];
  /** One line: the accepted vector and its hash, or "no accepted improvement". */
  summary: string;
}

/** Refuses an engine that is not the clean commit the campaign was pinned to (TUN-008). */
export function checkEnginePin(pinned: string | null, engine: { commit: string | null; dirty: boolean }): void {
  if (pinned === null) throw new Error('the campaign run.json records no engine pin: the engine cannot be checked against it');
  if (engine.commit === null) throw new Error(`cannot read the engine commit; the campaign pin is ${pinned}`);
  if (engine.commit !== pinned) throw new Error(`the engine is at ${engine.commit}, the campaign pin is ${pinned}: the engine must stay frozen from calibration through validation`);
  if (engine.dirty) throw new Error(`the engine working tree is dirty (it must be the pinned commit ${pinned} itself)`);
}

const MEASURES_FILE = 'measures.jsonl';

interface Outcome {
  winner: SideId | null;
  capped: boolean;
  /** Actions of the game (W5 compares them). */
  steps: number;
}

function readJsonIfExists(path: string): Record<string, unknown> | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function readMeasures(path: string): Map<string, GameMeasures> {
  const out = new Map<string, GameMeasures>();
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (line === '') continue;
    try {
      const m = JSON.parse(line) as { key?: unknown; cvpLost?: unknown; brokenEnd?: unknown };
      if (typeof m.key === 'string' && typeof m.cvpLost === 'object' && typeof m.brokenEnd === 'object') out.set(m.key, { cvpLost: m.cvpLost as GameMeasures['cvpLost'], brokenEnd: m.brokenEnd as GameMeasures['brokenEnd'] });
    } catch {
      // a line cut by a crash: that game is measured again
    }
  }
  return out;
}

/**
 * Plays the validation games (those that have no record in `outDir` yet), scores every candidate against the default
 * on the same games and writes `validation.json`. Failed and capped games count as non-wins and stay in the
 * denominators. Refuses, before anything is written or played, an engine that is not the campaign's pin, a reused
 * directory whose earlier run used another engine, and a seed prefix of another phase.
 */
export function runValidation(opts: DefenderValidateOptions, deps: ValidateDeps): Promise<DefenderValidationFile>;
export function runValidation(opts: ValidateOptions, deps: ValidateDeps): Promise<ValidationFile>;
export async function runValidation(opts: ValidateOptions | DefenderValidateOptions, deps: ValidateDeps): Promise<ValidationFile | DefenderValidationFile> {
  const defenderMode = opts.mode === 'defender';
  const strongAttacker = opts.mode === 'defender' ? opts.strongAttacker : undefined;
  const log = deps.log ?? (() => {});
  const run = deps.runTasks ?? poolRunTasks;
  const measure = deps.measure ?? measureRecord;

  checkEnginePin(opts.campaign.engineCommit, deps.engine);
  const runPath = join(opts.outDir, 'run.json');
  const previous = readJsonIfExists(runPath) as (Partial<RunManifest> & { previousRuns?: unknown[] }) | null;
  const earlierEngine = previous?.engineGit?.commit ?? null;
  if (earlierEngine !== null && earlierEngine !== deps.engine.commit) {
    throw new Error(`${opts.outDir} holds games played with another engine commit (${earlierEngine}, now ${String(deps.engine.commit)}): use a new --out`);
  }

  // Games of an earlier invocation were played with these settings; the cap and the record mode are not part of a task key.
  const earlier = (previous?.params ?? {}) as { maxSteps?: unknown; record?: unknown };
  if (earlier.maxSteps !== undefined && earlier.maxSteps !== opts.maxSteps) {
    throw new Error(`${opts.outDir} was played with --max-steps ${String(earlier.maxSteps)}, not ${opts.maxSteps}: games with another cap are not comparable; use the same value or a new --out`);
  }
  if (earlier.record !== undefined && earlier.record !== opts.record) {
    throw new Error(`${opts.outDir} was recorded with --record ${String(earlier.record)}, not ${opts.record}: use the same value or a new --out`);
  }

  const plan = buildPlan({ prefix: opts.prefix, candidates: opts.candidates, canaries: opts.canaries, ...(opts.mode === 'defender' ? { mode: 'defender' as const, strongAttacker: opts.strongAttacker } : {}), ...(opts.seeds !== undefined ? { seeds: opts.seeds } : {}) });
  const candidates = plan.bots.slice(1).map((b) => opts.candidates.find((c) => c.hash === b.label)!);

  // ---- provenance (the earlier invocations of this directory are kept)
  mkdirSync(opts.outDir, { recursive: true });
  const previousRuns = [...(previous?.previousRuns ?? []), ...(previous?.id !== undefined ? [{ id: previous.id, command: previous.command, startedAt: previous.startedAt, endedAt: previous.endedAt, git: previous.git, engineGit: previous.engineGit }] : [])];
  const manifest: RunManifest & { previousRuns?: unknown[] } = { ...deps.manifest, params: { ...deps.manifest.params, maxSteps: opts.maxSteps, record: opts.record }, ...(previousRuns.length > 0 ? { previousRuns } : {}) };
  writeManifest(opts.outDir, manifest, deps.diff ?? null);

  // ---- fingerprints and keys
  const fingerprints: Record<string, string> = {};
  for (const t of plan.games) for (const spec of Object.values(t.bots)) fingerprints[spec] ??= fingerprintOf(spec, undefined);
  for (const c of candidates) {
    const print = fingerprints[c.spec];
    if (print === undefined || !print.endsWith(`#${c.hash}`)) throw new Error(`candidate ${c.hash.slice(0, 12)}: its variant spec resolves to ${String(print)}, not to its hash`);
  }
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
  const wanted = new Set(plan.games.map(keyOf));

  // ---- what an earlier invocation already played
  const outcomes = new Map<string, Outcome>();
  for (const file of gameFiles(opts.outDir)) {
    readSummaries(join(opts.outDir, file), (s) => {
      if (wanted.has(s.key)) outcomes.set(s.key, { winner: s.result?.winner ?? null, capped: s.capped, steps: s.steps });
    });
  }
  const diagnosticsPath = join(opts.outDir, DIAGNOSTICS_FILE);
  const diag = new Map<string, Diag>();
  for (const [key, d] of readStoredDiagnostics(diagnosticsPath)) if (wanted.has(key)) diag.set(key, d);

  log(`${plan.totalGames} games planned for ${plan.bots.length} bots; ${outcomes.size} already played`);
  const result = await run(plan.games, {
    workers: opts.workers,
    outDir: opts.outDir,
    run: toRunRef(deps.manifest),
    record: opts.record,
    maxSteps: opts.maxSteps,
    taskTimeoutMs: opts.taskTimeoutMs,
    fingerprints,
    done: new Set(outcomes.keys()),
    onRecord: (rec, info) => {
      outcomes.set(rec.key, { winner: rec.result?.winner ?? null, capped: rec.capped, steps: rec.steps });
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

  // ---- V5 measures (W1 in defender mode, the defender's own casualty VP): replay the records of those games that have none yet
  const measureArm: ArmId = defenderMode ? 'v1' : 'v5';
  const measuresPath = join(opts.outDir, MEASURES_FILE);
  const measures = readMeasures(measuresPath);
  const measureKeys = new Set<string>();
  for (const bot of plan.bots) for (const t of plan.armTasks(bot.label, measureArm)) measureKeys.add(keyOf(t));
  const missing = new Set([...measureKeys].filter((k) => outcomes.has(k) && !measures.has(k)));
  if (missing.size > 0) {
    log(`replaying ${missing.size} defender games for the casualty and broken-unit measures`);
    for (const file of gameFiles(opts.outDir)) {
      forEachRecord(join(opts.outDir, file), (rec) => {
        if (!missing.has(rec.key)) return;
        missing.delete(rec.key);
        const m = measure(rec);
        measures.set(rec.key, m);
        appendFileSync(measuresPath, JSON.stringify({ key: rec.key, ...m }) + '\n');
      });
    }
  }

  // ---- evidence per bot and arm
  const outcomeOf = (t: GauntletTask, arm: ArmId): GameOutcome => {
    const key = keyOf(t);
    const o = outcomes.get(key);
    const g: GameOutcome = { scenario: t.scenarioId, seed: t.seed, mirror: t.mirror, win: o !== undefined && o.winner === t.candidateSide, capped: o?.capped === true, failed: o === undefined };
    if (defenderMode && arm === 'v5' && o !== undefined) {
      g.winner = o.winner;
      g.steps = o.steps;
    }
    const m = measures.get(key);
    if (arm === measureArm && m !== undefined) {
      const enemy = Object.keys(t.bots).find((s) => s !== t.candidateSide)!;
      g.measures = { ownCvpLost: m.cvpLost[t.candidateSide] ?? 0, enemyBrokenEnd: m.brokenEnd[enemy] ?? 0 };
    }
    return g;
  };
  const arms: ArmId[] = ['v1', 'v2', 'v3', 'v4', 'v5', 'v6'];
  const outcomesOf = (bot: string, arm: ArmId): GameOutcome[] => plan.armTasks(bot, arm).map((t) => outcomeOf(t, arm));
  const gamesOf = (bot: string): GamesCount => {
    const keys = new Set<string>();
    for (const arm of arms) for (const t of plan.armTasks(bot, arm)) keys.add(keyOf(t));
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

  const defaults = DEFAULT_PARAMS2 as unknown as Record<string, number>;
  const defaultGames = gamesOf('default');
  const reports: (CandidateReport | DefenderCandidateReport)[] = candidates.map((c) => {
    const games = gamesOf(c.hash);
    const evidence: CandidateEvidence = {
      v1: pairOf(plan, c.hash, 'v1', outcomesOf),
      v2: pairOf(plan, c.hash, 'v2', outcomesOf),
      v3: pairOf(plan, c.hash, 'v3', outcomesOf),
      v4: pairOf(plan, c.hash, 'v4', outcomesOf),
      v5: pairOf(plan, c.hash, 'v5', outcomesOf),
      v6: pairOf(plan, c.hash, 'v6', outcomesOf),
      canaries: [...opts.canaries],
      swallowedErrors: games.swallowedErrors,
      cappedGames: games.capped,
      defaultFailed: defaultGames.failed,
      defaultCapped: defaultGames.capped,
      candidateFailed: games.failed,
    };
    const evalOpts = { seed: `${opts.prefix}|${c.hash}`, resamples: opts.resamples };
    const verdicts = defenderMode ? evaluateDefenderCandidate(evidence, evalOpts) : evaluateCandidate(evidence, evalOpts);
    const genes: GeneDelta[] = (opts.space?.genes ?? []).flatMap((g) => {
      const value = (c.overrides[g.name] ?? defaults[g.name]) as number;
      return value === defaults[g.name] ? [] : [{ name: g.name, default: defaults[g.name]!, value, lo: g.lo, hi: g.hi, move: (value - defaults[g.name]!) / (g.hi - g.lo) }];
    });
    return {
      rank: c.rank,
      hash: c.hash,
      spec: c.spec,
      source: c.source,
      overrides: c.overrides,
      params: mergeParams2(c.overrides as Partial<Heuristic2Params>),
      genes,
      games,
      verdicts,
      verdict: verdicts.verdict,
      accepted: verdicts.accepted,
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
    } as CandidateReport | DefenderCandidateReport;
  });

  const accepted = reports.filter((r) => r.accepted).map((r) => r.hash);
  const summary = accepted.length > 0 ? `accepted: ${accepted.join(', ')}` : 'no accepted improvement';
  const file = {
    version: 1,
    ...(defenderMode ? { mode: 'defender' as const } : {}),
    run: { ...manifest, endedAt: new Date().toISOString() },
    campaign: opts.campaign,
    config: {
      seedPrefix: opts.prefix,
      record: opts.record,
      maxSteps: opts.maxSteps,
      taskTimeoutMs: opts.taskTimeoutMs,
      workers: opts.workers,
      resamples: opts.resamples,
      thresholds: defenderMode ? DEFENDER_THRESHOLDS : THRESHOLDS,
      armSeeds: Object.fromEntries(plan.arms.map((a) => [a.id, a.seeds])) as Record<ArmId, number>,
      ...(strongAttacker !== undefined ? { strongAttacker } : {}),
    },
    canaries: [...opts.canaries],
    canarySource: opts.canarySource,
    ...(opts.canaryAdvisory !== undefined ? { canaryAdvisory: opts.canaryAdvisory } : {}),
    plan: { perArm: plan.perArm, uniquePerBot: plan.uniquePerBot, totalGames: plan.totalGames, estCoreSeconds: plan.estCoreSeconds },
    default: { hash: vectorHash({}), spec: 'heuristic2', games: defaultGames },
    candidates: reports,
    accepted,
    summary,
  } as ValidationFile | DefenderValidationFile;
  writeAtomic(join(opts.outDir, 'validation.json'), `${JSON.stringify(file, null, 2)}\n`);
  writeManifest(opts.outDir, { ...manifest, endedAt: file.run.endedAt }, null);
  if (opts.reportPath !== undefined) {
    mkdirSync(dirname(opts.reportPath), { recursive: true });
    writeFileSync(opts.reportPath, renderValidationReport(file));
  }
  log(summary);
  return file;
}

function pairOf(plan: Plan, hash: string, arm: ArmId, outcomesOf: (bot: string, arm: ArmId) => GameOutcome[]): ArmPair {
  return { cand: outcomesOf(hash, arm), def: outcomesOf('default', arm) };
}
