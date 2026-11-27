import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { writeAtomic } from '../tune/run';
import { loadPpoConfig, PpoTrainRefusal, type PpoConfig } from './config';
import { runRollout, type RolloutOptions } from './rollout';
import { evaluateCheckpoint, type EvaluateOptions } from './selection';
import { PILOT_ITERATIONS, PpoTrainFailure, iterationRolloutOptions, runPpoTrain, type PpoTrainDeps, type PpoTrainOptions } from './train';

/**
 * The pilot of a cell and its verdict (PPO-006). `pilotVerdict` is a pure function of recorded numbers (the metrics lines of the pilot, its `run.json`, the comparison of the rollouts, the timed selection,
 * the load of the machine), so the arithmetic is tested without a game; `runPilot` plays the pilot through the driver, takes the measurements and writes `pilot.json` and `pilot.md`.
 */

/** The wall time a full run may be projected to take (PPO-006 check 4), in hours; "at most" so exactly 8 passes. */
export const PILOT_LIMIT_HOURS = 8;
/** The tolerance of the importance ratio check of PPO-004, used when a metrics line does not carry its own. */
export const RATIO_TOLERANCE = 1e-3;
const HOUR_MS = 3.6e6;

type Obj = Record<string, unknown>;

/** The counts of a rollout manifest (`manifest.json` of `arena ppo-rollout`). */
export interface RolloutCounts {
  episodes: number;
  decisions: number;
  forced: number;
  candidates: number;
  wins: number;
  losses: number;
  draws: number;
  capped: number;
  emptyEpisodes?: number;
}

/** The shaping diagnostics of one episode of a rollout manifest (`episodes[]`, PPO-006 check 5). */
export interface EpisodeShapingRecord {
  phiStart: number | null;
  shapingSum: number;
  terminal: number;
}

/** The comparison of two rollout directories: `differences` names every file (and manifest key) that is not the same. */
export interface RolloutCompare {
  equal: boolean;
  differences: string[];
  /** Files compared (the union of both directories). */
  files: number;
}

export interface PilotVerdictInput {
  /** The lines of the pilot's `metrics.jsonl` (the trainer's metrics plus the driver's timings), in order. */
  metrics: Obj[];
  /** The pilot's `run.json` (what the verdict reads: `status`, `error`, `failedIteration`, `params.workers`). */
  runJson: { status: string; pilot?: boolean; error?: string; failedIteration?: number; configHash?: string; params?: { workers?: number } };
  /** Check 3: iteration 1 re-run on one worker against the kept rollout; `null` when it was not measured. */
  rolloutCompare: RolloutCompare | null;
  /** Check 4: the measured wall time of ONE selection evaluation, in ms; `null` when it was not measured. */
  selectionMs: number | null;
  /** Set when the timed selection evaluation failed (a failed check 4 naming the message). */
  selectionError?: string;
  /** `os.loadavg()[0]` before the first iteration and after the last. */
  loadavg: { before: number | null; after: number | null };
  /** Per pilot iteration, the counts of its kept rollout manifest (check 5). */
  rolloutCounts?: (RolloutCounts | null)[];
  /** Per pilot iteration, the shaping diagnostics of the episodes of its kept rollout manifest (check 5); `null` when the manifest is missing. */
  rolloutEpisodes?: (EpisodeShapingRecord[] | null)[];
  config: Pick<PpoConfig, 'iterations' | 'selectEvery' | 'selectGames' | 'workers'>;
}

export type PilotCheckStatus = 'pass' | 'fail' | 'not-evaluated' | 'reported';

export interface PilotCheck {
  n: 1 | 2 | 3 | 4 | 5;
  name: string;
  status: PilotCheckStatus;
  /** One readable sentence with the numbers (names the iteration, the key, the file or the limit when the check fails). */
  detail: string;
  /** The pre-registered threshold, `null` for check 5 (reported without one). */
  threshold: string | null;
  values: Obj;
}

