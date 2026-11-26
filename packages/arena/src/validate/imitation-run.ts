import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { loadavg as osLoadavg } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadImitationModel, type SearchStats } from '@asl/bots';
import type { SideId } from '@asl/engine';
import type { GauntletTask } from '../gauntlet';
import { ImitationPlayRefusal, checkImitationEngine } from '../imitation/dataplay';
import { loadImitationConfig } from '../imitation/config';
import type { Teacher } from '../imitation/teacher';
import { fingerprintOf, taskKey } from '../play';
import { runTasks as poolRunTasks } from '../pool';
import { toRunRef, writeManifest, type RunManifest } from '../provenance';
import { forEachRecord, gameFiles, type RecordMode } from '../record';
import { MIN_TIMEOUT_MS } from '../search/calibrateRun';
import { IMITATION_ACCEPT_PREFIXES, assertImitationPrefix } from '../seedPrefixes';
import { DIAGNOSTICS_FILE, readStoredDiagnostics, type Diag } from '../tune/evaluate';
import { writeAtomic } from '../tune/run';
import { studentSpecOf } from '../imitation/costRun';
import { wilson } from './value-report';
import type { GamesCount } from './run';
import { IMITATION_SEEDS, buildImitationAcceptPlan, estimateImitationAcceptCoreSeconds, type ImitationArm, type ImitationGroupId, type ImitationSeeds, type TeacherKind } from './imitation-plan';
import { renderImitationReport } from './imitation-report';
import { IMITATION_THRESHOLDS, decideImitation, type ImitationDecision, type ImitationEvidence, type StudentIntegrity } from './imitation-verdicts';
import { SEARCH_SCENARIOS, searchCanaries } from './search-plan';
import { CANARY_SOURCE, type SearchConfig } from './search-run';
import { armRow, type ArmRow, type SearchGame } from './search-verdicts';


/**
 * The run of the acceptance of the imitation student (`arena validate --mode imitation`, IME-004, IME-005, IME-006): the games of the
 * plan played through the arena's worker pool into one output directory, resumable (a rerun of the same `--out` plays only the games
 * without a record), written as `validation.json` and a markdown report. The layout is that of the value validation:
 *
 *   games-NNNN.jsonl.gz   the game records (written by the pool)
 *   run.json, diffs/      the provenance of the run (the earlier invocations stay in `previousRuns`)
 *   validation.json       the result
 *
 * The cost of a game is the record's `ms` (its wall time in its worker) / 1000. A game without a record (failed, crashed, timed out)
 * is a PLACEHOLDER outcome in its arm: a non-win without cost, so the games of every arm keep their keys and pair.
 */

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

/** A refusal before any game is played or anything is written: the CLI reports it as a usage error (exit 2). */
export class ImitationValidationRefusal extends Error {}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

/** `experiments/r5-imitation.json` as far as the acceptance needs it: the frozen teacher, the pin, the student and the gate record. */
export interface ImitationAcceptConfig {
  file: string;
  teacher: Teacher;
  enginePin: string;
  /** The seed family the acceptance plays: `acceptSeedPrefix` of the file, `r5acc` (R5) when it has none, `r5bacc` for R5b (IMF-005). */
  acceptSeedPrefix: string;
  student: {
    /** As written in the file (relative to the RL repo root). */
    modelPath: string;
    /** The absolute path of the model: what the student's spec carries. */
    modelFile: string;
    modelHash: string;
    /** The sha256 of the `manifest.json` of the dataset the model was trained on (the model's own provenance says the same). */
    datasetHash: string;
  };
  gate: { file: string; decision: string; modelHash: string; datasetHash: string };
  /** The pin of `experiments/r4-value.json` when that file exists and has one. */
  r4: { file: string; enginePin: string } | null;
}

export interface LoadAcceptConfigOptions {
  /** The R3 config: its pin must equal the config's. */
  r3: SearchConfig;
  /** The RL repo root the model and gate paths are relative to. Default: this checkout. */
  repoRoot?: string;
  /** `experiments/r4-value.json`: compared when it exists. Default: `<repoRoot>/experiments/r4-value.json`. */
  r4Path?: string;
  /** The engine as it is now: when given, it must be the pin, clean. */
  engine?: { commit: string | null; dirty: boolean };
}

