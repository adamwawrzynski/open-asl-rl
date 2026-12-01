/**
 * The offline gate on teacher agreement (R5, IME-002): pure statistics, no file, no engine. The student and four baselines are scored on the
 * same test decisions and the student's top-1 agreement with the teacher's choice is compared with EACH baseline by a paired cluster bootstrap
 * (clusters `(scenario, baseSeed)`, `validate/stats.ts`). The gate passes when the lower bound of student minus baseline is above 0.05 for every
 * baseline and the student's top-3 agreement is above 0.70.
 *
 * Ties. Every ranking (the student's logits, the context-free baseline) orders equal scores by the LOWEST candidate index: the bot breaks ties
 * that way and the Python trainer's report says so (`tieBreak`). The other baselines are deterministic rankings with the same tie rule.
 */
import { pairedClusterBootstrap } from '../validate/stats';
import { CEILING_EXPLANATION, ceilingTable, ceilingUnlistedNote, type CeilingStats } from './ceiling';

/** The baselines of IME-002, in the order of the spec. */
export const BASELINES = ['uniform', 'firstLegal', 'majorityType', 'contextFree'] as const;
export type Baseline = (typeof BASELINES)[number];
export const ARMS = ['student', ...BASELINES] as const;
export type Arm = (typeof ARMS)[number];

/** What each arm is called in the report. */
export const ARM_LABELS: Readonly<Record<Arm, string>> = {
  student: 'student',
  uniform: 'uniform choice',
  firstLegal: 'first legal action',
  majorityType: 'most frequent type',
  contextFree: 'context-free scorer',
};

/** The lower bound of student minus baseline top-1 must be ABOVE this for every baseline. */
export const MIN_LOWER_BOUND = 0.05;
/** The student's top-3 agreement must be ABOVE this. */
export const MIN_TOP3 = 0.7;
/** The bootstrap of the gate: resamples and generator seed, fixed (the report states them). */
export const DEFAULT_RESAMPLES = 2000;
export const DEFAULT_SEED = 1;
export const LEVEL = 0.95;

export type GateLabel = 'pass' | 'fail: not better than baseline' | 'fail: top-3 too low';

/** The agreement of one arm on one decision (or the mean over many): the share of top-1 and top-3 hits, in [0, 1]. */
export interface Agreement {
  top1: number;
  top3: number;
}

/** One test decision as the gate reads it, scored by the student and every baseline. */
export interface GateSample {
  scenario: string;
  baseSeed: string;
  /** The action type (a name) of the teacher's chosen action. */
  actionType: string;
  n: number;
  arms: Record<Arm, Agreement>;
}

/** One test decision before scoring. */
export interface RawDecision {
  scenario: string;
  baseSeed: string;
  actionType: string;
  /** The number of legal actions (at least 2: a forced decision is no sample). */
  n: number;
  /** The index of the teacher's action in the legal list. */
  chosen: number;
  /** The action type index of every legal action. */
  candidateTypes: readonly number[];
  /** The student's logits, one per legal action. */
  studentLogits: readonly number[];
  /** The context-free baseline's three best indices (fewer when n < 3), best first. */
  contextFreeTop3: readonly number[];
}

/** The indices of `logits` from the highest to the lowest, equal values by the LOWEST index. */
export function rankByLogit(logits: readonly number[]): number[] {
  return logits.map((_, i) => i).sort((a, b) => logits[b]! - logits[a]! || a - b);
}

/**
 * The action types in order of how often the TRAIN split's chosen actions have them (the most frequent first, equal counts by the lower type
 * index); a type that never occurs comes after all that do, by type index. `counts[t]` is the count of type `t`; `nTypes` the vocabulary size.
 */
export function typeFrequencyRanking(counts: readonly number[], nTypes: number): number[] {
  return Array.from({ length: nTypes }, (_, t) => t).sort((a, b) => (counts[b] ?? 0) - (counts[a] ?? 0) || a - b);
}

/**
 * The candidate indices ordered for the "most frequent type" baseline: by the rank of the candidate's type in `typeRank` (a type missing from it
 * ranks after every listed one, by type index), equal ranks by the lowest index. The first element is the first legal action of the most frequent
 * type among the legal ones; the first three are its top-3.
 */
