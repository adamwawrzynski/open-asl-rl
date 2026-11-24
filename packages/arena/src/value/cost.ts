import { CALIBRATION_SCENARIOS, median, percentileNearestRank } from '../search/calibration';

/** The kinds the fork's sampler times per position (`eval/value-cost.ts`), in its order. */
export const COST_KINDS = ['evaluate', 'learned', 'features', 'rollout'] as const;
export type CostKind = (typeof COST_KINDS)[number];

/** A samples file that is not usable (a bad shape, a missing kind, a non-finite or negative number): the command exits 2 before writing. */
export class ValueCostInputError extends Error {}

/** The samples file of the sampler (schema 1); milliseconds per call. */
export interface CostSamples {
  schema: 1;
  enginePin: string;
  modelHash: string;
  loadavgBefore: number[];
  loadavgAfter: number[];
  config: { perScenario: number; calls: number; warmup: number };
  /** Where the positions come from: the records directory, the files read, the verified decided games that gave a position, their seed prefixes. */
  source: { dir: string; files: string[]; games: number; seedPrefixes: string[] };
  positions: Record<string, number>;
  samples: Record<string, Record<CostKind, number[]>>;
}

const bad = (message: string): ValueCostInputError => new ValueCostInputError(`samples file: ${message}`);
const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

function loadavg(doc: Record<string, unknown>, key: string): number[] {
  const v = doc[key];
  if (!Array.isArray(v) || v.length !== 3 || v.some((x) => typeof x !== 'number' || !Number.isFinite(x))) throw bad(`${key} must be three finite numbers (the 1, 5 and 15 minute load averages)`);
  return [...(v as number[])];
}

function text(doc: Record<string, unknown>, key: string): string {
  const v = doc[key];
  if (typeof v !== 'string' || v === '') throw bad(`${key} must be a non-empty string`);
  return v;
}

/**
 * Validates the samples file (VEX-003): schema 1; the five calibration scenarios, each with every kind present and non-empty, all
 * numbers finite and non-negative; the sample counts consistent with the positions (one rollout per position and `calls` calls of
 * each value per position, which is what "the same positions" means). Throws a `ValueCostInputError` naming what is wrong.
 */
export function parseCostSamples(doc: unknown): CostSamples {
  if (!isRecord(doc)) throw bad('the file must be a JSON object');
  if (doc['schema'] !== 1) throw bad(`unknown schema ${JSON.stringify(doc['schema'])}, only 1 is supported`);
  const enginePin = text(doc, 'enginePin');
  const modelHash = text(doc, 'modelHash');
  const loadavgBefore = loadavg(doc, 'loadavgBefore');
  const loadavgAfter = loadavg(doc, 'loadavgAfter');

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
  const sourceGames = src['games'];
  if (typeof sourceGames !== 'number' || !Number.isSafeInteger(sourceGames) || sourceGames < 1) throw bad('source.games must be a whole number >= 1');
  const source = { dir: src['dir'], files: strings('files'), games: sourceGames, seedPrefixes: strings('seedPrefixes') };

  const positionsDoc = doc['positions'];
  const samplesDoc = doc['samples'];
  if (!isRecord(positionsDoc)) throw bad('positions must be an object of positions per scenario');
  if (!isRecord(samplesDoc)) throw bad('samples must be an object of samples per scenario');
  const extra = Object.keys(samplesDoc).filter((id) => !CALIBRATION_SCENARIOS.includes(id));
  if (extra.length > 0) throw bad(`samples has a scenario that is not one of the five calibration scenarios: ${extra.join(', ')}`);

  const positions: Record<string, number> = {};
  const samples: Record<string, Record<CostKind, number[]>> = {};
  for (const id of CALIBRATION_SCENARIOS) {
    const own = samplesDoc[id];
    if (!isRecord(own)) throw bad(`samples has no entry for scenario ${id}`);
    const n = positionsDoc[id];
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1) throw bad(`positions.${id} must be a whole number >= 1`);
    const kinds = {} as Record<CostKind, number[]>;
    for (const kind of COST_KINDS) {
      const xs = own[kind];
      if (!Array.isArray(xs)) throw bad(`${id}: kind ${kind} is missing`);
      if (xs.length === 0) throw bad(`${id}: kind ${kind} has no samples`);
      xs.forEach((x, i) => {
        if (typeof x !== 'number' || !Number.isFinite(x) || x < 0) throw bad(`${id}: ${kind}[${i}] must be a finite non-negative number of milliseconds`);
      });
      kinds[kind] = [...(xs as number[])];
    }
    const expected: Record<CostKind, number> = { evaluate: n * config.calls, learned: n * config.calls, features: n * config.calls, rollout: n };
    for (const kind of COST_KINDS) {
      if (kinds[kind].length !== expected[kind]) {
        throw bad(`${id}: kind ${kind} has ${kinds[kind].length} samples, expected ${expected[kind]} (${n} positions${kind === 'rollout' ? ', one rollout each' : ` x ${config.calls} calls`}): the kinds were not timed on the same positions`);
      }
    }
    positions[id] = n;
    samples[id] = kinds;
  }
  return { schema: 1, enginePin, modelHash, loadavgBefore, loadavgAfter, config, source, positions, samples };
}

