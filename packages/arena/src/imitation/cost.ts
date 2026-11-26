/**
 * The cost pass of the imitation experiment (R5, IME-003, IMP-005): pure parts. One full game per arm (the student, default Heuristic 2 and the
 * teacher), scenario and seed on the five calibration scenarios of SEA-003, the arm seated as the scenario attacker against the default Heuristic 2
 * defender, so that the arms differ by the bot only and every arm lists the SAME scenarios and seeds. The cost of a game is the record's wall
 * time in its worker, `record.ms / 1000` core-seconds, summarised by the median and the 90th percentile by nearest rank (as the R3 calibration).
 * The per-decision milliseconds come from the fork's timer (`eval/imit-cost.eval.ts`), which writes the samples file read here.
 */
import { CALIBRATION_SCENARIOS, median, percentileNearestRank } from '../search/calibration';
import { assertImitationPrefix } from '../seedPrefixes';
import { canonicalSpec } from '../variant';
import { expandGauntlet, type GauntletTask } from '../gauntlet';

/** The seed family of the cost pass: only `arena imitation-cost` plays it (IME-001: families are accepted only by their own command). */
export const COST_SEED_PREFIX = 'r5cost';
export const COST_ARMS = ['student', 'h2', 'teacher'] as const;
export type CostArm = (typeof COST_ARMS)[number];
export const ARM_NAMES: Readonly<Record<CostArm, string>> = { student: 'student (imit)', h2: 'default Heuristic 2', teacher: 'teacher' };
/** The pass and the acceptance games agree on a cost ratio when the two differ by at most this factor (IME-003). */
export const CROSS_CHECK_FACTOR = 1.5;

export interface CostPlan {
  games: GauntletTask[];
  /** The arm a game of the plan belongs to. */
  armOf(task: GauntletTask): CostArm;
  specs: Record<CostArm, string>;
}

/**
 * The games of the cost pass: for each arm, scenario of the five and seed `<prefix>-0 .. <prefix>-(seeds-1)` ONE game (plain, grid line of sight), the arm
 * as the scenario attacker against the default `heuristic2` defender. Refuses a prefix that does not start with `r5cost`, a teacher that is the
 * default Heuristic 2 or the student (two arms would be one), and a number of seeds that is not a positive whole number.
 */
export function planCostGames(o: { prefix: string; seeds: number; studentSpec: string; teacherSpec: string }): CostPlan {
  assertImitationPrefix(o.prefix, 'imitation-cost');
  if (!Number.isInteger(o.seeds) || o.seeds < 1) throw new Error(`the cost pass needs a whole number of seeds of at least 1, got ${o.seeds}`);
  const specs: Record<CostArm, string> = { student: o.studentSpec, h2: 'heuristic2', teacher: o.teacherSpec };
  const canonical = COST_ARMS.map((a) => canonicalSpec(specs[a]));
  if (canonical[2] === canonical[1]) throw new Error('the teacher is the default heuristic2: the teacher and the default Heuristic 2 arms would be one arm');
  if (canonical[2] === canonical[0]) throw new Error('the teacher is the student itself: the student and the teacher arms would be one arm');
  const games = expandGauntlet({
    candidates: COST_ARMS.map((a) => specs[a]),
    opponents: [{ spec: 'heuristic2', role: 'defender' }],
    scenarios: [...CALIBRATION_SCENARIOS],
    seeds: { prefix: o.prefix, count: o.seeds },
    mirrored: false,
    seats: 'attacker-only',
    los: 'grid',
  });
  if (games.length !== COST_ARMS.length * CALIBRATION_SCENARIOS.length * o.seeds) {
    throw new Error(`the cost pass has ${games.length} games, expected ${COST_ARMS.length * CALIBRATION_SCENARIOS.length * o.seeds} (a bot does not support its side in some scenario)`);
  }
  const armByCandidate = new Map(COST_ARMS.map((a) => [canonicalSpec(specs[a]), a] as const));
  return { games, specs, armOf: (t) => armByCandidate.get(t.candidate)! };
}