function readJson(path: string, what: string): unknown {
  if (!existsSync(path)) throw new Error(`${what} ${path} does not exist`);
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(`${what} ${path} is not valid JSON: ${(e as Error).message}`);
  }
}

/**
 * Reads and strictly validates the config of the acceptance (IME-004, "Refusals before any pool"): the frozen teacher (`loadImitationConfig`), the
 * `student` section (`modelPath`, `modelHash`, `datasetHash`, `gateRecord`, all strings), the optional `acceptSeedPrefix` (`r5acc`, the default, or `r5bacc`: the seed
 * family of the acceptance, IMF-005), the engine pin (equal to the pin of the R3 config and,
 * when that file exists and has one, of `experiments/r4-value.json`; clean and current when `engine` is given), the model (at the declared path,
 * loadable, with the declared hash and a provenance dataset hash equal to the declared one) and the gate record (a gate record that says `pass`,
 * made for this model file and this dataset). Every refusal names the file and the field.
 */
export function loadImitationAcceptConfig(path: string, o: LoadAcceptConfigOptions): ImitationAcceptConfig {
  const base = loadImitationConfig(path);
  const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  const repoRoot = o.repoRoot ?? REPO_ROOT;
  const s = raw['student'];
  if (!isObject(s)) throw new Error(`the experiment config ${path} has no "student": the model, its hash, the dataset hash and the gate record must be frozen there before the acceptance (IME-004)`);
  const str = (k: 'modelPath' | 'modelHash' | 'datasetHash' | 'gateRecord'): string => {
    const v = s[k];
    if (typeof v !== 'string' || v.length === 0) throw new Error(`the experiment config ${path}: student.${k} is missing or not a non-empty string (IME-004)`);
    return v;
  };
  const acceptSeedPrefix = raw['acceptSeedPrefix'] === undefined ? 'r5acc' : raw['acceptSeedPrefix'];
  if (typeof acceptSeedPrefix !== 'string' || !(IMITATION_ACCEPT_PREFIXES as readonly string[]).includes(acceptSeedPrefix)) {
    throw new Error(`the experiment config ${path}: acceptSeedPrefix must be ${IMITATION_ACCEPT_PREFIXES.map((p) => `"${p}"`).join(' or ')} (the seed family of the acceptance, default "r5acc"), got ${JSON.stringify(raw['acceptSeedPrefix'] ?? null)} (IMF-005)`);
  }
  const modelPath = str('modelPath');
  const modelHash = str('modelHash');
  const datasetHash = str('datasetHash');
  const gateRecord = str('gateRecord');

  const pin = base.enginePin;
  if (pin !== o.r3.enginePin) throw new Error(`the enginePin ${pin} of ${path} is not the engine pin ${o.r3.enginePin} of ${o.r3.file}: the experiments run at one engine pin (IME-004)`);
  const r4Path = o.r4Path ?? join(repoRoot, 'experiments', 'r4-value.json');
  let r4: ImitationAcceptConfig['r4'] = null;
  if (existsSync(r4Path)) {
    const r4Doc = readJson(r4Path, 'the experiment config');
    const r4Pin = isObject(r4Doc) ? r4Doc['enginePin'] : undefined;
    if (typeof r4Pin === 'string' && r4Pin.length > 0) {
      if (r4Pin !== pin) throw new Error(`the enginePin ${pin} of ${path} is not the engine pin ${r4Pin} of ${r4Path}: the registry is shared, every experiment config that exists carries the same pin (IME-004)`);
      r4 = { file: r4Path, enginePin: r4Pin };
    }
  }
  if (o.engine !== undefined) checkImitationEngineAsError(o.engine, pin);

  const modelFile = isAbsolute(modelPath) ? modelPath : resolve(repoRoot, modelPath);
  if (!existsSync(modelFile)) throw new Error(`the model ${modelPath} named by ${path} (student.modelPath) does not exist (looked for ${modelFile})`);
  const modelBytes = readFileSync(modelFile);
  let model: ReturnType<typeof loadImitationModel>;
  try {
    model = loadImitationModel(JSON.parse(modelBytes.toString('utf8')));
  } catch (e) {
    throw new Error(`the model ${modelFile} cannot be loaded: ${(e as Error).message}`);
  }
  if (model.hash !== modelHash) throw new Error(`the model ${modelFile} has hash ${model.hash}, the experiment config ${path} says student.modelHash ${modelHash}: the model is not the one the experiment was frozen with`);
  if (model.provenance.datasetHash !== datasetHash) {
    throw new Error(`the model ${modelFile} was trained on the dataset ${model.provenance.datasetHash}, the experiment config ${path} says student.datasetHash ${datasetHash}: the dataset hash differs`);
  }

  const gateFile = isAbsolute(gateRecord) ? gateRecord : resolve(repoRoot, gateRecord);
  if (!existsSync(gateFile)) throw new Error(`the gate record ${gateRecord} named by ${path} (student.gateRecord) does not exist (looked for ${gateFile}): the offline gate (arena imitation-gate) must have passed before the acceptance (IME-002, IME-004)`);
  const gate = readJson(gateFile, 'the gate record');
  if (!isObject(gate) || gate['schema'] !== 1) throw new Error(`the gate record ${gateFile} is not a gate record: schema must be 1, got ${JSON.stringify(isObject(gate) ? (gate['schema'] ?? null) : null)}`);
  const decision = typeof gate['decision'] === 'string' ? gate['decision'] : 'unknown';
  if (gate['pass'] !== true || decision !== 'pass') {
    throw new Error(`the gate record ${gateFile} says "${decision}"${gate['pass'] === true ? '' : ' (pass: not true)'}: a gate that did not pass stops the experiment, no acceptance game is played (IME-002, IME-004)`);
  }
  const gModel = gate['model'];
  const gData = gate['dataset'];
  if (!isObject(gModel) || gModel['hash'] !== modelHash) {
    throw new Error(`the gate record ${gateFile} was made for the model ${String(isObject(gModel) ? gModel['hash'] : null)}, not for ${modelHash} (student.modelHash): it is not the gate of this model`);
  }
  if (!isObject(gData) || gData['hash'] !== datasetHash) {
    throw new Error(`the gate record ${gateFile} was made on the dataset ${String(isObject(gData) ? gData['hash'] : null)}, not on ${datasetHash} (student.datasetHash): it is not the gate of this dataset`);
  }
  if (gModel['fileSha256'] !== sha256(modelBytes)) {
    throw new Error(`the gate record ${gateFile} evaluated a model file with sha256 ${String(gModel['fileSha256'])}, the file ${modelFile} has ${sha256(modelBytes)}: the model file changed after the gate`);
  }
  return { file: path, teacher: base.teacher, enginePin: pin, acceptSeedPrefix, student: { modelPath, modelFile, modelHash, datasetHash }, gate: { file: gateFile, decision, modelHash, datasetHash }, r4 };
}

