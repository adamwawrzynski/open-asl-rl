import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { loadavg as osLoadavg } from 'node:os';
import { join, resolve } from 'node:path';
import { loadImitationModel, type ImitationModel } from '@asl/bots';
import { fingerprintOf, taskKey } from '../play';
import { doneKeys, runTasks as poolRunTasks } from '../pool';
import { toRunRef, writeManifest, type RunManifest } from '../provenance';
import { forEachRecord, gameFiles } from '../record';
import { CALIBRATION_SCENARIOS } from '../search/calibration';
import { MIN_TIMEOUT_MS } from '../search/calibrateRun';
import { assertImitationPrefix } from '../seedPrefixes';
import { writeAtomic } from '../tune/run';
import { encodeVariant } from '../variant';
import type { ImitationConfig } from './config';
import {
  COST_ARMS,
  DecisionSamplesError,
  crossCheck,
  missingPositions,
  parseDecisionSamples,
  planCostGames,
  renderCostReport,
  summarizeCost,
  summarizeDecisions,
  type CostGame,
  type CostPlan,
  type CostRatios,
  type CrossCheckRow,
  type DecisionSamples,
} from './cost';
import { ImitationPlayRefusal, checkImitationEngine } from './dataplay';

/**
 * `arena imitation-cost` (IME-003, IMP-005): the single-worker cost pass. Plays one full game per arm (the student, default Heuristic 2, the teacher of
 * the config), scenario of the five calibration scenarios and seed `r5cost-k`, all as the attacker against the default Heuristic 2 defender, through the
 * pool with ONE worker and the arena's record writer; the cost of a game is the record's `ms / 1000`. A rerun on the same `--out` plays only the games
 * without a record. The report holds the median and the p90 per arm, the cost ratios, the machine load average before and after, the per-decision
 * milliseconds of the fork's timer when its samples file is given, and the cross-check with the acceptance games when their ratios are given.
 *
 * The pass is INCOMPLETE (exit code 1, no cost ratio) while a game of the plan has no record: every arm must hold the same scenarios and seeds.
 */
export class ImitationCostRefusal extends Error {}

export interface ImitationCostOptions {
  outDir: string;
  config: ImitationConfig;
  /** The student's `model.json`. */
  modelPath: string;
  seeds: number;
  prefix: string;
  maxSteps: number;
  taskTimeoutMs: number;
  /** The samples file of the fork's per-decision timer. */
  decisionSamples?: string;
  /** `--no-decision-samples`: the per-decision numbers are explicitly skipped (exactly one of this and `decisionSamples` is required). */
  noDecisionSamples?: boolean;
  /** The cost ratios of the acceptance games (`{ studentOverTeacher, studentOverH2 }`) for the cross-check. */
  acceptanceRatios?: string;
  commandLine: string;
}

export interface ImitationCostDeps {
  runTasks?: typeof poolRunTasks;
  manifest: RunManifest;
  diff?: string | null;
  engine: { commit: string | null; dirty: boolean };
  /** `os.loadavg`; read before the games and after them. */
  loadavg?: () => number[];
  log?(message: string): void;
}

export interface ImitationCostResult {
  /** 0 for a complete pass, 1 for an incomplete one. */
  exitCode: 0 | 1;
  complete: boolean;
  reportPath: string;
  summaryPath: string;
  played: number;
  alreadyPlayed: number;
}

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

function readJson(path: string, what: string): unknown {
  if (!existsSync(path)) throw new ImitationCostRefusal(`${what} ${path} does not exist`);
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new ImitationCostRefusal(`${what} ${path} cannot be read as JSON (${(e as Error).message})`);
  }
}

function readModel(path: string): ImitationModel {
  try {
    return loadImitationModel(readJson(path, '--model'));
  } catch (e) {
    if (e instanceof ImitationCostRefusal) throw e;
    throw new ImitationCostRefusal(`--model ${path}: ${(e as Error).message}`);
  }
}

function readAcceptanceRatios(path: string): CostRatios {
  const doc = readJson(path, '--acceptance-ratios');
  const num = (k: string): number | null => {
    if (!isRecord(doc) || !(k in doc)) throw new ImitationCostRefusal(`--acceptance-ratios ${path}: "${k}" is missing (the file is { studentOverTeacher, studentOverH2 })`);
    const v = doc[k];
    if (v === null) return null;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new ImitationCostRefusal(`--acceptance-ratios ${path}: "${k}" must be a non-negative number or null, got ${JSON.stringify(v)}`);
    return v;
  };
  return { studentOverTeacher: num('studentOverTeacher'), studentOverH2: num('studentOverH2') };
}

