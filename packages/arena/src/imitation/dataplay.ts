import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fingerprintOf, taskKey } from '../play';
import { doneKeys, runTasks as poolRunTasks } from '../pool';
import { toRunRef, writeManifest, type RunManifest } from '../provenance';
import { forEachRecord, gameFiles, type RecordMode } from '../record';
import { assertImitationPrefix } from '../seedPrefixes';
import { MIN_TIMEOUT_MS } from '../search/calibrateRun';
import { writeAtomic } from '../tune/run';
import type { ImitationConfig } from './config';
import type { ImitationEstimate, ImitationPlan } from './plan';

/**
 * The run of the imitation data play (R5, IME-001): plays the games of the plan (the teacher on both seats against the default
 * Heuristic 2, on the 14 scenarios, from `r5trn` seeds, each plain and mirrored) through the arena's worker pool and record
 * writer, into one directory that holds
 *
 *   games-NNNN.jsonl.gz   the game records (written by the pool, `--record actions`): bots with name, version and parameters, the
 *                         scenario, the seed, every action and the checkpoint hashes (the games replay exactly), the run reference
 *   run.json, diffs/      the provenance of the run: the command, the parameters, the git and engine commits, the local diff
 *                         (the earlier invocations stay in `previousRuns`)
 *   imitation-play.json   the teacher, the plan, the budget and estimate, and what was played
 *
 * A rerun of the same directory plays only the games that have no record yet. Nothing is played or written when a refusal applies
 * (seed prefix, engine pin, watchdog, a directory of another teacher, engine, `--max-steps` or `--record`).
 */

/** A refusal of the run before any game is played (seed prefix, watchdog, engine pin, a directory of another run, a teacher that cannot be told from the opponent): exit code 2. */
export class ImitationPlayRefusal extends Error {}

export interface ImitationPlayOptions {
  outDir: string;
  /** Seed prefix of the games (`r5trn`); must be the one of the plan. */
  prefix: string;
  workers: number;
  maxSteps: number;
  /** Wall-clock limit per game; above the 300 core-second line of the R3 calibration, so that a slow game is never censored. */
  taskTimeoutMs: number;
  record: RecordMode;
  config: ImitationConfig;
  plan: ImitationPlan;
  estimate: ImitationEstimate;
}

export interface ImitationPlayDeps {
  /** The pool entry; tests inject a stub. Default: the real `runTasks`. */
  runTasks?: typeof poolRunTasks;
  manifest: RunManifest;
  /** The dirty diff of the arena repository, stored at `manifest.diffFile`. */
  diff?: string | null;
  /** The engine as it is now. */
  engine: { commit: string | null; dirty: boolean };
  /** The fingerprint (`id@version#paramsHash`) a bot spec resolves to. Default: the arena's. */
  fingerprint?: (spec: string) => string;
  log?(message: string): void;
}

export interface ImitationFailure {
  key: string;
  scenario: string;
  seed: string;
  mirror: boolean;
  reason: 'error' | 'crash' | 'timeout';
  error: string;
}

export interface ImitationPlayResult {
  /** Distinct games of the plan. */
  planned: number;
  /** Games that already had a record before this invocation. */
  alreadyPlayed: number;
  /** Records written by this invocation. */
  played: number;
  /** Games of the plan that still have no record (they count as not played; the same --out is run again to play them). */
  failed: ImitationFailure[];
  /** Core-seconds of every record of the plan on disk (the record's wall ms in its worker / 1000), earlier invocations included. */
  coreSeconds: number;
}