export interface PilotVerdict {
  schema: 1;
  /** The pilot is not a candidate: its directory and its verdict say so. */
  pilot: true;
  verdict: 'pass' | 'fail';
  /** The numbers of the checks that failed. A check that could not be evaluated is not a pass (the verdict is `fail`) but is not listed here: its status says `not-evaluated`. */
  failed: number[];
  limitHours: number;
  workers: number;
  load: { before: number | null; after: number | null };
  checks: PilotCheck[];
}

const isNum = (v: unknown): v is number => typeof v === 'number';
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);
const mean = (xs: number[]): number => xs.reduce((s, x) => s + x, 0) / xs.length;
const hours = (h: number): string => `${h.toFixed(2)} h`;
const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;
const lineIteration = (line: Obj, index: number): number => (isNum(line['iteration']) ? line['iteration'] : index + 1);

/** Every number of a metrics line that is not finite: NaN, +-Infinity, and `null` (JSON writes a non-finite number as `null`), by dotted key. */
function nonFinite(prefix: string, v: unknown, out: string[]): void {
  if (v === null) out.push(prefix);
  else if (isNum(v)) {
    if (!Number.isFinite(v)) out.push(prefix);
  } else if (Array.isArray(v)) v.forEach((x, i) => nonFinite(`${prefix}.${i}`, x, out));
  else if (isObj(v)) for (const [k, x] of Object.entries(v)) nonFinite(prefix === '' ? k : `${prefix}.${k}`, x, out);
}

const RATIO_MESSAGE = /log-ratio|ratio check|stale log-prob/i;

/**
 * The verdict of PPO-006 over recorded numbers: (1) every iteration finished with finite diagnostics; (2) the importance ratio of PPO-004 held at epoch 0 of every iteration (the trainer reports the mean absolute
 * log-ratio of its check in `ratioCheck.meanAbsLogRatio`, and refuses to update when it is above its tolerance); (3) the rollouts of iteration 1 repeat byte for byte on one worker; (4) the projection of the
 * wall time of a full run of ONE arm is at most 8 hours; (5) the forced share, decisions per episode, candidates per decision, the learner's results, the mean potential at the first learner decision and the
 * mean per-episode shaping and terminal sums (so a flat or inverted potential shows) are reported, with no threshold. The verdict is `pass` only
 * when checks 1 to 4 all pass: a check that was not measured is not a pass.
 */
