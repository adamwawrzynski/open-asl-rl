import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadValueModel, predictAttackerWin, type ValueModel } from '@asl/bots';
import {
  DEFAULT_RESAMPLES,
  DEFAULT_SEED,
  GATE_TURNS,
  R3_BASELINE_AUC,
  aucByGroup,
  calibrationTable,
  decideValueGate,
  evaluateFromFeatures,
  logLoss,
  pairedAucDifference,
  pooledAuc,
  type CalibrationBin,
  type ValueGateVerdict,
} from './gate';
import { ValueTrainInputError, readTestRows, type Row, type RowsFileInfo } from './rows';

/** The stop message of VEX-002 for a learned value that is not better than `evaluate`. */
export const STOP_MESSAGE = 'R4 stops: learned value not better';

export interface GateRunOptions {
  /** The model JSON (VAL-003), loaded with `loadValueModel`. */
  model: string;
  /** The rows file of the extractor over the second R3 gate (seeds `gate*`). */
  rows: string;
  out: string;
  /** Default 2000. */
  resamples?: number;
  /** Default 1. */
  seed?: number;
  force?: boolean;
}

/** JSON has no NaN: an undefined number (a one-class AUC) is `null`. */
type Num = number | null;
const num = (x: number): Num => (Number.isNaN(x) ? null : x);

interface Comparison {
  rows: number;
  aucLearned: Num;
  aucBaseline: Num;
  diff: Num;
  ci: [number, number] | null;
  resamplesUsed: number;
}

export interface GateReport {
  schema: 1;
  verdict: ValueGateVerdict;
  reason: string;
  model: { path: string; hash: string; provenance: ValueModel['provenance'] };
  rows: RowsFileInfo & { clusters: number };
  bootstrap: { resamples: number; seed: number; resamplesUsed: number; clusters: number };
  baselineCheck: { expected: number; observed: Num; reproduced: boolean };
  /** The pre-registered comparison: the turn 2 and 4 rows. */
  gate: Comparison & { games: number; clusters: number };
  /** The reported extra: all Player Turns. */
  all: Comparison;
  perTurn: { turn: number; n: number; aucLearned: Num; aucBaseline: Num }[];
  perScenario: { scenario: string; n: number; wins: number; aucLearned: Num; aucBaseline: Num }[];
  /** Mean log-loss of the learned probability and of `(evaluate + 1) / 2` read as a probability. */
  logLoss: { gate: { learned: Num; baseline: Num }; all: { learned: Num; baseline: Num } };
  calibration: CalibrationBin[];
  counts: { games: number; rows: number; clusters: number; gateRows: number; perScenario: Record<string, { games: number; rows: number; clusters: number }> };
}

export interface GateRunResult {
  report: GateReport;
  /** 0 for `pass`, 1 for every other verdict. */
  exitCode: 0 | 1;
  gateJsonPath: string;
  gateMdPath: string;
}

function writeAtomic(path: string, data: string): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

function readModel(path: string): ValueModel {
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new ValueTrainInputError(`--model ${path}: cannot be read as JSON (${(e as Error).message})`);
  }
  try {
    return loadValueModel(doc);
  } catch (e) {
    throw new ValueTrainInputError(`--model ${path}: ${(e as Error).message}`);
  }
}

/**
 * `arena value-gate` (VEX-002): scores the test rows with the learned value and with the hand-weighted `evaluate` (from the
 * same feature vectors, the same positions), compares the pooled AUCs on the Player Turn 2 and 4 rows with the paired cluster
 * bootstrap, and writes `gate.json` and `gate.md`. Plays no game and starts no pool. Every refusal (a `ValueTrainInputError`)
 * comes before anything is written.
 */