export interface CostGame {
  arm: CostArm;
  scenario: string;
  seed: string;
  /** The record's `ms / 1000`. */
  coreSeconds: number;
  capped: boolean;
}

export interface ArmStats {
  games: number;
  median: number;
  p90: number;
  mean: number;
  /** Games that hit the step limit (their cost is the cost of the capped game). */
  capped: number;
}

const mean = (xs: readonly number[]): number => (xs.length === 0 ? Number.NaN : xs.reduce((a, b) => a + b, 0) / xs.length);

function armStats(games: readonly CostGame[]): ArmStats {
  const v = games.map((g) => g.coreSeconds);
  return { games: games.length, median: median(v), p90: percentileNearestRank(v, 0.9), mean: mean(v), capped: games.filter((g) => g.capped).length };
}

export interface CostSummary {
  arms: Record<CostArm, { pooled: ArmStats; perScenario: Record<string, ArmStats> }>;
  ratios: { studentOverTeacher: number | null; studentOverH2: number | null };
}

const ratio = (a: number, b: number): number | null => (Number.isFinite(a) && Number.isFinite(b) && b > 0 ? a / b : null);

/** Median and nearest-rank p90 of the core-seconds per arm, per scenario and pooled, and the ratios of the pooled medians (null when a denominator is 0 or missing). */
export function summarizeCost(games: readonly CostGame[]): CostSummary {
  const arms = {} as CostSummary['arms'];
  for (const arm of COST_ARMS) {
    const own = games.filter((g) => g.arm === arm);
    const perScenario: Record<string, ArmStats> = {};
    for (const sc of CALIBRATION_SCENARIOS) {
      const g = own.filter((x) => x.scenario === sc);
      if (g.length > 0) perScenario[sc] = armStats(g);
    }
    arms[arm] = { pooled: armStats(own), perScenario };
  }
  return { arms, ratios: { studentOverTeacher: ratio(arms.student.pooled.median, arms.teacher.pooled.median), studentOverH2: ratio(arms.student.pooled.median, arms.h2.pooled.median) } };
}

export interface MissingGame {
  arm: CostArm;
  scenario: string;
  seed: string;
}

/**
 * The (arm, scenario, seed) triples without a game: each arm must hold exactly the same positions (all scenarios, seeds `<prefix>-0 ..
 * <prefix>-(seeds-1)`), a game of another arm does not stand in. In arm order, then scenario order, then seed.
 */
export function missingPositions(games: readonly CostGame[], o: { scenarios: readonly string[]; seeds: number; prefix?: string }): MissingGame[] {
  const have = new Set(games.map((g) => `${g.arm}|${g.scenario}|${g.seed}`));
  const out: MissingGame[] = [];
  for (const arm of COST_ARMS) {
    for (const scenario of o.scenarios) {
      for (let k = 0; k < o.seeds; k++) {
        const seed = `${o.prefix ?? COST_SEED_PREFIX}-${k}`;
        if (!have.has(`${arm}|${scenario}|${seed}`)) out.push({ arm, scenario, seed });
      }
    }
  }
  return out;
}

// ------------------------------------------------------------------------------------------------------------------ per-decision samples

/** A samples file that is not usable (a bad shape, a missing scenario or part, a count that does not fit, a bad number): refused before anything is written. */
export class DecisionSamplesError extends Error {}

/** The samples file of the fork's per-decision timer (`eval/imit-cost.ts`, schema 1); milliseconds per call. */
export interface DecisionSamples {
  schema: 1;
  kind: 'imit-decision-cost';
  enginePin: string;
  modelHash: string;
  loadavgBefore: number[];
  loadavgAfter: number[];
  config: { perScenario: number; calls: number; warmup: number };
  source: { dir: string; files: string[]; games: number; seedPrefixes: string[] };
  positions: Record<string, number>;
  samples: Record<string, { featurise: number[]; score: number[] }>;
}

const bad = (message: string): DecisionSamplesError => new DecisionSamplesError(`samples file: ${message}`);
const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