function checkImitationEngineAsError(engine: { commit: string | null; dirty: boolean }, pin: string): void {
  try {
    checkImitationEngine(engine, pin);
  } catch (e) {
    if (e instanceof ImitationPlayRefusal) throw new Error(e.message);
    throw e;
  }
}

export interface ImitationValidateOptions {
  outDir: string;
  /** Seed prefix: `r5acc*`, or `r5bacc*` when `config.acceptSeedPrefix` names it. */
  prefix: string;
  workers: number;
  maxSteps: number;
  /** Wall-clock limit per game; must be above the 300 core-second line of the calibration, so that a slow game is never censored. */
  taskTimeoutMs: number;
  record: RecordMode;
  /** Bootstrap resamples. */
  resamples: number;
  r3: SearchConfig;
  config: ImitationAcceptConfig;
  /** Where to write the markdown report; none when absent. */
  reportPath?: string;
  /** Test hook: seeds per scenario of each group. */
  seeds?: Partial<ImitationSeeds>;
}

export interface ImitationValidateDeps {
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

export interface ImitationFailure {
  arm: string;
  group: ImitationGroupId;
  scenario: string;
  seed: string;
  mirror: boolean;
  reason: 'error' | 'crash' | 'timeout';
  error: string;
}

export interface ImitationArmRow extends ArmRow {
  group: ImitationGroupId;
  arm: ImitationArm['id'];
  label: string;
  spec: string;
  /** The arm kind, `student`, `h2` or `teacher`. */
  kind: ImitationArm['id'];
  /** Errors swallowed in the games of the arm: its `searchStats` plus the engine's `outcomeThrows`. */
  swallowedErrors: number;
  /** Decisions handed to Heuristic 2 (`searchStats.fallbacks`). */
  fallbacks: number;
  /** Actions the engine rejected (`dispatchErrors` of the games of the arm). */
  engineRejections: number;
}

export interface ImitationSeatStats {
  games: number;
  decisions: number;
  fallbacks: number;
  swallowedErrors: number;
  wallMs: number;
}

export interface LeaderRow {
  group: ImitationGroupId;
  /** The side the arm plays: `attacker` in ATT and PASS, `defender` in DEF. */
  side: 'attacker' | 'defender';
  /** `heuristic2` (the default Heuristic 2 on the other side) or `pass`. */
  opponent: 'heuristic2' | 'pass';
  /** null for the overall row. */
  scenario: string | null;
  arm: ImitationArm['id'];
  games: number;
  wins: number;
  winRate: number;
  wilsonLo: number;
  wilsonHi: number;
}

export type ImitationOutcome = 'accepted' | 'rejected' | 'insufficient data';

export interface ImitationValidationFile {
  version: 1;
  mode: 'imitation';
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
    seeds: ImitationSeeds;
    experimentConfig: { file: string };
    gateRecord: { file: string; decision: string; modelHash: string; datasetHash: string };
    r3Config: { file: string; primaryBudget: number; enginePin: string };
    r4Config: { file: string; enginePin: string } | null;
  };
  plan: { totalGames: number; perGroup: Record<ImitationGroupId, number>; perArm: Record<string, number>; estCoreSeconds: number | null; uncalibratedArms: number };
  canaries: { source: string; scenarios: string[] };
  loadAverage: { before: number[]; after: number[] };
  /** PC6: what the student's games counted; and the swallowed errors of the other arms (informational). */
  integrity: { student: StudentIntegrity; comparatorSwallowedErrors: number };
  /** Every arm in every group it plays: win rate with median and p90 core-seconds per game. */
  arms: ImitationArmRow[];
  student: {
    spec: string;
    fingerprint: string;
    /** The parameter hash of the fingerprint (`id@version#paramsHash`). */
    paramsHash: string;
    modelPath: string;
    modelFile: string;
    modelHash: string;
    datasetHash: string;
    games: GamesCount;
    searchStats: ImitationSeatStats;
  };
  teacher: { id: string; spec: string; kind: TeacherKind; reason: string; source: string; fingerprint: string };
  leaderboard: { overall: LeaderRow[]; perScenario: LeaderRow[] };
  decision: ImitationDecision;
  /** The cost ratios of the acceptance games (ATT medians, student over teacher and over the default H2): the exact keys `arena imitation-cost --acceptance-ratios` reads for the cross-check of IME-003; null when a median is unknown or zero. */
  studentOverTeacher: number | null;
  studentOverH2: number | null;
  /** The games without a record (never dropped). */
  failures: ImitationFailure[];
  outcome: ImitationOutcome;
  /** One line: what the run concluded. */
  summary: string;
}