export function pilotVerdict(input: PilotVerdictInput): PilotVerdict {
  const { metrics, runJson, config } = input;
  const workers = runJson.params?.workers ?? config.workers;
  const failedRun = runJson.status === 'failed';
  const message = runJson.error ?? '(no message recorded)';
  const failedIteration = runJson.failedIteration ?? metrics.length + 1;
  const checks: PilotCheck[] = [];

  // ---- 1: every iteration finished, with finite diagnostics
  {
    const problems: string[] = [];
    for (let i = 0; i < metrics.length; i++) {
      const bad: string[] = [];
      nonFinite('', metrics[i], bad);
      if (bad.length > 0) problems.push(`iteration ${lineIteration(metrics[i]!, i)}: not finite: ${bad.join(', ')}`);
    }
    if (failedRun) problems.push(`iteration ${failedIteration} did not finish: ${message}`);
    else if (runJson.status !== 'finished') problems.push(`the run did not finish (status ${runJson.status})`);
    else if (metrics.length < PILOT_ITERATIONS) problems.push(`iteration ${metrics.length + 1} has no metrics line (${metrics.length} of ${PILOT_ITERATIONS} iterations finished)`);
    checks.push({
      n: 1,
      name: 'every iteration finished with finite losses',
      status: problems.length === 0 ? 'pass' : 'fail',
      detail: problems.length === 0 ? `${metrics.length} of ${PILOT_ITERATIONS} iterations finished, every diagnostic of every metrics line is finite` : problems.join('; '),
      threshold: `${PILOT_ITERATIONS} iterations finished, all numeric diagnostics finite`,
      values: { iterationsFinished: metrics.length },
    });
  }

  // ---- 2: the importance ratio at epoch 0 of every iteration
  {
    const problems: string[] = [];
    const seen: number[] = [];
    metrics.forEach((line, i) => {
      const it = lineIteration(line, i);
      const rc = line['ratioCheck'];
      const value = isObj(rc) ? rc['meanAbsLogRatio'] : undefined;
      const tolerance = isObj(rc) && isNum(rc['tolerance']) ? rc['tolerance'] : RATIO_TOLERANCE;
      if (!isNum(value) || !Number.isFinite(value)) problems.push(`iteration ${it}: the metrics carry no finite ratioCheck.meanAbsLogRatio, so the check is not shown to hold`);
      else if (value > tolerance) problems.push(`iteration ${it}: mean absolute log-ratio ${value} is above the tolerance ${tolerance}`);
      else seen.push(value);
    });
    if (failedRun && RATIO_MESSAGE.test(message)) problems.push(`iteration ${failedIteration}: the trainer refused at the ratio check: ${message}`);
    const complete = metrics.length >= PILOT_ITERATIONS;
    const status: PilotCheckStatus = problems.length > 0 ? 'fail' : complete ? 'pass' : 'not-evaluated';
    checks.push({
      n: 2,
      name: 'importance ratio check held at epoch 0 of every iteration',
      status,
      detail:
        problems.length > 0
          ? problems.join('; ')
          : complete
            ? `ratioCheck.meanAbsLogRatio at epoch 0 of every iteration at most ${Math.max(...seen)} (tolerance ${RATIO_TOLERANCE}; the trainer also refuses to update above it)`
            : `only ${metrics.length} of ${PILOT_ITERATIONS} iterations ran, the ratio check of the others was not made`,
      threshold: `mean absolute log-ratio at epoch 0 <= ${RATIO_TOLERANCE} (PPO-004)`,
      values: { meanAbsLogRatio: metrics.map((m) => (isObj(m['ratioCheck']) ? (m['ratioCheck']['meanAbsLogRatio'] ?? null) : null)) },
    });
  }

  // ---- 3: iteration 1 repeats byte for byte on one worker
  {
    const c = input.rolloutCompare;
    checks.push({
      n: 3,
      name: 'rollouts of iteration 1 repeat byte-identically on one worker',
      status: c === null ? 'not-evaluated' : c.equal ? 'pass' : 'fail',
      detail: c === null ? 'iteration 1 was not re-run (the pilot did not finish its iterations)' : c.equal ? `${c.files} files (shards and manifest) have the same sha256 on 1 worker and on ${workers}` : `the re-run on one worker differs: ${c.differences.join('; ')}`,
      threshold: 'every file of the rollout of iteration 1 and its manifest identical on 1 worker (PPO-003)',
      values: { workers, files: c?.files ?? null, differences: c?.differences ?? null },
    });
  }

  // ---- 4: the projection of the wall time of the full run
  {
    const times = metrics.map((m) => m['iterationMs']);
    const timed = times.length >= PILOT_ITERATIONS && times.every((t) => isNum(t) && Number.isFinite(t));
    const selectionMs = input.selectionMs;
    const { iterations, selectEvery } = config;
    const base = { iterations, selectEvery, selectGames: config.selectGames, workers, loadBefore: input.loadavg.before, loadAfter: input.loadavg.after, limitHours: PILOT_LIMIT_HOURS, arms: 1 };
    let check: PilotCheck;
    if (input.selectionError !== undefined) {
      check = { n: 4, name: 'projected wall time of the full run', status: 'fail', detail: `the timed selection evaluation failed, so the full run cannot be projected: ${input.selectionError}`, threshold: `projected full run <= ${PILOT_LIMIT_HOURS} h (one arm)`, values: { ...base, error: input.selectionError } };
    } else if (!timed || selectionMs === null || !Number.isFinite(selectionMs)) {
      check = { n: 4, name: 'projected wall time of the full run', status: 'not-evaluated', detail: 'the iteration times or the timed selection are missing (the pilot did not finish its iterations)', threshold: `projected full run <= ${PILOT_LIMIT_HOURS} h (one arm)`, values: base };
    } else {
      const meanIterationMs = mean(times as number[]);
      const evaluations = iterations / selectEvery;
      const projectedHours = (iterations * meanIterationMs + evaluations * selectionMs) / HOUR_MS;
      const ok = projectedHours <= PILOT_LIMIT_HOURS;
      const parts = `${iterations} iterations x ${seconds(meanIterationMs)} + ${evaluations} selection evaluations x ${seconds(selectionMs)}`;
      const context = `${workers} workers, machine load ${input.loadavg.before?.toFixed(2) ?? 'n/a'} before and ${input.loadavg.after?.toFixed(2) ?? 'n/a'} after the pilot; the projection is for one arm (multiply by the number of arms)`;
      check = {
        n: 4,
        name: 'projected wall time of the full run',
        status: ok ? 'pass' : 'fail',
        detail: ok ? `projected full run ${hours(projectedHours)} for one arm (${parts}) is within the ${PILOT_LIMIT_HOURS} hour limit; ${context}` : `projected full run ${hours(projectedHours)} for one arm (${parts}) exceeds the ${PILOT_LIMIT_HOURS} hour limit; ${context}`,
        threshold: `projected full run <= ${PILOT_LIMIT_HOURS} h (one arm)`,
        values: { ...base, meanIterationMs, selectionMs, evaluations, projectedHours },
      };
    }
    checks.push(check);
  }

  // ---- 5: reported, no threshold
  {
    const counts = (input.rolloutCounts ?? []).filter((c): c is RolloutCounts => c !== null && c !== undefined);
    const sum = (f: (c: RolloutCounts) => number): number => counts.reduce((s, c) => s + f(c), 0);
    const decisions = counts.length > 0 ? sum((c) => c.decisions) : metrics.reduce((s, m) => s + (isNum(m['decisions']) ? m['decisions'] : 0), 0);
    const episodes = counts.length > 0 ? sum((c) => c.episodes) : metrics.reduce((s, m) => s + (isNum(m['episodes']) ? m['episodes'] : 0), 0);
    const forced = counts.length > 0 ? sum((c) => c.forced) : metrics.reduce((s, m) => s + (isNum(m['decisions']) && isNum(m['nonForcedDecisions']) ? m['decisions'] - m['nonForcedDecisions'] : 0), 0);
    const forcedShare = decisions > 0 ? forced / decisions : null;
    const meanDecisionsPerEpisode = episodes > 0 ? decisions / episodes : null;
    const meanCandidatesPerDecision = counts.length > 0 && decisions > 0 ? sum((c) => c.candidates) / decisions : null;
    const learner = (input.rolloutCounts ?? []).flatMap((c, i) => (c === null || c === undefined ? [] : [{ iteration: i + 1, wins: c.wins, losses: c.losses, draws: c.draws, capped: c.capped }]));
    const meanEpisodeReturn = metrics.map((m) => (isNum(m['meanEpisodeReturn']) ? m['meanEpisodeReturn'] : null));
    const last = metrics.length > 0 ? metrics[metrics.length - 1]! : null;
    const klOf = (m: Obj): number | null => (isObj(m['approxKl']) && isNum(m['approxKl']['mean']) ? m['approxKl']['mean'] : null);
    const lastIteration =
      last === null
        ? null
        : {
            iteration: lineIteration(last, metrics.length - 1),
            approxKl: klOf(last),
            clipFraction: isNum(last['clipFraction']) ? last['clipFraction'] : null,
            entropy: isNum(last['entropy']) ? last['entropy'] : null,
            explainedVariance: isNum(last['explainedVariance']) ? last['explainedVariance'] : null,
            policyLoss: isNum(last['policyLoss']) ? last['policyLoss'] : null,
            valueLoss: isNum(last['valueLoss']) ? last['valueLoss'] : null,
          };
    // the potential: Phi at the first learner decision (episodes that have one), the shaped and terminal sums of every episode
    const episodesOf = (input.rolloutEpisodes ?? []).flatMap((e) => e ?? []);
    const finiteMean = (xs: unknown[]): number | null => {
      const ok = xs.filter((x): x is number => isNum(x) && Number.isFinite(x));
      return ok.length > 0 ? mean(ok) : null;
    };
    const meanPhiStart = finiteMean(episodesOf.map((e) => e.phiStart));
    const meanShapingSum = finiteMean(episodesOf.map((e) => e.shapingSum));
    const meanTerminal = finiteMean(episodesOf.map((e) => e.terminal));
    const f = (x: number | null, d = 3): string => (x === null ? 'n/a' : x.toFixed(d));
    checks.push({
      n: 5,
      name: 'decisions, results and the shaping potential (reported)',
      status: 'reported',
      detail: `forced decisions ${f(forcedShare === null ? null : forcedShare * 100, 1)} %, ${f(meanDecisionsPerEpisode, 1)} decisions per episode, ${f(meanCandidatesPerDecision, 2)} candidates per decision; ${learner.map((l) => `iteration ${l.iteration}: ${l.wins} won, ${l.losses} lost, ${l.draws} drawn, ${l.capped} capped`).join('; ') || 'no learner results'}; mean potential at the first learner decision ${f(meanPhiStart)}, mean shaping sum per episode ${f(meanShapingSum)}, mean terminal term per episode ${f(meanTerminal)} (${episodesOf.length} episodes)`,
      threshold: null,
      values: { forcedShare, meanDecisionsPerEpisode, meanCandidatesPerDecision, learner, meanEpisodeReturn, lastIteration, meanPhiStart, meanShapingSum, meanTerminal },
    });
  }

  const gating = checks.filter((c) => c.n <= 4);
  const failed = gating.filter((c) => c.status === 'fail').map((c) => c.n);
  return { schema: 1, pilot: true, verdict: gating.every((c) => c.status === 'pass') ? 'pass' : 'fail', failed, limitHours: PILOT_LIMIT_HOURS, workers, load: { ...input.loadavg }, checks };
}