function loadavgOf(doc: Record<string, unknown>, key: string): number[] {
  const v = doc[key];
  if (!Array.isArray(v) || v.length !== 3 || v.some((x) => typeof x !== 'number' || !Number.isFinite(x))) throw bad(`${key} must be three finite numbers (the 1, 5 and 15 minute load averages)`);
  return [...(v as number[])];
}

function textOf(doc: Record<string, unknown>, key: string): string {
  const v = doc[key];
  if (typeof v !== 'string' || v === '') throw bad(`${key} must be a non-empty string`);
  return v;
}

/**
 * Validates the samples file of the fork's timer: schema 1 and kind `imit-decision-cost`; the five calibration scenarios, each with the parts
 * `featurise` and `score`, every number finite and non-negative, and `decisions x calls` samples per part (the parts were timed on the same decisions).
 */
export function parseDecisionSamples(doc: unknown): DecisionSamples {
  if (!isRecord(doc)) throw bad('the file must be a JSON object');
  if (doc['schema'] !== 1) throw bad(`unknown schema ${JSON.stringify(doc['schema'] ?? null)}, only 1 is supported`);
  if (doc['kind'] !== 'imit-decision-cost') throw bad(`kind is ${JSON.stringify(doc['kind'] ?? null)}, expected "imit-decision-cost" (the samples of the per-decision timer, not of another sampler)`);
  const enginePin = textOf(doc, 'enginePin');
  const modelHash = textOf(doc, 'modelHash');
  const loadavgBefore = loadavgOf(doc, 'loadavgBefore');
  const loadavgAfter = loadavgOf(doc, 'loadavgAfter');
  const cfg = doc['config'];
  if (!isRecord(cfg)) throw bad('config must be an object');
  const whole = (key: string, min: number): number => {
    const v = cfg[key];
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min) throw bad(`config.${key} must be a whole number >= ${min}`);
    return v;
  };
  const config = { perScenario: whole('perScenario', 1), calls: whole('calls', 1), warmup: whole('warmup', 0) };
  const src = doc['source'];
  if (!isRecord(src)) throw bad('source must be an object (dir, files, games, seedPrefixes)');
  const strings = (key: string): string[] => {
    const v = src[key];
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || x === '')) throw bad(`source.${key} must be an array of non-empty strings`);
    return [...(v as string[])];
  };
  if (typeof src['dir'] !== 'string' || src['dir'] === '') throw bad('source.dir must be a non-empty string');
  if (typeof src['games'] !== 'number' || !Number.isSafeInteger(src['games']) || src['games'] < 1) throw bad('source.games must be a whole number >= 1');
  const source = { dir: src['dir'], files: strings('files'), games: src['games'], seedPrefixes: strings('seedPrefixes') };

  const positionsDoc = doc['positions'];
  const samplesDoc = doc['samples'];
  if (!isRecord(positionsDoc)) throw bad('positions must be an object of decisions per scenario');
  if (!isRecord(samplesDoc)) throw bad('samples must be an object of samples per scenario');
  const extra = Object.keys(samplesDoc).filter((id) => !CALIBRATION_SCENARIOS.includes(id));
  if (extra.length > 0) throw bad(`samples has a scenario that is not one of the five calibration scenarios: ${extra.join(', ')}`);
  const positions: Record<string, number> = {};
  const samples: DecisionSamples['samples'] = {};
  for (const id of CALIBRATION_SCENARIOS) {
    const n = positionsDoc[id];
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1) throw bad(`positions.${id} must be a whole number >= 1`);
    const own = samplesDoc[id];
    if (!isRecord(own)) throw bad(`samples has no entry for scenario ${id}`);
    const parts = {} as { featurise: number[]; score: number[] };
    for (const part of ['featurise', 'score'] as const) {
      const xs = own[part];
      if (!Array.isArray(xs)) throw bad(`${id}: part ${part} is missing`);
      xs.forEach((x, i) => {
        if (typeof x !== 'number' || !Number.isFinite(x) || x < 0) throw bad(`${id}: ${part}[${i}] must be a finite non-negative number of milliseconds`);
      });
      if (xs.length !== n * config.calls) throw bad(`${id}: part ${part} has ${xs.length} samples, expected ${n * config.calls} (${n} decisions x ${config.calls} calls): the parts were not timed on the same decisions`);
      parts[part] = [...(xs as number[])];
    }
    positions[id] = n;
    samples[id] = parts;
  }
  return { schema: 1, kind: 'imit-decision-cost', enginePin, modelHash, loadavgBefore, loadavgAfter, config, source, positions, samples };
}