export function runValueGate(opts: GateRunOptions, io: { stdout: { write(s: string): unknown } }): GateRunResult {
  const outDir = resolve(opts.out);
  const modelPath = resolve(opts.model);
  const rowsPath = resolve(opts.rows);
  const resamples = opts.resamples ?? DEFAULT_RESAMPLES;
  const seed = opts.seed ?? DEFAULT_SEED;
  const gateJsonPath = join(outDir, 'gate.json');
  const gateMdPath = join(outDir, 'gate.md');

  // 1. everything that can be refused, before anything is written
  if (!Number.isSafeInteger(resamples) || resamples < 1) throw new ValueTrainInputError(`--resamples must be a positive whole number, got ${resamples}`);
  if (!Number.isSafeInteger(seed) || seed < 0) throw new ValueTrainInputError(`--seed must be a non-negative whole number, got ${seed}`);
  const model = readModel(modelPath);
  const test = readTestRows(rowsPath);
  if (existsSync(outDir) && !statSync(outDir).isDirectory()) throw new ValueTrainInputError(`--out ${outDir} exists and is not a directory`);
  if (!opts.force) {
    for (const p of [gateJsonPath, gateMdPath]) if (existsSync(p)) throw new ValueTrainInputError(`${p} already exists; pass --force to overwrite it`);
  }

  // 2. score: the same positions for both values
  const all = test.rows;
  const learned = all.map((r) => predictAttackerWin(r.features, model));
  const baseline = all.map((r) => evaluateFromFeatures(r.features));
  const baselineProb = baseline.map((b) => (b + 1) / 2);
  const gateAt = all.flatMap((r, i) => (GATE_TURNS.includes(r.turn) ? [i] : []));
  const pick = <T>(xs: readonly T[], at: readonly number[]): T[] => at.map((i) => xs[i]!);
  const gateRows = pick(all, gateAt);
  const gateLearned = pick(learned, gateAt);
  const gateBaseline = pick(baseline, gateAt);

  const pairedGate = pairedAucDifference(gateRows, gateLearned, gateBaseline, { resamples, seed });
  const decision = decideValueGate({ aucLearned: pairedGate.aucA, aucBaseline: pairedGate.aucB, ci: pairedGate.ci, resamples, resamplesUsed: pairedGate.resamplesUsed });
  const pairedAll = pairedAucDifference(all, learned, baseline, { resamples, seed });
  const comparison = (rows: number, p: typeof pairedGate): Comparison => ({
    rows,
    aucLearned: num(p.aucA),
    aucBaseline: num(p.aucB),
    diff: num(p.diff),
    ci: p.ci,
    resamplesUsed: p.resamplesUsed,
  });

  const turns = [...new Set(all.map((r) => r.turn))].sort((a, b) => a - b);
  const perTurn = turns.map((turn) => {
    const at = all.flatMap((r, i) => (r.turn === turn ? [i] : []));
    return { turn, n: at.length, aucLearned: num(pooledAuc(pick(all, at), pick(learned, at))), aucBaseline: num(pooledAuc(pick(all, at), pick(baseline, at))) };
  });
  const byScenarioLearned = aucByGroup(gateRows, gateLearned, (r) => r.scenario);
  const byScenarioBaseline = aucByGroup(gateRows, gateBaseline, (r) => r.scenario);
  const perScenario = byScenarioLearned.map((g, i) => ({ scenario: g.group, n: g.n, wins: g.wins, aucLearned: num(g.auc), aucBaseline: num(byScenarioBaseline[i]!.auc) }));

  const gateLabels = gateRows.map((r) => r.attackerWon);
  const allLabels = all.map((r) => r.attackerWon);
  const gateProbBaseline = pick(baselineProb, gateAt);

  const countsOf = (rows: readonly Row[]): { games: number; rows: number; clusters: number } => ({
    games: new Set(rows.map((r) => r.game)).size,
    rows: rows.length,
    clusters: new Set(rows.map((r) => `${r.scenario}\u0000${r.baseSeed}`)).size,
  });
  const scenarios = [...new Set(all.map((r) => r.scenario))].sort();
  const report: GateReport = {
    schema: 1,
    verdict: decision.verdict,
    reason: decision.reason,
    model: { path: modelPath, hash: model.hash, provenance: model.provenance },
    rows: { ...test.file, clusters: test.clusters },
    bootstrap: { resamples, seed, resamplesUsed: pairedGate.resamplesUsed, clusters: pairedGate.clusters },
    baselineCheck: { expected: R3_BASELINE_AUC, observed: num(pairedGate.aucB), reproduced: decision.baselineReproduced },
    gate: { ...comparison(gateRows.length, pairedGate), games: countsOf(gateRows).games, clusters: pairedGate.clusters },
    all: comparison(all.length, pairedAll),
    perTurn,
    perScenario,
    logLoss: {
      gate: { learned: num(logLoss(gateLearned, gateLabels)), baseline: num(logLoss(gateProbBaseline, gateLabels)) },
      all: { learned: num(logLoss(learned, allLabels)), baseline: num(logLoss(baselineProb, allLabels)) },
    },
    calibration: calibrationTable(gateLearned, gateLabels),
    counts: {
      ...countsOf(all),
      gateRows: gateRows.length,
      perScenario: Object.fromEntries(scenarios.map((s) => [s, countsOf(all.filter((r) => r.scenario === s))])),
    },
  };

  // 3. write
  mkdirSync(outDir, { recursive: true });
  writeAtomic(gateJsonPath, `${JSON.stringify(report, null, 2)}\n`);
  writeAtomic(gateMdPath, renderGateReport(report));
  const g = report.gate;
  io.stdout.write(
    `value-gate: ${test.rows.length} test rows, ${test.games} games, ${test.clusters} clusters; ${g.rows} gate rows (Player Turn ${GATE_TURNS.join(' and ')})\n` +
      `learned AUC ${fmt(g.aucLearned)}, evaluate AUC ${fmt(g.aucBaseline)}, difference ${fmt(g.diff)} (95% interval ${interval(g.ci)}; ${report.bootstrap.resamplesUsed} of ${resamples} resamples used)\n` +
      `verdict: ${decision.verdict}\n${decision.reason}\n`,
  );
  if (decision.verdict === 'learned value not better') io.stdout.write(`${STOP_MESSAGE}\n`);
  else if (decision.verdict !== 'pass') io.stdout.write(`R4 stops: no gate verdict (${decision.verdict}); the data must be fixed and the gate run again\n`);
  io.stdout.write(`wrote ${gateJsonPath} and ${gateMdPath}\n`);
  return { report, exitCode: decision.verdict === 'pass' ? 0 : 1, gateJsonPath, gateMdPath };
}