export function majorityRanking(candidateTypes: readonly number[], typeRank: readonly number[]): number[] {
  const position = new Map(typeRank.map((t, i) => [t, i] as const));
  const key = (i: number): number => position.get(candidateTypes[i]!) ?? typeRank.length + candidateTypes[i]!;
  return candidateTypes.map((_, i) => i).sort((a, b) => key(a) - key(b) || a - b);
}

const hits = (ranking: readonly number[], chosen: number): Agreement => ({ top1: ranking[0] === chosen ? 1 : 0, top3: ranking.slice(0, 3).includes(chosen) ? 1 : 0 });

/** Scores one decision: the student from its logits, the four baselines (the `typeRank` of the majority baseline comes from the train split). */
export function scoreDecision(d: RawDecision, typeRank: readonly number[]): GateSample {
  const where = `${d.scenario} ${d.baseSeed}`;
  if (!Number.isInteger(d.n) || d.n < 2) throw new Error(`gate: ${where}: ${d.n} legal action(s), fewer than 2 (a forced decision is no sample)`);
  if (!Number.isInteger(d.chosen) || d.chosen < 0 || d.chosen >= d.n) throw new Error(`gate: ${where}: chosen ${d.chosen} is not an index of the ${d.n} legal actions`);
  if (d.studentLogits.length !== d.n) throw new Error(`gate: ${where}: ${d.studentLogits.length} logits for ${d.n} legal actions`);
  if (d.candidateTypes.length !== d.n) throw new Error(`gate: ${where}: ${d.candidateTypes.length} candidate types for ${d.n} legal actions`);
  const cf = d.contextFreeTop3;
  if (cf.length !== Math.min(3, d.n) || cf.some((i) => !Number.isInteger(i) || i < 0 || i >= d.n) || new Set(cf).size !== cf.length) {
    throw new Error(`gate: ${where}: the context-free baseline gave ${JSON.stringify(cf)} for ${d.n} legal actions, expected ${Math.min(3, d.n)} distinct indices`);
  }
  return {
    scenario: d.scenario,
    baseSeed: d.baseSeed,
    actionType: d.actionType,
    n: d.n,
    arms: {
      student: hits(rankByLogit(d.studentLogits), d.chosen),
      uniform: { top1: 1 / d.n, top3: Math.min(3, d.n) / d.n },
      firstLegal: hits(Array.from({ length: d.n }, (_, i) => i), d.chosen),
      majorityType: hits(majorityRanking(d.candidateTypes, typeRank), d.chosen),
      contextFree: hits(cf, d.chosen),
    },
  };
}

export interface GateDecision {
  label: GateLabel;
  pass: boolean;
  /** The baselines whose lower bound is not above 0.05, in the order of `BASELINES`. */
  notBeaten: Baseline[];
  top3: number;
  /** True when top-3 is not above 0.70 (also when the label is `not better than baseline`: the report lists it). */
  top3Low: boolean;
  reason: string;
}

const f3 = (x: number): string => (Number.isNaN(x) ? 'n/a' : x.toFixed(3));

/**
 * The decision of IME-002: `pass` when the lower bound is above 0.05 against EVERY baseline and top-3 is above 0.70 (both strict);
 * `fail: not better than baseline` when any baseline is not beaten (also when top-3 is low too: `top3Low` records it); else `fail: top-3 too low`.
 */