export interface MedianP90 {
  median: number;
  p90: number;
}

export interface DecisionCell {
  decisions: number;
  calls: number;
  featurise: MedianP90;
  score: MedianP90;
  /** Featurisation plus scoring of the same call. */
  total: MedianP90;
}

export interface DecisionSummary {
  perScenario: Record<string, DecisionCell>;
  pooled: DecisionCell;
}

const stat = (v: readonly number[]): MedianP90 => ({ median: median(v), p90: percentileNearestRank(v, 0.9) });

function cellOf(featurise: readonly number[], score: readonly number[], decisions: number, calls: number): DecisionCell {
  return { decisions, calls, featurise: stat(featurise), score: stat(score), total: stat(featurise.map((f, i) => f + score[i]!)) };
}

/** Median and nearest-rank p90 milliseconds of featurisation, scoring and their sum per call, per scenario and pooled over the five scenarios (all samples together). */
export function summarizeDecisions(s: DecisionSamples): DecisionSummary {
  const perScenario: Record<string, DecisionCell> = {};
  for (const id of CALIBRATION_SCENARIOS) perScenario[id] = cellOf(s.samples[id]!.featurise, s.samples[id]!.score, s.positions[id]!, s.config.calls);
  const pool = (part: 'featurise' | 'score'): number[] => CALIBRATION_SCENARIOS.flatMap((id) => s.samples[id]![part]);
  const decisions = CALIBRATION_SCENARIOS.reduce((a, id) => a + s.positions[id]!, 0);
  return { perScenario, pooled: cellOf(pool('featurise'), pool('score'), decisions, s.config.calls) };
}

// ------------------------------------------------------------------------------------------------------------------ cross-check

export interface CrossCheckRow {
  name: string;
  /** The ratio of the cost pass and of the acceptance games; null when it is not defined. */
  pass: number | null;
  acceptance: number | null;
  /** max(a/b, b/a); null when either ratio is missing. */
  factor: number | null;
  /** True when the factor is at most 1.5; null when it cannot be checked. */
  agrees: boolean | null;
}

export interface CostRatios {
  studentOverTeacher: number | null;
  studentOverH2: number | null;
}

/** Compares each cost ratio of the pass with the one of the acceptance games: they must agree within a factor of 1.5 (IME-003). */
export function crossCheck(pass: CostRatios, acceptance: CostRatios): CrossCheckRow[] {
  const row = (name: string, a: number | null, b: number | null): CrossCheckRow => {
    if (a === null || b === null || !(a > 0) || !(b > 0)) return { name, pass: a, acceptance: b, factor: null, agrees: null };
    const factor = Math.max(a / b, b / a);
    return { name, pass: a, acceptance: b, factor, agrees: factor <= CROSS_CHECK_FACTOR + 1e-9 };
  };
  return [row('student / teacher', pass.studentOverTeacher, acceptance.studentOverTeacher), row('student / default Heuristic 2', pass.studentOverH2, acceptance.studentOverH2)];
}

// ------------------------------------------------------------------------------------------------------------------ report

export interface CostReportInput {
  summary: CostSummary;
  specs: Record<CostArm, string>;
  seeds: number;
  prefix: string;
  scenarios: readonly string[];
  load: { before: number[]; after: number[] };
  enginePin: string;
  modelHash: string;
  modelPath: string;
  teacher: { id: string; source: string };
  decisions: DecisionSummary | null;
  decisionsInfo: { path: string; enginePin: string; loadavgBefore: number[]; loadavgAfter: number[] } | null;
  /** True when the run was started with --no-decision-samples: the per-decision numbers are explicitly skipped. */
  decisionsSkipped: boolean;
  /** The first (uncached) load of the student model, in milliseconds. */
  modelLoadMs: number;
  crossCheck: CrossCheckRow[] | null;
  command: string;
  /** The (arm, scenario, seed) triples without a game: the pass is incomplete and no ratio is given. */
  incomplete: readonly { arm: string; scenario: string; seed: string }[];
}