interface Played {
  winner: SideId | null;
  capped: boolean;
  ms: number;
  stats: Omit<SeatTotals, 'games'> | null;
}
interface SeatTotals {
  games: number;
  decisions: number;
  fallbacks: number;
  swallowedErrors: number;
  wallMs: number;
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
 * What a reused output directory may hold: the result or the games of another kind of run are refused, and so is one whose earlier run used another
 * engine commit, `--max-steps`, `--record`, student spec or teacher. Returns the earlier manifest, if any.
 */
export function checkImitationAcceptOutDir(outDir: string, o: { engineCommit: string | null; maxSteps: number; record: RecordMode; studentSpec: string; teacherSpec: string }): (Partial<RunManifest> & { previousRuns?: unknown[] }) | null {
  const result = readJsonIfExists(join(outDir, 'validation.json'));
  const previous = readJsonIfExists(join(outDir, 'run.json')) as (Partial<RunManifest> & { previousRuns?: unknown[] }) | null;
  const earlier = (previous?.params ?? {}) as { mode?: unknown; maxSteps?: unknown; record?: unknown; studentSpec?: unknown; teacher?: unknown };
  if (result !== null && result['mode'] !== 'imitation') throw new Error(`${outDir} holds the result of another validation (${String(result['mode'])}, validation.json): the imitation acceptance does not mix with it; use a new --out`);
  if (previous !== null && earlier.mode !== 'imitation') throw new Error(`${outDir} holds the run of another kind of command (mode ${JSON.stringify(earlier.mode ?? null)}), not of the imitation acceptance: use a new --out`);
  const earlierEngine = previous?.engineGit?.commit ?? null;
  if (earlierEngine !== null && earlierEngine !== o.engineCommit) throw new Error(`${outDir} holds games played with another engine commit (${earlierEngine}, now ${String(o.engineCommit)}): use a new --out`);
  if (earlier.maxSteps !== undefined && earlier.maxSteps !== o.maxSteps) throw new Error(`${outDir} was played with --max-steps ${String(earlier.maxSteps)}, not ${o.maxSteps}: games with another cap are not comparable; use the same value or a new --out`);
  if (earlier.record !== undefined && earlier.record !== o.record) throw new Error(`${outDir} was recorded with --record ${String(earlier.record)}, not ${o.record}: use the same value or a new --out`);
  if (earlier.studentSpec !== undefined && earlier.studentSpec !== o.studentSpec) throw new Error(`${outDir} holds the games of another student (${String(earlier.studentSpec)}), not of ${o.studentSpec}: an acceptance has one student; use a new --out`);
  if (earlier.teacher !== undefined && earlier.teacher !== o.teacherSpec) throw new Error(`${outDir} holds the games of the teacher ${String(earlier.teacher)}, not ${o.teacherSpec}: an acceptance has one teacher; use a new --out`);
  return previous;
}

/** `student / reference` of two medians; null when either is unknown or the reference is not positive (the cost reader refuses nothing but a non-number). */
const ratioOf = (student: number, reference: number): number | null => (Number.isFinite(student) && Number.isFinite(reference) && reference > 0 ? student / reference : null);

const round2 = (xs: readonly number[]): number[] => xs.map((x) => Math.round(x * 100) / 100);

/**
 * Plays the games of the plan that have no record in `outDir` yet and judges them with `decideImitation` (IME-004, IME-005). Refuses, before anything
 * is written or played (an `ImitationValidationRefusal`): a seed prefix that is not the acceptance prefix of the config (`r5acc*`, or `r5bacc*` for R5b), a watchdog at or under 300 s, an engine that is not the
 * recorded pin or dirty, a config whose pin is not R3's, a reused directory of another kind of run, another engine, `--max-steps`, `--record`,
 * student or teacher, and a student whose spec resolves like the default Heuristic 2 or like the teacher (the engine would not be using the model).
 */
export async function runImitationValidation(opts: ImitationValidateOptions, deps: ImitationValidateDeps): Promise<ImitationValidationFile> {
  const log = deps.log ?? (() => {});
  const run = deps.runTasks ?? poolRunTasks;
  const fingerprint = deps.fingerprint ?? ((spec: string) => fingerprintOf(spec, undefined));
  const loadavg = deps.loadavg ?? (() => round2(osLoadavg()));
  const now = deps.now ?? (() => new Date());
  const { config } = opts;
  const studentSpec = studentSpecOf(config.student.modelFile);

  // every refusal below is an ImitationValidationRefusal (exit 2 in the CLI): nothing has been played or written yet
  const preflight = () => {
    assertImitationPrefix(opts.prefix, 'validate-imitation', config.acceptSeedPrefix);
    if (opts.taskTimeoutMs <= MIN_TIMEOUT_MS) {
      throw new Error(`--timeout-ms ${opts.taskTimeoutMs} is not above ${MIN_TIMEOUT_MS} ms (the 300 core-second line of the calibration): a watchdog at or below it would censor a slow game`);
    }
    if (config.enginePin !== opts.r3.enginePin) throw new Error(`the enginePin ${config.enginePin} of ${config.file} is not the engine pin ${opts.r3.enginePin} of ${opts.r3.file} (IME-004)`);
    checkImitationEngineAsError(deps.engine, config.enginePin);
    const plan = buildImitationAcceptPlan({ prefix: opts.prefix, acceptPrefix: config.acceptSeedPrefix, studentSpec, teacher: config.teacher, ...(opts.seeds !== undefined ? { seeds: opts.seeds } : {}) });
    const previous = checkImitationAcceptOutDir(opts.outDir, { engineCommit: deps.engine.commit, maxSteps: opts.maxSteps, record: opts.record, studentSpec: plan.arms[0]!.spec, teacherSpec: config.teacher.spec });
    const fingerprints: Record<string, string> = {};
    for (const t of plan.games) for (const spec of Object.values(t.bots)) fingerprints[spec] ??= fingerprint(spec);
    const student = plan.arms.find((a) => a.id === 'student')!;
    const teacher = plan.arms.find((a) => a.id === 'teacher')!;
    if (fingerprints[student.spec] === fingerprints['heuristic2']) throw new Error(`${student.label}: its spec resolves to the default parameters of heuristic2 (the engine does not build the bot the spec names)`);
    if (fingerprints[student.spec] === fingerprints[teacher.spec]) throw new Error(`${student.label}: its spec resolves to the same bot as the teacher ${config.teacher.id} (the engine does not use the model the spec names)`);
    return { previous, plan, fingerprints };
  };
  let pre: ReturnType<typeof preflight>;
  try {
    pre = preflight();
  } catch (e) {
    throw e instanceof ImitationValidationRefusal ? e : new ImitationValidationRefusal(e instanceof Error ? e.message : String(e));
  }
  const { previous, plan, fingerprints } = pre;
  const studentArm = plan.arms.find((a) => a.id === 'student')!;
  const teacherArm = plan.arms.find((a) => a.id === 'teacher')!;
  const studentFingerprint = fingerprints[studentArm.spec]!;

  // ---- provenance (the earlier invocations of this directory are kept)
  mkdirSync(opts.outDir, { recursive: true });
  const previousRuns = [...(previous?.previousRuns ?? []), ...(previous?.id !== undefined ? [{ id: previous.id, command: previous.command, startedAt: previous.startedAt, endedAt: previous.endedAt, git: previous.git, engineGit: previous.engineGit }] : [])];
  const manifest: RunManifest & { previousRuns?: unknown[] } = {
    ...deps.manifest,
    params: {
      ...deps.manifest.params,
      mode: 'imitation',
      maxSteps: opts.maxSteps,
      record: opts.record,
      seedPrefix: opts.prefix,
      studentSpec: studentArm.spec,
      modelFile: config.student.modelFile,
      modelHash: config.student.modelHash,
      datasetHash: config.student.datasetHash,
      teacher: config.teacher.spec,
      teacherId: config.teacher.id,
      primaryBudget: opts.r3.primaryBudget,
    },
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
  const failedNow = new Map<string, { reason: ImitationFailure['reason']; error: string }>();

  const readRecords = (): void => {
    for (const file of gameFiles(opts.outDir)) {
      forEachRecord(join(opts.outDir, file), (rec) => {
        if (!wantedKeys.has(rec.key) || played.has(rec.key)) return;
        const seats = Object.values(rec.searchStats ?? {}).filter((x): x is SearchStats => x !== undefined);
        const stats =
          seats.length === 0
            ? null
            : seats.reduce(
                (a, s) => ({ decisions: a.decisions + s.decisions, fallbacks: a.fallbacks + s.fallbacks, swallowedErrors: a.swallowedErrors + s.swallowedErrors, wallMs: a.wallMs + s.wallMs }),
                { decisions: 0, fallbacks: 0, swallowedErrors: 0, wallMs: 0 },
              );
        played.set(rec.key, { winner: rec.result?.winner ?? null, capped: rec.capped, ms: rec.ms, stats });
      });
    }
    for (const [key, d] of readStoredDiagnostics(diagnosticsPath)) if (wantedKeys.has(key) && !diag.has(key)) diag.set(key, d);
  };

  readRecords();
  log(`imitation acceptance: ${wantedKeys.size} games planned; ${[...wantedKeys].filter((k) => played.has(k)).length} already played`);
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
      if (done === total || done % 50 === 0) log(`imitation acceptance: ${done} of ${total} games settled`);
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
    log(`imitation acceptance: ${result.failed.length} failed games (${Object.entries(reasons).map(([r, n]) => `${r} ${n}`).join(', ')}): they count as non-wins; run the same command again to play them`);
  }
  readRecords();

  // ---- outcomes per game (a game without a record is a placeholder: a non-win without cost, so the keys pair)
  const gameOf = (t: GauntletTask): SearchGame => {
    const o = played.get(keyOf(t));
    return { scenario: t.scenarioId, seed: t.seed, mirror: t.mirror, win: o !== undefined && o.winner === t.candidateSide, capped: o?.capped === true, failed: o === undefined, coreSeconds: o === undefined ? null : o.ms / 1000 };
  };
  const gamesOf = (arm: ImitationArm['id'], group: ImitationGroupId): SearchGame[] => plan.armTasks(arm, group).map(gameOf);
  const uniqueKeys = (tasks: readonly GauntletTask[]): string[] => [...new Set(tasks.map(keyOf))];
  const swallowedOfKey = (k: string): number => (played.get(k)?.stats?.swallowedErrors ?? 0) + (diag.get(k)?.outcomeThrows ?? 0);
  const fallbacksOfKey = (k: string): number => played.get(k)?.stats?.fallbacks ?? 0;
  const rejectionsOfKey = (k: string): number => diag.get(k)?.dispatchErrors ?? 0;
  const sumOver = (arm: ImitationArm['id'], f: (k: string) => number): number => uniqueKeys(plan.gamesOfArm(arm)).reduce((s, k) => s + f(k), 0);
  const studentIntegrity: StudentIntegrity = { engineRejections: sumOver('student', rejectionsOfKey), fallbacks: sumOver('student', fallbacksOfKey), swallowedErrors: sumOver('student', swallowedOfKey) };

  const arms: ImitationArmRow[] = [];
  for (const g of plan.groups) {
    for (const id of g.armIds) {
      const arm = plan.arms.find((a) => a.id === id)!;
      const keys = uniqueKeys(plan.armTasks(id, g.id));
      arms.push({
        group: g.id,
        arm: id,
        label: arm.label,
        spec: arm.spec,
        kind: id,
        swallowedErrors: keys.reduce((s, k) => s + swallowedOfKey(k), 0),
        fallbacks: keys.reduce((s, k) => s + fallbacksOfKey(k), 0),
        engineRejections: keys.reduce((s, k) => s + rejectionsOfKey(k), 0),
        ...armRow(gamesOf(id, g.id)),
      });
    }
  }
  const failures: ImitationFailure[] = [];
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
  const evidence: ImitationEvidence = {
    att: { student: gamesOf('student', 'att'), h2: gamesOf('h2', 'att'), teacher: gamesOf('teacher', 'att') },
    pass: { student: gamesOf('student', 'pass'), h2: gamesOf('h2', 'pass') },
    def: { student: gamesOf('student', 'def'), h2: gamesOf('h2', 'def') },
    canaries: searchCanaries(),
    teacherKind: plan.teacherKind,
    integrity: studentIntegrity,
  };
  const decision = decideImitation(evidence, { seed: `${opts.prefix}|imitation`, resamples: opts.resamples });
  const outcome: ImitationOutcome = decision.verdict === 'accepted' ? 'accepted' : decision.verdict === 'rejected' ? 'rejected' : 'insufficient data';

  const leaderRow = (g: (typeof plan.groups)[number], arm: ImitationArm['id'], scenario: string | null, list: readonly SearchGame[]): LeaderRow => {
    const games = list.length;
    const wins = list.filter((x) => x.win).length;
    const [lo, hi] = wilson(wins, games);
    return { group: g.id, side: g.role === 'defender' ? 'attacker' : 'defender', opponent: g.opponent as LeaderRow['opponent'], scenario, arm, games, wins, winRate: games === 0 ? Number.NaN : wins / games, wilsonLo: lo, wilsonHi: hi };
  };
  const overall: LeaderRow[] = [];
  const perScenario: LeaderRow[] = [];
  for (const g of plan.groups) {
    for (const id of g.armIds) {
      const list = gamesOf(id, g.id);
      overall.push(leaderRow(g, id, null, list));
      for (const scenario of SEARCH_SCENARIOS) perScenario.push(leaderRow(g, id, scenario, list.filter((x) => x.scenario === scenario)));
    }
  }

  const studentKeys = uniqueKeys(plan.gamesOfArm('student'));
  const studentStats = studentKeys.map((k) => played.get(k)?.stats).filter((s): s is NonNullable<Played['stats']> => s !== null && s !== undefined);
  const studentCount: GamesCount = {
    planned: studentKeys.length,
    failed: studentKeys.filter((k) => !played.has(k)).length,
    capped: studentKeys.filter((k) => played.get(k)?.capped === true).length,
    swallowedErrors: studentIntegrity.swallowedErrors,
  };
  const comparatorSwallowed = (['h2', 'teacher'] as const).reduce((s, a) => s + sumOver(a, swallowedOfKey), 0);
  const estimate = estimateImitationAcceptCoreSeconds(plan, opts.r3.p90CoreSecondsPerGame);
  const file: ImitationValidationFile = {
    version: 1,
    mode: 'imitation',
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
      thresholds: { ...IMITATION_THRESHOLDS },
      seeds: { ...IMITATION_SEEDS, ...opts.seeds },
      experimentConfig: { file: config.file },
      gateRecord: { file: config.gate.file, decision: config.gate.decision, modelHash: config.gate.modelHash, datasetHash: config.gate.datasetHash },
      r3Config: { file: opts.r3.file, primaryBudget: opts.r3.primaryBudget, enginePin: opts.r3.enginePin },
      r4Config: config.r4,
    },
    plan: { totalGames: plan.games.length, perGroup: plan.perGroup, perArm: Object.fromEntries(plan.arms.map((a) => [a.id, plan.gamesOfArm(a.id).length])), estCoreSeconds: estimate.coreSeconds, uncalibratedArms: estimate.uncalibrated },
    canaries: { source: CANARY_SOURCE, scenarios: searchCanaries() },
    loadAverage: { before: loadBefore, after: round2(loadavg()) },
    integrity: { student: studentIntegrity, comparatorSwallowedErrors: comparatorSwallowed },
    arms,
    student: {
      spec: studentArm.spec,
      fingerprint: studentFingerprint,
      paramsHash: studentFingerprint.slice(studentFingerprint.lastIndexOf('#') + 1),
      modelPath: config.student.modelPath,
      modelFile: config.student.modelFile,
      modelHash: config.student.modelHash,
      datasetHash: config.student.datasetHash,
      games: studentCount,
      searchStats: studentStats.reduce<ImitationSeatStats>((a, s) => ({ games: a.games + 1, decisions: a.decisions + s.decisions, fallbacks: a.fallbacks + s.fallbacks, swallowedErrors: a.swallowedErrors + s.swallowedErrors, wallMs: a.wallMs + s.wallMs }), { games: 0, decisions: 0, fallbacks: 0, swallowedErrors: 0, wallMs: 0 }),
    },
    teacher: { id: config.teacher.id, spec: teacherArm.spec, kind: plan.teacherKind, reason: config.teacher.reason, source: config.teacher.source, fingerprint: fingerprints[teacherArm.spec]! },
    leaderboard: { overall, perScenario },
    decision,
    studentOverTeacher: ratioOf(armRow(evidence.att.student).median, armRow(evidence.att.teacher).median),
    studentOverH2: ratioOf(armRow(evidence.att.student).median, armRow(evidence.att.h2).median),
    failures,
    outcome,
    summary: decision.summary,
  };

  // the result, then the report
  writeAtomic(join(opts.outDir, 'validation.json'), `${JSON.stringify(file, null, 2)}\n`);
  writeManifest(opts.outDir, { ...manifest, endedAt: file.run.endedAt }, null);
  if (opts.reportPath !== undefined) {
    mkdirSync(dirname(opts.reportPath), { recursive: true });
    writeFileSync(opts.reportPath, renderImitationReport(file));
  }
  log(file.summary);
  return file;
}