/** The failed (and unevaluated) checks of a verdict as text, one per line, each with its number, its detail and its threshold: the exit message of `arena ppo-pilot`. */
export function failureMessage(v: PilotVerdict): string {
  return v.checks
    .filter((c) => c.n <= 4 && c.status !== 'pass')
    .map((c) => `check ${c.n} (${c.name}) ${c.status === 'fail' ? 'FAILED' : 'was not evaluated'}: ${c.detail} [threshold: ${c.threshold ?? 'none'}]`)
    .join('\n');
}

/** `pilot.md`: the five checks of the verdict as a table with their numbers, then the verdict line. */
export function renderPilotMarkdown(v: PilotVerdict, ctx: { configPath: string; configHash: string; runDir: string }): string {
  const cell = (s: string): string => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const head = v.verdict === 'pass' ? 'PASS' : 'FAIL';
  const rows = v.checks.map((c) => `| ${c.n} | ${cell(c.name)} | ${cell(c.threshold ?? 'none (reported)')} | ${c.status === 'not-evaluated' ? 'not evaluated' : c.status} | ${cell(c.detail)} |`);
  const verdictLine = v.verdict === 'pass' ? 'Verdict: PASS (checks 1 to 4 passed; the full run of this configuration may start).' : `Verdict: FAIL (${v.checks.filter((c) => c.n <= 4 && c.status !== 'pass').map((c) => `check ${c.n}`).join(', ')}). The full run is not started; the pilot is not repeated on this configuration (a new dated configuration and a ledger ruling are needed).`;
  const load = `${v.load.before?.toFixed(2) ?? 'n/a'} before the first iteration, ${v.load.after?.toFixed(2) ?? 'n/a'} after the last`;
  return [
    `# PPO pilot: ${head}`,
    '',
    `Configuration: ${ctx.configPath} (hash ${ctx.configHash}); pilot run directory: ${ctx.runDir} (pilot: true, not a candidate).`,
    `Workers: ${v.workers}; machine load (1 minute): ${load}.`,
    '',
    '| Check | What | Threshold | Result | Detail |',
    '|---|---|---|---|---|',
    ...rows,
    '',
    verdictLine,
    '',
    ...(v.verdict === 'fail' ? ['Failed checks:', '', ...failureMessage(v).split('\n').map((l) => `- ${l}`), ''] : []),
  ].join('\n');
}