const s3 = (x: number): string => (Number.isFinite(x) ? x.toFixed(3) : 'n/a');
const r4 = (x: number | null): string => (x === null ? 'n/a' : x.toFixed(4));
const load = (l: readonly number[]): string => `${l.map((x) => x.toFixed(2)).join(', ')} (1, 5, 15 minutes)`;

/** The English cost report (IME-003, IME-006). */
export function renderCostReport(r: CostReportInput): string {
  const L: string[] = [];
  const seeds = Array.from({ length: r.seeds }, (_, k) => `${r.prefix}-${k}`).join(', ');
  L.push('# Imitation cost pass (IME-003)', '');
  L.push(
    `One full game per arm, scenario and seed: the student, default Heuristic 2 and the teacher each play the scenario attacker against the default Heuristic 2 defender on the same scenarios and seeds (${r.scenarios.join(', ')}; seeds ${seeds}; plain, grid line of sight), in a single worker. The cost of a game is the record's wall time in its worker, \`record.ms / 1000\` core-seconds; median and 90th percentile by nearest rank.`,
    '',
  );
  if (r.incomplete.length > 0) {
    L.push('## INCOMPLETE', '');
    L.push(`The pass is incomplete: ${r.incomplete.length} game${r.incomplete.length === 1 ? '' : 's'} of the plan ha${r.incomplete.length === 1 ? 's' : 've'} no record, so the arms do not hold the same positions and no cost ratio is given. Run the same command again with the same --out to play them.`, '');
    for (const m of r.incomplete.slice(0, 40)) L.push(`- ${m.arm}: ${m.scenario}, ${m.seed}`);
    L.push('');
  }
  L.push('## Core-seconds of a full game', '');
  L.push('| arm | spec | games | median | p90 | mean | capped |', '|---|---|---:|---:|---:|---:|---:|');
  for (const arm of COST_ARMS) {
    const p = r.summary.arms[arm].pooled;
    L.push(`| ${ARM_NAMES[arm]} | \`${r.specs[arm]}\` | ${p.games} | ${s3(p.median)} | ${s3(p.p90)} | ${s3(p.mean)} | ${p.capped} |`);
  }
  L.push('', 'Pooled over the scenarios. Per scenario (median / p90):', '');
  L.push(`| scenario | ${COST_ARMS.map((a) => `${ARM_NAMES[a]} median | ${ARM_NAMES[a]} p90`).join(' | ')} |`, `|---|${COST_ARMS.map(() => '---:|---:|').join('')}`);
  for (const sc of r.scenarios) {
    L.push(`| ${sc} | ${COST_ARMS.map((a) => { const c = r.summary.arms[a].perScenario[sc]; return c === undefined ? 'n/a | n/a' : `${s3(c.median)} | ${s3(c.p90)}`; }).join(' | ')} |`);
  }
  L.push('', '## Cost ratios', '');
  if (r.incomplete.length > 0) L.push('Not computed: the pass is incomplete.', '');
  else {
    L.push('Ratios of the pooled medians. PC3 of IME-004 is decided on the core-seconds of the acceptance games themselves (all 14 scenarios); this pass is the cross-check.', '');
    L.push('| ratio | value |', '|---|---:|');
    L.push(`| student / teacher | ${r4(r.summary.ratios.studentOverTeacher)} |`);
    L.push(`| student / default Heuristic 2 | ${r4(r.summary.ratios.studentOverH2)} |`, '');
  }
  L.push('## Cross-check with the acceptance games', '');
  if (r.crossCheck === null) L.push(`Not given: the acceptance run has not been played (pass its ratios with --acceptance-ratios to compare; they must agree within a factor of ${CROSS_CHECK_FACTOR}).`, '');
  else {
    L.push(`The cost ratios of this pass and of the acceptance games must agree within a factor of ${CROSS_CHECK_FACTOR}.`, '');
    L.push('| ratio | this pass | acceptance games | factor | within 1.5 |', '|---|---:|---:|---:|---|');
    for (const c of r.crossCheck) L.push(`| ${c.name} | ${r4(c.pass)} | ${r4(c.acceptance)} | ${c.factor === null ? 'n/a' : c.factor.toFixed(3)} | ${c.agrees === null ? 'not checkable' : c.agrees ? 'yes' : 'NO'} |`);
    L.push('');
    const off = r.crossCheck.filter((c) => c.agrees === false);
    if (off.length > 0) L.push(`The pass and the acceptance games disagree by more than a factor of ${CROSS_CHECK_FACTOR} for ${off.map((c) => c.name).join(' and ')}: the acceptance numbers decide PC3, and the difference is to be explained in the report.`, '');
    else if (r.crossCheck.every((c) => c.agrees === true)) L.push(`Both ratios agree within a factor of ${CROSS_CHECK_FACTOR}.`, '');
  }
  if (r.decisions === null || r.decisionsInfo === null) {
    L.push('## Per decision', '');
    if (r.decisionsSkipped) L.push('The per-decision milliseconds of IMP-005 were explicitly skipped (--no-decision-samples): this report has no per-decision numbers.', '');
    else L.push('No per-decision samples were given (--decision-samples): run the fork timer `eval/imit-cost.eval.ts` and pass its samples file to report the milliseconds per decision of IMP-005.', '');
  } else {
    L.push('## Per decision', '');
    L.push(`Milliseconds of ONE decision of the student on decisions with more than one legal action taken from recorded games, featurisation (\`contextFeatures\` and \`candidateFeatures\` of every legal action) and scoring (\`scoreCandidates\`) timed apart, in a single process. Samples file \`${r.decisionsInfo.path}\` (fork engine pin \`${r.decisionsInfo.enginePin}\`); machine load average before ${load(r.decisionsInfo.loadavgBefore)}, after ${load(r.decisionsInfo.loadavgAfter)}.`, '');
    L.push('| scenario | decisions | calls | featurisation median | featurisation p90 | scoring median | scoring p90 | total median | total p90 |', '|---|---:|---:|---:|---:|---:|---:|---:|---:|');
    const rows: [string, DecisionCell][] = [...r.scenarios.map((sc) => [sc, r.decisions!.perScenario[sc]!] as [string, DecisionCell]), ['pooled', r.decisions.pooled]];
    for (const [name, c] of rows) L.push(`| ${name} | ${c.decisions} | ${c.calls} | ${s3(c.featurise.median)} | ${s3(c.featurise.p90)} | ${s3(c.score.median)} | ${s3(c.score.p90)} | ${s3(c.total.median)} | ${s3(c.total.p90)} |`);
    L.push('');
  }
  L.push('## Setup', '');
  L.push(`- command: \`${r.command}\``);
  L.push(`- teacher: \`${r.teacher.id}\`, ${r.teacher.source}`);
  L.push(`- student model: \`${r.modelPath}\`, model hash \`${r.modelHash}\``);
  L.push(`- model load (read, parse, validate; first, uncached load in this process): ${r.modelLoadMs.toFixed(1)} ms. The arena caches a loaded model per process (keyed by path, mtime and size), so a game does not pay it again; at most the first student game of a worker process includes it once, it is not charged to every game`);
  L.push(`- engine pin: \`${r.enginePin}\``);
  L.push(`- machine load average before the pass: ${load(r.load.before)}`);
  L.push(`- machine load average after the pass: ${load(r.load.after)}`);
  L.push('- the numbers are wall time of single-worker games: run the pass after every other timed job on the machine has finished (the R3 calibration and validation and the R4 cost pass use the same scenarios), and read the numbers with the load averages above', '');
  return `${L.join('\n')}\n`;
}