export interface MedianP90 {
  median: number;
  p90: number;
}

/** The numbers of one scenario, or pooled over the five. A ratio or share whose denominator is a zero median is `null`. */
export interface CostCell extends Record<CostKind, MedianP90> {
  positions: number;
  /** The number of timed calls per kind. */
  calls: Record<CostKind, number>;
  /** Median learned / median evaluate. */
  ratioLearnedOverEvaluate: number | null;
  /**
   * The median of the value kind divided by the median of the rollout: a ratio of medians, not a per-rollout share. The rollout is
   * valued by `evaluate`, so `learned` is not the cost of a learned-valued rollout; `learnedAdjusted` is learned / (rollout - evaluate +
   * learned), the share if the rollout's own valuation were the learned value (`null` when the denominator is not positive).
   */
  shareInRollout: { evaluate: number | null; learned: number | null; learnedAdjusted: number | null };
}

export interface CostSummary {
  perScenario: Record<string, CostCell>;
  pooled: CostCell;
}

const over = (a: number, b: number): number | null => (b === 0 ? null : a / b);

function cellOf(samples: Record<CostKind, readonly number[]>, positions: number): CostCell {
  const stat = (kind: CostKind): MedianP90 => ({ median: median(samples[kind]), p90: percentileNearestRank(samples[kind], 0.9) });
  const evaluate = stat('evaluate');
  const learned = stat('learned');
  const features = stat('features');
  const rollout = stat('rollout');
  return {
    positions,
    calls: { evaluate: samples.evaluate.length, learned: samples.learned.length, features: samples.features.length, rollout: samples.rollout.length },
    evaluate,
    learned,
    features,
    rollout,
    ratioLearnedOverEvaluate: over(learned.median, evaluate.median),
    shareInRollout: {
      evaluate: over(evaluate.median, rollout.median),
      learned: over(learned.median, rollout.median),
      learnedAdjusted: rollout.median - evaluate.median + learned.median > 0 ? learned.median / (rollout.median - evaluate.median + learned.median) : null,
    },
  };
}

/** Median and nearest-rank p90 of each kind per scenario and pooled over the five scenarios (all samples together), with ratio and shares. */
export function summarizeCosts(s: CostSamples): CostSummary {
  const perScenario: Record<string, CostCell> = {};
  for (const id of CALIBRATION_SCENARIOS) perScenario[id] = cellOf(s.samples[id]!, s.positions[id]!);
  const pool = (kind: CostKind): number[] => CALIBRATION_SCENARIOS.flatMap((id) => s.samples[id]![kind]);
  const positions = CALIBRATION_SCENARIOS.reduce((a, id) => a + s.positions[id]!, 0);
  return { perScenario, pooled: cellOf({ evaluate: pool('evaluate'), learned: pool('learned'), features: pool('features'), rollout: pool('rollout') }, positions) };
}

const ms = (x: number): string => x.toFixed(3);
const f2 = (x: number | null): string => (x === null ? 'n/a' : x.toFixed(2));
const pct = (x: number | null): string => (x === null ? 'n/a' : `${(100 * x).toFixed(2)}%`);
const load = (l: readonly number[]): string => `${l.map((x) => x.toFixed(2)).join(', ')} (1, 5, 15 minutes)`;