const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

/** Compares two rollout directories file by file (sha256) over the union of their file names; a differing manifest also names the top-level keys that differ. */
export function compareRolloutDirs(a: string, b: string): RolloutCompare {
  const differences: string[] = [];
  const list = (d: string): string[] => (existsSync(d) && statSync(d).isDirectory() ? readdirSync(d).filter((f) => statSync(join(d, f)).isFile()) : []);
  for (const d of [a, b]) if (!existsSync(d) || !statSync(d).isDirectory()) differences.push(`${d} does not exist`);
  const na = list(a);
  const nb = list(b);
  const names = [...new Set([...na, ...nb])].sort();
  for (const name of names) {
    if (!na.includes(name)) differences.push(`${name}: missing in ${a}`);
    else if (!nb.includes(name)) differences.push(`${name}: missing in ${b}`);
    else {
      const x = readFileSync(join(a, name));
      const y = readFileSync(join(b, name));
      if (sha256(x) === sha256(y)) continue;
      let extra = '';
      if (name === 'manifest.json') {
        try {
          const ma = JSON.parse(x.toString('utf8')) as Obj;
          const mb = JSON.parse(y.toString('utf8')) as Obj;
          const keys = [...new Set([...Object.keys(ma), ...Object.keys(mb)])].filter((k) => JSON.stringify(ma[k]) !== JSON.stringify(mb[k]));
          if (keys.length > 0) extra = `; keys that differ: ${keys.join(', ')}`;
        } catch {
          /* the bytes differ, which is all that matters */
        }
      }
      differences.push(`${name}: sha256 differs (${sha256(x).slice(0, 12)} against ${sha256(y).slice(0, 12)})${extra}`);
    }
  }
  return { equal: differences.length === 0, differences, files: names.length };
}