const fmt = (x: Num, digits = 4): string => (x === null ? 'n/a' : x.toFixed(digits));
const interval = (ci: [number, number] | null): string => (ci === null ? 'n/a' : `${ci[0].toFixed(4)} to ${ci[1].toFixed(4)}`);

function comparisonTable(c: Comparison): string[] {
  return [
    '| rows | learned AUC | evaluate AUC | difference | 95% interval of the difference | resamples used |',
    '|---:|---:|---:|---:|---:|---:|',
    `| ${c.rows} | ${fmt(c.aucLearned)} | ${fmt(c.aucBaseline)} | ${fmt(c.diff)} | ${interval(c.ci)} | ${c.resamplesUsed} |`,
  ];
}

/** The English report for the experiment notes. */
export function renderGateReport(r: GateReport): string {
  const L: string[] = [];
  L.push('# Learned value: predictive gate (VEX-002)', '');
  L.push('## Verdict', '');
  L.push(`**${r.verdict}**: ${r.reason}`);
  if (r.verdict === 'learned value not better') L.push('', `${STOP_MESSAGE} (no search validation, no delivery).`);
  L.push('');
  L.push(`- model: \`${r.model.path}\`, hash \`${r.model.hash}\` (trained on ${r.model.provenance.rows} rows of ${r.model.provenance.games} games, lambda ${r.model.provenance.lambda}, seed prefix ${r.model.provenance.seedPrefix})`);
  L.push(`- test rows: \`${r.rows.path}\`, sha256 \`${r.rows.sha256}\``);
  L.push(`- bootstrap: ${r.bootstrap.resamples} resamples of the ${r.bootstrap.clusters} (scenario, baseSeed) clusters of the gate rows, seed ${r.bootstrap.seed}, 95% percentile interval; ${r.bootstrap.resamplesUsed} resamples used (a resample with one class has no AUC and is dropped)`);
  L.push('- pass iff the learned AUC is higher than the AUC of evaluate AND the lower bound of the interval of the difference is above 0; fewer than 90% usable resamples is insufficient data', '');
  L.push('## Gate rows', '');
  L.push(`The Player Turn ${GATE_TURNS.join(' and ')} rows of the second R3 gate (${r.gate.rows} rows, ${r.gate.games} games, ${r.gate.clusters} clusters). Both values score the same positions; the positive class is "the scenario attacker wins".`, '');
  L.push(...comparisonTable(r.gate), '');
  L.push('## Baseline check', '');
  L.push(`The pooled AUC of evaluate on the gate rows is ${fmt(r.baselineCheck.observed)}; rounded to 3 decimals it must equal the ${r.baselineCheck.expected} of the second R3 gate: **${r.baselineCheck.reproduced ? 'reproduced' : 'NOT reproduced'}**.`, '');
  L.push('## All Player Turns', '');
  L.push('A reported extra, not part of the verdict.', '', ...comparisonTable(r.all), '');
  L.push('## Per Player Turn', '');
  L.push('Pooled AUC of both values on all rows of the turn.', '');
  L.push('| turn | rows | learned AUC | evaluate AUC |', '|---:|---:|---:|---:|');
  for (const t of r.perTurn) L.push(`| ${t.turn} | ${t.n} | ${fmt(t.aucLearned)} | ${fmt(t.aucBaseline)} |`);
  L.push('', '## Per scenario', '');
  L.push('On the gate rows; n/a when a scenario has rows of one class only.', '');
  L.push('| scenario | rows | learned AUC | evaluate AUC |', '|---|---:|---:|---:|');
  for (const s of r.perScenario) L.push(`| ${s.scenario} | ${s.n} | ${fmt(s.aucLearned)} | ${fmt(s.aucBaseline)} |`);
  L.push('', '## Log-loss', '');
  L.push('Mean log-loss of the learned probability and of (evaluate + 1) / 2 read as a probability (both clipped to [1e-12, 1 - 1e-12]); lower is better.', '');
  L.push('| rows | learned | evaluate |', '|---|---:|---:|');
  L.push(`| gate rows | ${fmt(r.logLoss.gate.learned, 6)} | ${fmt(r.logLoss.gate.baseline, 6)} |`);
  L.push(`| all rows | ${fmt(r.logLoss.all.learned, 6)} | ${fmt(r.logLoss.all.baseline, 6)} |`, '');
  L.push('## Calibration', '');
  L.push('The learned probability on the gate rows in ten bins.', '');
  L.push('| bin | n | mean predicted | observed attacker win rate |', '|---|---:|---:|---:|');
  for (const b of r.calibration) L.push(`| ${b.lo.toFixed(1)} to ${b.hi.toFixed(1)}${b.bin === 9 ? ' (incl.)' : ''} | ${b.n} | ${fmt(b.meanPredicted)} | ${fmt(b.observedRate)} |`);
  L.push('', '## Test rows', '');
  L.push(`${r.counts.games} games, ${r.counts.rows} rows, ${r.counts.clusters} clusters (${r.counts.gateRows} gate rows).`, '');
  L.push('| scenario | games | rows | clusters |', '|---|---:|---:|---:|');
  for (const [id, c] of Object.entries(r.counts.perScenario)) L.push(`| ${id} | ${c.games} | ${c.rows} | ${c.clusters} |`);
  return `${L.join('\n')}\n`;
}