function readDecisionSamples(path: string, model: ImitationModel, pin: string): DecisionSamples {
  let samples: DecisionSamples;
  try {
    samples = parseDecisionSamples(readJson(path, '--decision-samples'));
  } catch (e) {
    if (e instanceof DecisionSamplesError) throw new ImitationCostRefusal(`--decision-samples ${path}: ${e.message}`);
    throw e;
  }
  if (samples.modelHash !== model.hash) throw new ImitationCostRefusal(`--decision-samples ${path}: the samples were timed with the model ${samples.modelHash}, not the student model ${model.hash} of --model`);
  const same = samples.enginePin === pin || (pin.length >= 7 && samples.enginePin.startsWith(pin));
  if (!same) throw new ImitationCostRefusal(`--decision-samples ${path}: the samples were timed with the engine at ${samples.enginePin}, the experiment config is pinned to ${pin}`);
  return samples;
}

/** Refuses to add games to a directory that was played another way: by another kind of command, with another student model, engine commit or step limit. */
function checkCostOutDir(outDir: string, now: { engineCommit: string | null; maxSteps: number; studentSpec: string }): (Partial<RunManifest> & { previousRuns?: unknown[] }) | null {
  const path = join(outDir, 'run.json');
  if (!existsSync(path)) return null;
  let previous: (Partial<RunManifest> & { previousRuns?: unknown[] }) | null = null;
  try {
    previous = JSON.parse(readFileSync(path, 'utf8')) as Partial<RunManifest> & { previousRuns?: unknown[] };
  } catch {
    return null;
  }
  const params = (previous.params ?? {}) as { mode?: unknown; maxSteps?: unknown; studentSpec?: unknown };
  if (params.mode !== 'imitation-cost') throw new ImitationCostRefusal(`${outDir} holds the run of another kind of command (mode ${JSON.stringify(params.mode ?? null)}), not of imitation-cost: use a new --out`);
  const earlier = previous.engineGit?.commit ?? null;
  if (earlier !== null && earlier !== now.engineCommit) throw new ImitationCostRefusal(`${outDir} holds games played with another engine commit (${earlier}, now ${String(now.engineCommit)}): use a new --out`);
  if (params.maxSteps !== undefined && params.maxSteps !== now.maxSteps) throw new ImitationCostRefusal(`${outDir} was played with --max-steps ${String(params.maxSteps)}, not ${now.maxSteps}: games with another cap are not comparable; use the same value or a new --out`);
  if (params.studentSpec !== undefined && params.studentSpec !== now.studentSpec) throw new ImitationCostRefusal(`${outDir} holds the games of another student model (${String(params.studentSpec)}), not of ${now.studentSpec}: a cost pass has one student; use a new --out`);
  return previous;
}

/** The plan as text (`--plan-only`, and printed before a run). */
export function formatCostPlan(plan: CostPlan, o: { seeds: number; prefix: string; teacherId: string }): string {
  const L: string[] = [];
  L.push(`imitation cost pass plan (IME-003): seed prefix ${o.prefix} (seeds ${Array.from({ length: o.seeds }, (_, k) => `${o.prefix}-${k}`).join(', ')}), plain, LOS grid, ONE worker`);
  L.push(`${plan.games.length} games: ${COST_ARMS.length} arms x ${CALIBRATION_SCENARIOS.length} scenarios (${CALIBRATION_SCENARIOS.join(', ')}) x ${o.seeds} seeds, each arm the scenario attacker against the default heuristic2 defender`);
  L.push(`  student  ${plan.specs.student}`);
  L.push(`  default  ${plan.specs.h2}`);
  L.push(`  teacher  ${plan.specs.teacher} (${o.teacherId})`);
  L.push('run it after every other timed job on the machine has finished (IME-003)');
  return `${L.join('\n')}\n`;
}

/** The student's spec: the `imit` variant of the model file. */
export function studentSpecOf(modelPath: string): string {
  return encodeVariant('imit', { model: resolve(modelPath) });
}