/**
 * The guard of unit 8's selection and acceptance commands (PPO-006): the models they are offered must come from a FULL run directory. Refuses (`PpoTrainRefusal`, naming the pilot flag) a run directory
 * that has no readable `run.json`, whose `run.json` does not say `pilot: false`, that is the scratch directory of the pilot's timing measurement, or whose run failed. Returns the parsed `run.json`.
 */
export function assertFullRunDir(runDir: string): Obj {
  const dir = resolve(runDir);
  const path = join(dir, 'run.json');
  const refuse = (m: string): never => {
    throw new PpoTrainRefusal(m);
  };
  if (!existsSync(path)) return refuse(`${dir} has no run.json: it is not a run directory of arena ppo-train, its models are not offered`);
  let run: unknown;
  try {
    run = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    return refuse(`${path} is not readable JSON (${(e as Error).message}): its models are not offered`);
  }
  if (!isObj(run)) return refuse(`${path} is not a JSON object: its models are not offered`);
  if (run['pilot'] === true) return refuse(`${dir} is a PILOT run directory (run.json says pilot: true): the models of a pilot are not candidates and are never offered to selection or acceptance (PPO-006)`);
  if (run['pilot'] !== false) return refuse(`${path} does not say pilot: false (the pilot flag is ${JSON.stringify(run['pilot'] ?? null)}): only a full run directory is offered to selection or acceptance (PPO-006)`);
  if (run['timingMeasurement'] === true) return refuse(`${dir} is the scratch directory of a timing measurement, not a run: its models are not offered`);
  if (run['status'] === 'failed') return refuse(`${dir} is a run that failed${typeof run['error'] === 'string' ? ` (${run['error']})` : ''}: its models are not offered`);
  return run;
}