/** Refuses an engine that is not the clean commit the data play is pinned to (IME-001): the features and the replays depend on it. */
export function checkImitationEngine(engine: { commit: string | null; dirty: boolean }, pin: string): void {
  if (engine.commit === null) throw new ImitationPlayRefusal('cannot read the engine commit: the data play runs on a recorded engine commit');
  const same = engine.commit === pin || (pin.length >= 7 && engine.commit.startsWith(pin));
  if (!same) throw new ImitationPlayRefusal(`the engine is at ${engine.commit}, the experiment config is pinned to ${pin}: the data play and the extraction run at one engine pin, so the engine must be at ${pin}`);
  if (engine.dirty) throw new ImitationPlayRefusal(`the engine working tree is dirty (it must be the recorded commit ${engine.commit} itself)`);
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
 * Refuses to add games to a directory that was played another way: by another kind of command, with another teacher, engine
 * commit, `--max-steps` or `--record`. The records would not be comparable (and a mixed teacher would corrupt the dataset).
 */
export function checkImitationOutDir(outDir: string, now: { engineCommit: string | null; maxSteps: number; record: RecordMode; teacherSpec: string }): Partial<RunManifest> | null {
  const previous = readJsonIfExists(join(outDir, 'run.json')) as (Partial<RunManifest> & { previousRuns?: unknown[] }) | null;
  if (previous === null) return null;
  const params = (previous.params ?? {}) as { mode?: unknown; maxSteps?: unknown; record?: unknown; teacher?: { spec?: unknown } };
  if (params.mode !== 'imitation-play') throw new ImitationPlayRefusal(`${outDir} holds the run of another kind of command (mode ${JSON.stringify(params.mode ?? null)}), not of imitation-play: use a new --out`);
  const earlierEngine = previous.engineGit?.commit ?? null;
  if (earlierEngine !== null && earlierEngine !== now.engineCommit) throw new ImitationPlayRefusal(`${outDir} holds games played with another engine commit (${earlierEngine}, now ${String(now.engineCommit)}): use a new --out`);
  if (params.maxSteps !== undefined && params.maxSteps !== now.maxSteps) throw new ImitationPlayRefusal(`${outDir} was played with --max-steps ${String(params.maxSteps)}, not ${now.maxSteps}: games with another cap are not comparable; use the same value or a new --out`);
  if (params.record !== undefined && params.record !== now.record) throw new ImitationPlayRefusal(`${outDir} was recorded with --record ${String(params.record)}, not ${now.record}: use the same value or a new --out`);
  if (params.teacher?.spec !== undefined && params.teacher.spec !== now.teacherSpec) throw new ImitationPlayRefusal(`${outDir} holds games of the teacher ${String(params.teacher.spec)}, not ${now.teacherSpec}: a dataset has one teacher; use a new --out`);
  return previous;
}

/**
 * Plays the games of the plan that have no record in `outDir` yet and writes `imitation-play.json`. Refuses, before anything is
 * written or played, a seed prefix that is not `r5trn*`, a watchdog at or under 300 s, an engine that is dirty or not the
 * config's pin, and a reused directory of another run.
 */
export async function runImitationPlay(opts: ImitationPlayOptions, deps: ImitationPlayDeps): Promise<ImitationPlayResult> {
  const log = deps.log ?? (() => {});
  const run = deps.runTasks ?? poolRunTasks;
  const fingerprint = deps.fingerprint ?? ((spec: string) => fingerprintOf(spec, undefined));

  try {
    assertImitationPrefix(opts.prefix, 'imitation-play');
  } catch (e) {
    throw new ImitationPlayRefusal((e as Error).message);
  }
  if (opts.prefix !== opts.plan.prefix) throw new ImitationPlayRefusal(`the plan was built for the seed prefix ${opts.plan.prefix}, not ${opts.prefix}`);
  if (opts.taskTimeoutMs <= MIN_TIMEOUT_MS) throw new ImitationPlayRefusal(`--timeout-ms ${opts.taskTimeoutMs} is not above ${MIN_TIMEOUT_MS} ms (the 300 core-second line of the calibration): a watchdog at or below it would censor a slow game`);
  checkImitationEngine(deps.engine, opts.config.enginePin);
  const previous = checkImitationOutDir(opts.outDir, { engineCommit: deps.engine.commit, maxSteps: opts.maxSteps, record: opts.record, teacherSpec: opts.config.teacher.spec });

  const fingerprints: Record<string, string> = {};
  for (const t of opts.plan.games) for (const spec of Object.values(t.bots)) fingerprints[spec] ??= fingerprint(spec);
  if (fingerprints[opts.config.teacher.spec] === fingerprints['heuristic2']) {
    throw new ImitationPlayRefusal(`the teacher ${opts.config.teacher.id} resolves to the default parameters of heuristic2 (the engine does not build the bot the spec names): it cannot be told apart from the opponent`);
  }

  // ---- provenance (the earlier invocations of this directory are kept)
  mkdirSync(opts.outDir, { recursive: true });
  const prev = previous as (Partial<RunManifest> & { previousRuns?: unknown[] }) | null;
  const previousRuns = [...(prev?.previousRuns ?? []), ...(prev?.id !== undefined ? [{ id: prev.id, command: prev.command, startedAt: prev.startedAt, endedAt: prev.endedAt, git: prev.git, engineGit: prev.engineGit }] : [])];
  const manifest: RunManifest & { previousRuns?: unknown[] } = {
    ...deps.manifest,
    params: {
      ...deps.manifest.params,
      mode: 'imitation-play',
      seedPrefix: opts.prefix,
      record: opts.record,
      maxSteps: opts.maxSteps,
      taskTimeoutMs: opts.taskTimeoutMs,
      workers: opts.workers,
      seedsPerScenario: opts.plan.seedsPerScenario,
      budgetCoreSeconds: opts.config.budgetCoreSeconds,
      config: opts.config.file,
      teacher: opts.config.teacher,
    },
    ...(previousRuns.length > 0 ? { previousRuns } : {}),
  };
  writeManifest(opts.outDir, manifest, deps.diff ?? null);

  // ---- what the directory already holds
  const keyOf = new Map(opts.plan.games.map((t) => [t, taskKey(t, fingerprints)] as const));
  const wanted = new Set(keyOf.values());
  const done = new Set([...doneKeys(opts.outDir)].filter((k) => wanted.has(k)));
  log(`imitation-play: ${wanted.size} games planned; ${done.size} already played`);

  const failedNow = new Map<string, { reason: ImitationFailure['reason']; error: string }>();
  const result = await run([...opts.plan.games], {
    workers: opts.workers,
    outDir: opts.outDir,
    run: toRunRef(deps.manifest),
    record: opts.record,
    maxSteps: opts.maxSteps,
    taskTimeoutMs: opts.taskTimeoutMs,
    fingerprints,
    done,
    onProgress: (n, total) => {
      if (n === total || n % 50 === 0) log(`imitation-play: ${n} of ${total} games settled`);
    },
  });
  for (const f of result.failed) failedNow.set(f.key, { reason: f.reason, error: f.error });

  // ---- what the records on disk say now
  const recorded = new Map<string, number>();
  for (const file of gameFiles(opts.outDir)) {
    forEachRecord(join(opts.outDir, file), (rec) => {
      if (wanted.has(rec.key) && !recorded.has(rec.key)) recorded.set(rec.key, rec.ms / 1000);
    });
  }
  const failed: ImitationFailure[] = [];
  const seen = new Set<string>();
  for (const [t, key] of keyOf) {
    if (recorded.has(key) || seen.has(key)) continue;
    seen.add(key);
    const f = failedNow.get(key);
    failed.push({ key, scenario: t.scenarioId, seed: t.seed, mirror: t.mirror, reason: f?.reason ?? 'error', error: f?.error ?? 'no record and no failure was reported' });
  }
  if (failed.length > 0) log(`imitation-play: ${failed.length} games have no record (they are not in the dataset): run the same command again with the same --out to play them`);
  const out: ImitationPlayResult = { planned: wanted.size, alreadyPlayed: done.size, played: result.written, failed, coreSeconds: [...recorded.values()].reduce((a, b) => a + b, 0) };

  const endedAt = new Date().toISOString();
  writeAtomic(
    join(opts.outDir, 'imitation-play.json'),
    `${JSON.stringify(
      {
        version: 1,
        mode: 'imitation-play',
        teacher: opts.config.teacher,
        config: opts.config.file,
        record: opts.record,
        maxSteps: opts.maxSteps,
        engine: { commit: deps.engine.commit, pin: opts.config.enginePin },
        plan: { prefix: opts.plan.prefix, seedsPerScenario: opts.plan.seedsPerScenario, scenarios: opts.plan.scenarios, games: opts.plan.games.length, perGroup: opts.plan.perGroup },
        budgetCoreSeconds: opts.config.budgetCoreSeconds,
        estimate: opts.estimate,
        result: { planned: out.planned, alreadyPlayed: out.alreadyPlayed, played: out.played, failed: failed.length, coreSeconds: out.coreSeconds },
        failures: failed,
        runId: deps.manifest.id,
        endedAt,
      },
      null,
      2,
    )}\n`,
  );
  writeManifest(opts.outDir, { ...manifest, endedAt }, null);
  return out;
}