/** Plays the games of the cost pass that have no record, and writes the report and the summary. Throws `ImitationCostRefusal` (exit 2) before any game is played. */
export async function runImitationCost(opts: ImitationCostOptions, deps: ImitationCostDeps, io: { stdout: { write(s: string): unknown } }): Promise<ImitationCostResult> {
  const log = deps.log ?? (() => {});
  const run = deps.runTasks ?? poolRunTasks;
  const loadavg = deps.loadavg ?? osLoadavg;
  const outDir = resolve(opts.outDir);
  const modelPath = resolve(opts.modelPath);

  // ---- everything that can be refused, before any game
  try {
    assertImitationPrefix(opts.prefix, 'imitation-cost');
  } catch (e) {
    throw new ImitationCostRefusal((e as Error).message);
  }
  if (opts.taskTimeoutMs <= MIN_TIMEOUT_MS) throw new ImitationCostRefusal(`--timeout-ms ${opts.taskTimeoutMs} is not above ${MIN_TIMEOUT_MS} ms (the 300 core-second line of the calibration): a watchdog at or below it would censor a slow game`);
  try {
    checkImitationEngine(deps.engine, opts.config.enginePin);
  } catch (e) {
    if (e instanceof ImitationPlayRefusal) throw new ImitationCostRefusal(e.message);
    throw e;
  }
  if (opts.decisionSamples !== undefined && opts.noDecisionSamples === true) throw new ImitationCostRefusal('give --decision-samples or --no-decision-samples, not both');
  if (opts.decisionSamples === undefined && opts.noDecisionSamples !== true) {
    throw new ImitationCostRefusal('the report needs the per-decision milliseconds of IMP-005: give --decision-samples <samples.json> (the output of the fork timer eval/imit-cost.eval.ts), or --no-decision-samples to skip them explicitly');
  }
  const loadStarted = performance.now();
  const model = readModel(modelPath);
  const modelLoadMs = performance.now() - loadStarted;
  const samples = opts.decisionSamples === undefined ? null : readDecisionSamples(resolve(opts.decisionSamples), model, opts.config.enginePin);
  const acceptance = opts.acceptanceRatios === undefined ? null : readAcceptanceRatios(resolve(opts.acceptanceRatios));
  let plan: CostPlan;
  try {
    plan = planCostGames({ prefix: opts.prefix, seeds: opts.seeds, studentSpec: studentSpecOf(modelPath), teacherSpec: opts.config.teacher.spec });
  } catch (e) {
    throw new ImitationCostRefusal((e as Error).message);
  }
  const previous = checkCostOutDir(outDir, { engineCommit: deps.engine.commit, maxSteps: opts.maxSteps, studentSpec: plan.specs.student });

  // ---- provenance (the earlier invocations of this directory are kept)
  mkdirSync(outDir, { recursive: true });
  const fingerprints: Record<string, string> = {};
  for (const t of plan.games) for (const spec of Object.values(t.bots)) fingerprints[spec] ??= fingerprintOf(spec, undefined);
  const previousRuns = [...(previous?.previousRuns ?? []), ...(previous?.id !== undefined ? [{ id: previous.id, command: previous.command, startedAt: previous.startedAt, endedAt: previous.endedAt, git: previous.git, engineGit: previous.engineGit }] : [])];
  const manifest: RunManifest & { previousRuns?: unknown[] } = {
    ...deps.manifest,
    params: {
      ...deps.manifest.params,
      mode: 'imitation-cost',
      seedPrefix: opts.prefix,
      seeds: opts.seeds,
      maxSteps: opts.maxSteps,
      taskTimeoutMs: opts.taskTimeoutMs,
      workers: 1,
      studentSpec: plan.specs.student,
      modelHash: model.hash,
      teacher: opts.config.teacher,
      config: opts.config.file,
    },
    ...(previousRuns.length > 0 ? { previousRuns } : {}),
  };
  writeManifest(outDir, manifest, deps.diff ?? null);

  // ---- the games
  const keyOf = new Map(plan.games.map((t) => [t, taskKey(t, fingerprints)] as const));
  const wanted = new Set(keyOf.values());
  const done = new Set([...doneKeys(outDir)].filter((k) => wanted.has(k)));
  const loadBefore = loadavg();
  log(`imitation-cost: ${wanted.size} games planned; ${done.size} already played; load average ${loadBefore.map((x) => x.toFixed(2)).join(', ')}`);
  const result = await run([...plan.games], {
    workers: 1,
    outDir,
    run: toRunRef(deps.manifest),
    record: 'actions',
    maxSteps: opts.maxSteps,
    taskTimeoutMs: opts.taskTimeoutMs,
    fingerprints,
    done,
    onProgress: (n, total) => {
      if (n === total || n % 10 === 0) log(`imitation-cost: ${n} of ${total} games settled`);
    },
  });
  const loadAfter = loadavg();

  // ---- what the records say now
  const recorded = new Map<string, { ms: number; capped: boolean }>();
  for (const file of gameFiles(outDir)) {
    forEachRecord(join(outDir, file), (rec) => {
      if (wanted.has(rec.key) && !recorded.has(rec.key)) recorded.set(rec.key, { ms: rec.ms, capped: rec.capped });
    });
  }
  const games: CostGame[] = [];
  for (const t of plan.games) {
    const rec = recorded.get(keyOf.get(t)!);
    if (rec !== undefined) games.push({ arm: plan.armOf(t), scenario: t.scenarioId, seed: t.seed, coreSeconds: rec.ms / 1000, capped: rec.capped });
  }
  const incomplete = missingPositions(games, { scenarios: CALIBRATION_SCENARIOS, seeds: opts.seeds, prefix: opts.prefix });
  const complete = incomplete.length === 0;
  const summary = summarizeCost(games);
  const ratios: CostRatios = complete ? summary.ratios : { studentOverTeacher: null, studentOverH2: null };
  const cross: CrossCheckRow[] | null = acceptance === null ? null : crossCheck(ratios, acceptance);
  const decisions = samples === null ? null : summarizeDecisions(samples);

  // ---- outputs
  const reportPath = join(outDir, 'imitation-cost.md');
  const summaryPath = join(outDir, 'imitation-cost.json');
  const load = { before: loadBefore, after: loadAfter };
  const decisionsInfo = samples === null ? null : { path: resolve(opts.decisionSamples!), enginePin: samples.enginePin, loadavgBefore: samples.loadavgBefore, loadavgAfter: samples.loadavgAfter };
  writeAtomic(
    reportPath,
    renderCostReport({
      summary: { ...summary, ratios },
      specs: plan.specs,
      seeds: opts.seeds,
      prefix: opts.prefix,
      scenarios: CALIBRATION_SCENARIOS,
      load,
      enginePin: deps.engine.commit ?? opts.config.enginePin,
      modelHash: model.hash,
      modelPath,
      teacher: { id: opts.config.teacher.id, source: opts.config.teacher.source },
      decisions,
      decisionsInfo,
      decisionsSkipped: samples === null,
      modelLoadMs,
      crossCheck: cross,
      command: opts.commandLine,
      incomplete,
    }),
  );
  const armDoc = Object.fromEntries(
    COST_ARMS.map((arm) => [arm, { spec: plan.specs[arm], pooled: summary.arms[arm].pooled, perScenario: summary.arms[arm].perScenario, games: games.filter((g) => g.arm === arm).map((g) => ({ scenario: g.scenario, seed: g.seed, coreSeconds: g.coreSeconds, capped: g.capped })) }]),
  );
  writeAtomic(
    summaryPath,
    `${JSON.stringify(
      {
        schema: 1,
        complete,
        incomplete,
        command: opts.commandLine,
        seedPrefix: opts.prefix,
        seeds: opts.seeds,
        scenarios: [...CALIBRATION_SCENARIOS],
        enginePin: deps.engine.commit,
        modelHash: model.hash,
        modelPath,
        teacher: opts.config.teacher,
        load,
        arms: armDoc,
        ratios,
        decisions,
        decisionsSkipped: samples === null,
        modelLoad: { path: modelPath, ms: modelLoadMs },
        decisionSamples: samples === null ? null : { ...decisionsInfo, modelHash: samples.modelHash, config: samples.config, source: samples.source },
        crossCheck: cross,
        runId: deps.manifest.id,
      },
      null,
      2,
    )}\n`,
  );
  writeManifest(outDir, { ...manifest, endedAt: new Date().toISOString() }, null);

  const fmt = (x: number | null): string => (x === null ? 'n/a' : x.toFixed(4));
  io.stdout.write(
    `imitation-cost: ${games.length} of ${plan.games.length} games have a record (${result.written} played now, ${done.size} before); load average before ${loadBefore.map((x) => x.toFixed(2)).join(', ')}, after ${loadAfter.map((x) => x.toFixed(2)).join(', ')}\n` +
      COST_ARMS.map((a) => `  ${a}: median ${summary.arms[a].pooled.median.toFixed(3)} core-seconds, p90 ${summary.arms[a].pooled.p90.toFixed(3)}`).join('\n') +
      '\n',
  );
  if (complete) io.stdout.write(`student / teacher ${fmt(ratios.studentOverTeacher)}, student / default Heuristic 2 ${fmt(ratios.studentOverH2)}\n`);
  else io.stdout.write(`the pass is incomplete: ${incomplete.length} games have no record (the arms do not hold the same positions): run the same command again with the same --out to play them\n`);
  if (cross !== null) for (const c of cross) io.stdout.write(`cross-check ${c.name}: ${c.agrees === null ? 'not checkable' : c.agrees ? 'agrees' : 'DISAGREES'} (factor ${c.factor === null ? 'n/a' : c.factor.toFixed(3)})\n`);
  io.stdout.write(`model load (first, uncached): ${modelLoadMs.toFixed(1)} ms, reported apart from the games\n`);
  io.stdout.write(`wrote ${reportPath} and ${summaryPath}\n`);
  return { exitCode: complete ? 0 : 1, complete, reportPath, summaryPath, played: result.written, alreadyPlayed: done.size };
}