export function decideGate(i: { lowerBounds: Record<Baseline, number>; top3: number }): GateDecision {
  const notBeaten = BASELINES.filter((b) => !(i.lowerBounds[b] > MIN_LOWER_BOUND));
  const top3Low = !(i.top3 > MIN_TOP3);
  if (notBeaten.length > 0) {
    return {
      label: 'fail: not better than baseline',
      pass: false,
      notBeaten,
      top3: i.top3,
      top3Low,
      reason: `not better than baseline: the lower bound of student minus baseline top-1 is not above ${MIN_LOWER_BOUND} against ${notBeaten.map((b) => ARM_LABELS[b]).join(', ')}${top3Low ? `; the top-3 agreement ${f3(i.top3)} is also not above ${MIN_TOP3.toFixed(2)}` : ''}`,
    };
  }
  if (top3Low) {
    return { label: 'fail: top-3 too low', pass: false, notBeaten, top3: i.top3, top3Low, reason: `top-3 too low: the student's top-3 agreement ${f3(i.top3)} is not above ${MIN_TOP3.toFixed(2)}` };
  }
  return { label: 'pass', pass: true, notBeaten, top3: i.top3, top3Low, reason: `pass: the lower bound is above ${MIN_LOWER_BOUND} against every baseline and the top-3 agreement ${f3(i.top3)} is above ${MIN_TOP3.toFixed(2)}` };
}

export interface Comparison {
  baseline: Baseline;
  studentTop1: number;
  baselineTop1: number;
  diff: number;
  /** The 95% percentile interval of the paired cluster bootstrap; `lo` is what the gate compares with 0.05. */
  lo: number;
  hi: number;
}

export interface TableRow {
  name: string;
  samples: number;
  arms: Record<Arm, Agreement>;
}

export interface GateEvaluation {
  samples: number;
  clusters: number;
  overall: Record<Arm, Agreement>;
  comparisons: Comparison[];
  perScenario: TableRow[];
  perActionType: TableRow[];
  bootstrap: { resamples: number; seed: number; level: number };
  decision: GateDecision;
}

function meanArms(rows: readonly GateSample[]): Record<Arm, Agreement> {
  const out = {} as Record<Arm, Agreement>;
  for (const arm of ARMS) out[arm] = { top1: rows.reduce((a, r) => a + r.arms[arm].top1, 0) / rows.length, top3: rows.reduce((a, r) => a + r.arms[arm].top3, 0) / rows.length };
  return out;
}

function table(samples: readonly GateSample[], nameOf: (s: GateSample) => string): TableRow[] {
  const groups = new Map<string, GateSample[]>();
  for (const s of samples) {
    const g = groups.get(nameOf(s));
    if (g) g.push(s);
    else groups.set(nameOf(s), [s]);
  }
  return [...groups.keys()]
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((name) => ({ name, samples: groups.get(name)!.length, arms: meanArms(groups.get(name)!) }));
}

/** The statistics of the gate over scored test decisions: the agreements, the paired bootstrap against every baseline, the tables and the decision. */
export function evaluateGate(samples: readonly GateSample[], opts: { resamples?: number; seed?: number } = {}): GateEvaluation {
  if (samples.length === 0) throw new Error('gate: no samples to evaluate');
  const resamples = opts.resamples ?? DEFAULT_RESAMPLES;
  const seed = opts.seed ?? DEFAULT_SEED;
  const byCluster = new Map<string, GateSample[]>();
  for (const s of samples) {
    const key = `${s.scenario}\u0000${s.baseSeed}`;
    const g = byCluster.get(key);
    if (g) g.push(s);
    else byCluster.set(key, [s]);
  }
  const clusters = [...byCluster.values()];
  const comparisons: Comparison[] = BASELINES.map((baseline) => {
    const stats = pairedClusterBootstrap(
      clusters.map((c) => c.map((s) => [s.arms.student.top1, s.arms[baseline].top1] as const)),
      { seed, resamples, level: LEVEL },
    );
    return { baseline, studentTop1: stats.aRate, baselineTop1: stats.bRate, diff: stats.diff, lo: stats.lo, hi: stats.hi };
  });
  const overall = meanArms(samples);
  const lowerBounds = Object.fromEntries(comparisons.map((c) => [c.baseline, c.lo])) as Record<Baseline, number>;
  return {
    samples: samples.length,
    clusters: clusters.length,
    overall,
    comparisons,
    perScenario: table(samples, (s) => s.scenario),
    perActionType: table(samples, (s) => s.actionType),
    bootstrap: { resamples, seed, level: LEVEL },
    decision: decideGate({ lowerBounds, top3: overall.student.top3 }),
  };
}

// ------------------------------------------------------------------------------------------------------------------ report