/** The English report (VEX-003) for the experiment notes. `commandLine` is the command that produced it. */
export function renderCostReport(s: CostSamples, summary: CostSummary, commandLine: string): string {
  const rows = [...CALIBRATION_SCENARIOS.map((id) => [id, summary.perScenario[id]!] as const), ['pooled', summary.pooled] as const];
  const L: string[] = [];
  L.push('# Learned value: cost of the value (VEX-003)', '');
  L.push(
    'Milliseconds per call of `evaluateLearned` (the learned value) and of `evaluate` (the hand-weighted value of R3), measured in a separate single-worker pass on positions replayed from the `r4trn` games. ' +
      'Both values are called on the same set of positions, in the same order: each position is timed for `evaluate`, `evaluateLearned`, `valueFeatures` alone and one rollout, and every call is one sample.',
    '',
  );
  L.push('## Milliseconds per call', '');
  L.push('Median and 90th percentile (nearest rank), per scenario and pooled over the five scenarios (all samples together). The rollout is the default preset with one opponent Player Turn, as `mcts2` runs it, including its own final valuation by `evaluate`.', '');
  L.push('| scenario | evaluate median | evaluate p90 | learned median | learned p90 | features median | features p90 | rollout median | rollout p90 |');
  L.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const [name, c] of rows) {
    L.push(`| ${name} | ${ms(c.evaluate.median)} | ${ms(c.evaluate.p90)} | ${ms(c.learned.median)} | ${ms(c.learned.p90)} | ${ms(c.features.median)} | ${ms(c.features.p90)} | ${ms(c.rollout.median)} | ${ms(c.rollout.p90)} |`);
  }
  L.push('', '## Ratio and share of a rollout', '');
  L.push(
    'The ratio learned / evaluate is the median of the learned call divided by the median of the evaluate call. The share of a rollout spent in the value is the median of the value call divided by the median of the rollout: it is a ratio of medians, not a per-rollout share (a rollout calls the value once, at its end, so this is the share of one value call in one rollout). `n/a` when the denominator median is 0.',
    '',
  );
  L.push(
    'The timed rollout is valued by `evaluate` (its own final valuation), so the share of `evaluate` is the share in the rollout as timed, and the learned share is not the cost of a rollout valued by the learned value. The last column adjusts for that: learned median / (rollout median - evaluate median + learned median), the share the learned call would have in a rollout whose final valuation is the learned value (`n/a` when that denominator is not positive).',
    '',
  );
  L.push('| scenario | ratio learned / evaluate | share in a rollout: evaluate | share in a rollout: learned | share: learned (rollout valued by learned) |', '|---|---:|---:|---:|---:|');
  for (const [name, c] of rows) L.push(`| ${name} | ${f2(c.ratioLearnedOverEvaluate)} | ${pct(c.shareInRollout.evaluate)} | ${pct(c.shareInRollout.learned)} | ${pct(c.shareInRollout.learnedAdjusted)} |`);
  L.push('', '## Positions and calls', '');
  L.push(`Positions per scenario: the first state of a Player Turn of the scenario attacker after the previous Player Turn ended (never a finished position), at most ${s.config.perScenario} per scenario, spread evenly over the positions of the replayed games in record order. Timed calls per position and kind: ${s.config.calls} (the rollout: 1); ${s.config.warmup} untimed warm-up calls per kind at the start of the run.`, '');
  L.push('| scenario | positions | evaluate calls | learned calls | features calls | rollout calls |', '|---|---:|---:|---:|---:|---:|');
  for (const [name, c] of rows) L.push(`| ${name} | ${c.positions} | ${c.calls.evaluate} | ${c.calls.learned} | ${c.calls.features} | ${c.calls.rollout} |`);
  L.push('', '## Setup', '');
  L.push(`- command: \`${commandLine}\``);
  L.push('- sampler: `eval/value-cost.eval.ts` of the fork (env `COST_DIR`, `COST_MODEL`, `COST_OUT`, `PER_SCENARIO`, `CALLS`, `WARMUP`), one process, one thread');
  L.push(`- model hash: \`${s.modelHash}\``);
  L.push(`- engine pin: \`${s.enginePin}\``);
  L.push(`- source: \`${s.source.dir}\`, ${s.source.files.length} record file(s) read (${s.source.files.join(', ')}), ${s.source.games} verified decided games gave the positions; seed prefixes of those games: ${s.source.seedPrefixes.join(', ')}`);
  if (s.source.seedPrefixes.some((p) => p !== 'r4trn')) L.push('- WARNING: source seeds are not all r4trn (VEX-003 asks for positions taken from the `r4trn` games)');
  L.push(`- machine load average before the timed pass: ${load(s.loadavgBefore)}`);
  L.push(`- machine load average after the timed pass: ${load(s.loadavgAfter)}`);
  L.push('- the numbers are wall time of one process: a busy machine inflates them, so read them together with the load averages above', '');
  L.push('## Limits of the measurement', '');
  L.push(
    `- Each value is called ${s.config.calls} times in a row on the same position, so every call after the first runs on a warm cache: the numbers are optimistic for the values, the same way for both of them.`,
    '- Every sample includes one microtask hop of the timing wrapper (each call is awaited between the two clock readings); for the sub-millisecond value calls this is a small constant added to both values.',
    '- Only the rollout of the default preset is timed; `mcts2` alternates the `default` and `allin` presets, whose rollouts can cost differently.',
    `- The rollout is timed once per position, so the rollout p90 rests on about ${s.config.perScenario} samples per scenario (the positions per scenario above) and about ${5 * s.config.perScenario} pooled.`,
    '',
  );
  return `${L.join('\n')}\n`;
}