export type PilotOptions = Omit<PpoTrainOptions, 'resume' | 'pilot' | 'stopAfter' | 'keepRollouts'>;

export interface PilotResult {
  passed: boolean;
  failed: number[];
  /** Empty when passed; else one line per failed check with its number, detail and threshold. */
  message: string;
  verdict: PilotVerdict;
  runDir: string;
  pilotJson: string;
  pilotMd: string;
}

const readLines = (path: string): Obj[] =>
  existsSync(path)
    ? readFileSync(path, 'utf8')
        .split('\n')
        .filter((l) => l.length > 0)
        .flatMap((l) => {
          try {
            return [JSON.parse(l) as Obj];
          } catch {
            return [];
          }
        })
    : [];

/**
 * The pilot of a cell (PPO-006): the driver in pilot mode (3 iterations of the configured size on `r6trn-pilot-<k>-<i>`, no selection, rollouts kept, MLflow off unless asked for), then check 3 (iteration 1
 * re-run on ONE worker into a temporary directory, compared byte for byte with the kept rollout), the timing of ONE selection evaluation of the last model (in `<out>/selection-timing`, marked as a timing
 * measurement, never in the run directory), the verdict, and `pilot.json` and `pilot.md` in `<out>`. A failed run is a failed verdict (written), not an exception. Refuses (`PpoTrainRefusal`) before any game
 * when `<out>/pilot.json` exists (the pilot is NOT repeated on the same configuration) and for everything the driver refuses.
 */