/** The knobs of the run: anything but the defaults (or an overwrite of an earlier record) is flagged, since a borderline verdict could be re-rolled with them. */
export interface GateSettings {
  resamples: number;
  seed: number;
  force: boolean;
  /** `gate.json` of an earlier run was replaced (it is kept as `gate.json.<sha8>.bak`). */
  overwrote: boolean;
  nonDefault: boolean;
}

export function gateSettings(o: { resamples: number; seed: number; force: boolean; overwrote: boolean }): GateSettings {
  return { ...o, nonDefault: o.resamples !== DEFAULT_RESAMPLES || o.seed !== DEFAULT_SEED || o.overwrote };
}

export interface GateReportInput {
  evaluation: GateEvaluation;
  /** The feature schema the gate ran with (the model's and the dataset's, which are equal): named in the setup when given (IMF-002). */
  featureSchema?: number;
  /** Forced decisions (one legal action) the extraction left out: they are no sample. */
  forced: number;
  dataset: { path: string; hash: string; engineCommit: string; counts: { train: number; validation: number; test: number } };
  model: { path: string; hash: string; fileSha256: string; datasetHash: string };
  baseline: { path: string; configHash: string };
  /** The separability ceiling of the test split (IMF-004), computed in the same pass; its section is left out when absent. */
  ceiling?: CeilingStats;
  /** The bootstrap settings of the run and whether it overwrote an earlier gate record. */
  settings: GateSettings;
  command: string;
  /** The load averages (1, 5, 15 minutes) before and after the gate run. */
  loadavg: { before: number[]; after: number[] } | null;
}

const f4 = (x: number): string => (Number.isNaN(x) ? 'n/a' : x.toFixed(4));
const load = (l: readonly number[]): string => `${l.map((x) => x.toFixed(2)).join(', ')} (1, 5, 15 minutes)`;

function armTable(rows: readonly TableRow[], first: string): string[] {
  const head = ['| ' + first + ' | samples | ' + ARMS.map((a) => `${ARM_LABELS[a]} top-1 | ${ARM_LABELS[a]} top-3`).join(' | ') + ' |'];
  head.push(`|---|---:|${ARMS.map(() => '---:|---:|').join('')}`);
  for (const r of rows) head.push(`| ${r.name} | ${r.samples} | ${ARMS.map((a) => `${f4(r.arms[a].top1)} | ${f4(r.arms[a].top3)}`).join(' | ')} |`);
  return head;
}