export async function runPilot(opts: PilotOptions, deps: PpoTrainDeps = {}): Promise<PilotResult> {
  const now = deps.now ?? Date.now;
  const rollout = deps.rollout ?? ((o: RolloutOptions) => runRollout(o));
  const evaluate = deps.evaluate ?? ((o: EvaluateOptions) => evaluateCheckpoint(o));
  const outDir = resolve(opts.outDir);
  const pilotJson = join(outDir, 'pilot.json');
  const pilotMd = join(outDir, 'pilot.md');
  if (existsSync(pilotJson)) throw new PpoTrainRefusal(`${pilotJson} exists: the pilot is NOT repeated on the same configuration (a retry needs a new dated configuration file, a ledger ruling that names the failed check, and a new --out)`);
  const loaded = loadPpoConfig(opts.configPath);
  const config = loaded.config;

  try {
    await runPpoTrain({ ...opts, outDir, pilot: true, keepRollouts: true, mlflow: opts.mlflow === true }, deps);
  } catch (e) {
    if (!(e instanceof PpoTrainFailure)) throw e; // a refusal comes before any game and leaves no pilot behind
  }

  const run = JSON.parse(readFileSync(join(outDir, 'run.json'), 'utf8')) as PilotVerdictInput['runJson'] & Obj;
  const metrics = readLines(join(outDir, 'metrics.jsonl'));
  const finished = run.status === 'finished' && metrics.length === PILOT_ITERATIONS;
  const workers = run.params?.workers ?? config.workers;
  const manifests = [1, 2, 3].map((k): Obj | null => {
    const p = join(outDir, 'rollouts', `iter-${k}`, 'manifest.json');
    if (!existsSync(p)) return null;
    try {
      const m = JSON.parse(readFileSync(p, 'utf8')) as unknown;
      return isObj(m) ? m : null;
    } catch {
      return null;
    }
  });
  const rolloutCounts = manifests.map((m) => (m !== null && isObj(m['counts']) ? (m['counts'] as unknown as RolloutCounts) : null));
  const rolloutEpisodes = manifests.map((m) =>
    m !== null && Array.isArray(m['episodes'])
      ? (m['episodes'] as unknown[]).filter(isObj).map((e) => ({ phiStart: isNum(e['phiStart']) ? e['phiStart'] : null, shapingSum: isNum(e['shapingSum']) ? e['shapingSum'] : Number.NaN, terminal: isNum(e['terminal']) ? e['terminal'] : Number.NaN }))
      : null,
  );

  let rolloutCompare: RolloutCompare | null = null;
  let selectionMs: number | null = null;
  let selectionError: string | undefined;
  let selectionTiming: Obj | null = null;
  if (finished) {
    // check 3: iteration 1 again, on ONE worker, into a temporary directory that goes afterwards
    const tmp = mkdtempSync(join(tmpdir(), 'ppo-pilot-check3-'));
    try {
      const again = join(tmp, 'rollout');
      try {
        await rollout(iterationRolloutOptions(config, { pilot: true, iteration: 1, modelPath: join(outDir, 'models', 'iter-0.json'), outDir: again, workers: 1, engineCommit: opts.provenance.engineGit.commit! }));
        rolloutCompare = compareRolloutDirs(join(outDir, 'rollouts', 'iter-1'), again);
      } catch (e) {
        rolloutCompare = { equal: false, differences: [`the re-run of iteration 1 on one worker failed: ${e instanceof Error ? e.message : String(e)}`], files: 0 };
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }

    // check 4: the wall time of ONE selection evaluation of the last model, in a scratch directory that is not a run
    const last = PILOT_ITERATIONS;
    const scratch = join(outDir, 'selection-timing');
    mkdirSync(join(scratch, 'models'), { recursive: true });
    copyFileSync(join(outDir, 'config.json'), join(scratch, 'config.json'));
    copyFileSync(join(outDir, 'models', `iter-${last}.json`), join(scratch, 'models', `iter-${last}.json`));
    writeFileSync(join(scratch, 'run.json'), `${JSON.stringify({ ...run, pilot: true, timingMeasurement: true, note: 'a timing measurement of one selection evaluation (PPO-006 check 4): not a run, never offered to selection or acceptance' }, null, 2)}\n`);
    const t0 = now();
    try {
      const r = await evaluate({ run: scratch, iteration: last, workers });
      selectionMs = now() - t0;
      selectionTiming = { measurement: true, iteration: last, games: r.games, wins: r.wins, losses: r.losses, draws: r.draws, capped: r.capped, ms: selectionMs, directory: scratch };
    } catch (e) {
      selectionError = e instanceof Error ? e.message : String(e);
      selectionTiming = { measurement: true, iteration: last, error: selectionError, directory: scratch };
    }
    writeFileSync(join(scratch, 'timing.json'), `${JSON.stringify(selectionTiming, null, 2)}\n`);
  }

  const first = metrics[0];
  const lastLine = metrics[metrics.length - 1];
  const load = (line: Obj | undefined, key: string): number | null => {
    const v = line?.[key];
    return Array.isArray(v) && isNum(v[0]) ? v[0] : null;
  };
  const verdict = pilotVerdict({
    metrics,
    runJson: run,
    rolloutCompare,
    selectionMs,
    ...(selectionError !== undefined ? { selectionError } : {}),
    loadavg: { before: load(first, 'loadavgStart'), after: load(lastLine, 'loadavgEnd') },
    rolloutCounts,
    rolloutEpisodes,
    config,
  });
  const configHash = typeof run.configHash === 'string' ? run.configHash : loaded.hash;
  const record = { ...verdict, configHash, configPath: resolve(opts.configPath), runDir: outDir, command: opts.commandLine, selectionTiming, rolloutCheck: rolloutCompare, note: 'a pilot is not repeated on the same configuration; its models are not candidates' };
  writeAtomic(pilotJson, `${JSON.stringify(record, null, 2)}\n`);
  writeAtomic(pilotMd, `${renderPilotMarkdown(verdict, { configPath: resolve(opts.configPath), configHash, runDir: outDir })}\n`);
  return { passed: verdict.verdict === 'pass', failed: verdict.failed, message: verdict.verdict === 'pass' ? '' : failureMessage(verdict), verdict, runDir: outDir, pilotJson, pilotMd };
}