/** The English gate report (IME-002, IME-006). */
export function renderGateReport(r: GateReportInput): string {
  const e = r.evaluation;
  const d = e.decision;
  const L: string[] = [];
  L.push('# Imitation gate (IME-002)', '');
  if (r.settings.nonDefault) {
    const why = [
      ...(r.settings.seed !== DEFAULT_SEED ? [`seed ${r.settings.seed} (the gate's seed is ${DEFAULT_SEED})`] : []),
      ...(r.settings.resamples !== DEFAULT_RESAMPLES ? [`${r.settings.resamples} resamples (the gate's number is ${DEFAULT_RESAMPLES})`] : []),
      ...(r.settings.overwrote ? ['this run overwrote an earlier gate record with --force (kept as gate.json.<sha8>.bak)'] : []),
    ];
    L.push(`> **NON-DEFAULT SETTINGS**: ${why.join('; ')}. The thresholds were fixed before any data; a verdict from changed bootstrap settings is not the gate's verdict unless the change is explained.`, '');
  }
  L.push('## Decision', '');
  L.push(`**${d.label}**: ${d.reason}`);
  if (d.pass) L.push('', 'The experiment goes on: the acceptance run may be played.');
  else L.push('', 'A failing gate stops the experiment: no acceptance run is played (IME-002).');
  L.push('');
  if (d.notBeaten.length > 0) L.push(`Baselines not beaten (lower bound not above ${MIN_LOWER_BOUND}): ${d.notBeaten.map((b) => ARM_LABELS[b]).join(', ')}.`, '');
  if (d.top3Low && !d.pass && d.label !== 'fail: top-3 too low') L.push(`The student's top-3 agreement ${f4(d.top3)} is also not above ${MIN_TOP3.toFixed(2)} (too low).`, '');
  L.push('## Setup', '');
  L.push(`- command: \`${r.command}\``);
  L.push(`- dataset: \`${r.dataset.path}\`, hash (sha256 of manifest.json) \`${r.dataset.hash}\`; ${r.dataset.counts.train} train, ${r.dataset.counts.validation} validation, ${r.dataset.counts.test} test samples`);
  if (r.featureSchema !== undefined) L.push(`- feature schema: ${r.featureSchema} (the model and the dataset name the same schema)`);
  L.push(`- engine pin of the dataset: \`${r.dataset.engineCommit}\``);
  L.push(`- model: \`${r.model.path}\`, model hash \`${r.model.hash}\` (file sha256 \`${r.model.fileSha256}\`), trained on the dataset \`${r.model.datasetHash}\``);
  L.push(`- context-free baseline: predictions \`${r.baseline.path}\`, configuration hash \`${r.baseline.configHash}\``);
  L.push(`- evaluated: the test split of the dataset (${e.samples} decisions with more than one legal action in ${e.clusters} (scenario, baseSeed) clusters); the ${r.forced} forced decisions (one legal action) were left out by the extraction and are no sample`);
  L.push(`- bootstrap: paired cluster bootstrap over (scenario, baseSeed) clusters, ${e.bootstrap.resamples} resamples, seed ${e.bootstrap.seed}, ${Math.round(e.bootstrap.level * 100)}% percentile interval (\`validate/stats.ts\`)`);
  L.push(`- the gate passes when the lower bound of student minus baseline top-1 is above ${MIN_LOWER_BOUND} against EVERY baseline and the student's top-3 is above ${MIN_TOP3.toFixed(2)}`);
  L.push('- every ranking orders equal scores by the lowest index of the legal list (the bot and the trainer do the same)');
  if (r.loadavg !== null) {
    L.push(`- machine load average before: ${load(r.loadavg.before)}`);
    L.push(`- machine load average after: ${load(r.loadavg.after)}`);
  }
  L.push('', '## Baselines', '');
  L.push('Uniform choice: the expected agreement `1/n` per decision (top-3: `min(3, n)/n`). First legal action. Most frequent type: the legal action types are ordered by how often the TRAIN split\'s teacher actions have them, and the first legal action of the most frequent legal type is chosen (top-3: the first three in that order). Context-free scorer: the same candidate network without the context input, trained with the same configuration, scored by `asl_rl.baseline_predict`.', '');
  L.push('| baseline | top-1 | student top-1 | difference | lower bound | upper bound | beaten (lower bound above 0.05) |', '|---|---:|---:|---:|---:|---:|---|');
  for (const c of e.comparisons) L.push(`| ${ARM_LABELS[c.baseline]} | ${f4(c.baselineTop1)} | ${f4(c.studentTop1)} | ${f4(c.diff)} | ${f4(c.lo)} | ${f4(c.hi)} | ${c.lo > MIN_LOWER_BOUND ? 'yes' : 'NO'} |`);
  L.push('', `Student top-1 ${f4(e.overall.student.top1)}, top-3 ${f4(e.overall.student.top3)} (the gate needs top-3 above ${MIN_TOP3.toFixed(2)}).`, '');
  if (r.ceiling !== undefined) {
    L.push('## Separability ceiling of the test split (IMF-004)', '', CEILING_EXPLANATION, '');
    L.push(`Ceiling over all ${r.ceiling.decisions} test decisions: ${r.ceiling.ceiling === null ? 'n/a' : f4(r.ceiling.ceiling)} (student top-1 ${f4(e.overall.student.top1)}). Computed in the single opening of the test split, from the same decisions the student is scored on; the gate has no threshold on it (the thresholds of IMF-004 are on the validation split, checked before training).`, '');
    L.push(...ceilingTable(r.ceiling), '', ceilingUnlistedNote(r.ceiling), '');
  }
  L.push('## Per scenario', '', ...armTable(e.perScenario, 'scenario'), '');
  L.push('## Per action type', '', 'The action type of the teacher\'s chosen action.', '', ...armTable(e.perActionType, 'action type'), '');
  return `${L.join('\n')}\n`;
}
