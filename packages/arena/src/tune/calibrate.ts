import type { RunRef } from '../provenance';
import type { CandidateResult, WinCount } from './evaluate';

/**
 * The pure part of the calibration (TUN-005): the noise, cost and gate figures of the default vector evaluated several
 * times under different seed sets. The runner that plays the games is in `calibrateRun.ts`.
 */

/** The gate: when the SD of the default's objective exceeds this at the affordable n, there is no campaign. */
export const GATE_SD = 0.03;
/** The SD the campaign sizing aims for (TUN-005: the smallest games per candidate whose objective SD is at most this). */
export const TARGET_SD = 0.02;
/** Game-count multipliers the projection lists. */
const MULTIPLIERS: readonly number[] = [1, 1.5, 2, 3, 4];

/** One evaluation of one candidate under one seed set, with what it cost. */
export interface CalibrationEval {
  label: 'default' | 'all-in';
  /** The generation-0 seed prefix the games used (`cal<k>-g0`, `calP-g0`). */
  seedPrefix: string;
  objective: number;
  perOpponent: Record<string, WinCount>;
  perScenario: Record<string, WinCount>;
  failed: number;
  flagged: boolean;
  diagnostics: CandidateResult['diagnostics'];
  /** Games queued for the candidate. */
  games: number;
  /** Wall clock around the `evaluateGeneration` call. */
  wallSeconds: number;
  /** The sum of the per-game play times (`ms` of the records), so the CPU time the games needed. */
  coreSeconds: number;
  /** `coreSeconds / (workers x wallSeconds)`. */
  efficiency: number;
}

export interface CampaignSize {
  popSize: number;
  generations: number;
}

export interface CampaignEstimate extends CampaignSize {
  /** `generations x popSize x meanWallPerCandidate`. */
  wallSecondsFromWall: number;
  wallHoursFromWall: number;
  /** `generations x popSize x meanCoreSeconds / (workers x meanEfficiency)`. */
  wallSecondsFromCore: number;
  wallHoursFromCore: number;
}

export interface CalibrationInput {
  repeats: CalibrationEval[];
  probe: CalibrationEval | null;
  workers: number;
  /** Weight and games per scenario of each opponent, for the binomial model SD. */
  opponents: { spec: string; weight: number; gamesPerScenario: number }[];
  campaigns?: CampaignSize[];
}

export interface CalibrationAggregate {
  n: number;
  gamesPerCandidate: number;
  objective: { mean: number; sd: number | null; se: number | null };
  wallSeconds: { mean: number };
  coreSeconds: { mean: number };
  efficiency: { mean: number };
  /** Win rate (wins / games) of each scenario across the repeats. */
  perScenario: Record<string, { mean: number; sd: number | null }>;
  failed: number;
  flagged: number;
  gate: { sd: number | null; threshold: number; pass: boolean };
  campaigns: CampaignEstimate[];
  /** ESTIMATES only: the SD is assumed to scale with 1/sqrt(games), which holds for independent games. */
  projection: {
    formula: string;
    targetSd: number;
    /** `(sd / targetSd)^2`; null without an SD. */
    multiplierForTarget: number | null;
    gamesForTarget: number | null;
    byMultiplier: { multiplier: number; gamesPerCandidate: number; sd: number | null }[];
    /** SD of the objective if every game were an independent coin with the pooled per-scenario win rate. */
    modelSd: number | null;
    modelFormula: string;
    modelSdByMultiplier: { multiplier: number; sd: number | null }[];
  };
  probe: CalibrationEval | null;
}

export function mean(xs: readonly number[]): number {
  return xs.reduce((s, x) => s + x, 0) / xs.length;
}

/** Sample SD (n-1); null for fewer than two values. */
export function sampleSd(xs: readonly number[]): number | null {
  if (xs.length < 2) return null;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1));
}

const scaled = (sd: number | null, multiplier: number): number | null => (sd === null ? null : sd / Math.sqrt(multiplier));

/**
 * Noise, cost and gate figures of the repeated evaluations of the default vector. `repeats` must not be empty.
 * The projections are estimates: nothing here replays games with a different count.
 */
export function aggregateCalibration(input: CalibrationInput): CalibrationAggregate {
  const { repeats, probe, workers, opponents } = input;
  if (repeats.length === 0) throw new Error('no repeats to aggregate');
  const objectives = repeats.map((r) => r.objective);
  const sd = sampleSd(objectives);
  const games = mean(repeats.map((r) => r.games));
  const wall = mean(repeats.map((r) => r.wallSeconds));
  const core = mean(repeats.map((r) => r.coreSeconds));
  const efficiency = mean(repeats.map((r) => r.efficiency));

  const scenarios = [...new Set(repeats.flatMap((r) => Object.keys(r.perScenario)))];
  const perScenario: CalibrationAggregate['perScenario'] = {};
  for (const id of scenarios) {
    const rates = repeats.filter((r) => r.perScenario[id] !== undefined && r.perScenario[id]!.games > 0).map((r) => r.perScenario[id]!.wins / r.perScenario[id]!.games);
    perScenario[id] = { mean: rates.length === 0 ? 0 : mean(rates), sd: sampleSd(rates) };
  }

  // Binomial model: every game an independent coin with the scenario's pooled win rate p. Per scenario the
  // opponents' shares add up to sum_o w_o^2 / g_o x p(1-p); the objective is the mean over the S scenarios.
  const opponentTerm = opponents.reduce((s, o) => s + (o.weight * o.weight) / o.gamesPerScenario, 0);
  let varSum = 0;
  for (const id of scenarios) {
    const wins = repeats.reduce((s, r) => s + (r.perScenario[id]?.wins ?? 0), 0);
    const total = repeats.reduce((s, r) => s + (r.perScenario[id]?.games ?? 0), 0);
    const p = total === 0 ? 0 : wins / total;
    varSum += p * (1 - p) * opponentTerm;
  }
  const modelSd = scenarios.length === 0 ? null : Math.sqrt(varSum / (scenarios.length * scenarios.length));

  const multiplierForTarget = sd === null ? null : (sd / TARGET_SD) ** 2;
  return {
    n: repeats.length,
    gamesPerCandidate: games,
    objective: { mean: mean(objectives), sd, se: sd === null ? null : sd / Math.sqrt(repeats.length) },
    wallSeconds: { mean: wall },
    coreSeconds: { mean: core },
    efficiency: { mean: efficiency },
    perScenario,
    failed: repeats.reduce((s, r) => s + r.failed, 0),
    flagged: repeats.filter((r) => r.flagged).length,
    gate: { sd, threshold: GATE_SD, pass: sd !== null && sd <= GATE_SD },
    campaigns: (input.campaigns ?? []).map((c) => {
      const evaluations = c.generations * c.popSize;
      const fromWall = evaluations * wall;
      const fromCore = (evaluations * core) / (workers * efficiency);
      return { ...c, wallSecondsFromWall: fromWall, wallHoursFromWall: fromWall / 3600, wallSecondsFromCore: fromCore, wallHoursFromCore: fromCore / 3600 };
    }),
    projection: {
      formula: 'SD ~ 1/sqrt(games), so SD(k x games) = SD(games) / sqrt(k) (estimate: independent games, nothing is re-played)',
      targetSd: TARGET_SD,
      multiplierForTarget,
      gamesForTarget: multiplierForTarget === null ? null : Math.ceil(games * multiplierForTarget - 1e-9) /* floating-point slack */,
      byMultiplier: MULTIPLIERS.map((k) => ({ multiplier: k, gamesPerCandidate: games * k, sd: scaled(sd, k) })),
      modelSd,
      modelFormula: 'Var(objective) = 1/S^2 x sum_s p_s (1 - p_s) x sum_o w_o^2 / g_o, p_s pooled over the repeats (estimate)',
      modelSdByMultiplier: MULTIPLIERS.map((k) => ({ multiplier: k, sd: scaled(modelSd, k) })),
    },
    probe,
  };
}

/** A compact markdown report of an aggregate, for the terminal. */
export function formatCalibration(a: CalibrationAggregate, run: Pick<RunRef, 'id'>): string {
  const f = (x: number | null, d = 4): string => (x === null ? 'n/a' : x.toFixed(d));
  const lines: string[] = [];
  lines.push(`Calibration ${run.id}: ${a.n} repeats of the default vector, ${a.gamesPerCandidate} games per candidate`, '');
  lines.push('| metric | value |', '| --- | --- |');
  lines.push(`| objective mean | ${f(a.objective.mean)} |`);
  lines.push(`| objective SD (n-1) | ${f(a.objective.sd)} |`);
  lines.push(`| objective SE | ${f(a.objective.se)} |`);
  lines.push(`| gate (SD <= ${a.gate.threshold}) | ${a.gate.sd === null ? 'cannot judge (one repeat)' : a.gate.pass ? 'PASS' : 'FAIL'} |`);
  lines.push(`| wall s / candidate | ${f(a.wallSeconds.mean, 1)} |`);
  lines.push(`| core-s / candidate | ${f(a.coreSeconds.mean, 1)} |`);
  lines.push(`| parallel efficiency | ${f(a.efficiency.mean, 3)} |`);
  lines.push(`| failed games / flagged candidates | ${a.failed} / ${a.flagged} |`);
  if (a.probe !== null) lines.push(`| ALL_IN probe objective | ${f(a.probe.objective)} (failed ${a.probe.failed}, flagged ${a.probe.flagged}) |`);
  lines.push('', '| scenario | win rate mean | SD |', '| --- | --- | --- |');
  for (const [id, s] of Object.entries(a.perScenario)) lines.push(`| ${id} | ${f(s.mean, 3)} | ${f(s.sd, 3)} |`);
  lines.push('', `SD projection (estimate, ${a.projection.formula}):`, '', '| x games | games / candidate | SD (empirical) | SD (binomial model) |', '| --- | --- | --- | --- |');
  a.projection.byMultiplier.forEach((p, i) => lines.push(`| ${p.multiplier} | ${p.gamesPerCandidate} | ${f(p.sd)} | ${f(a.projection.modelSdByMultiplier[i]!.sd)} |`));
  if (a.projection.gamesForTarget !== null) lines.push('', `Games per candidate for SD <= ${a.projection.targetSd}: about ${a.projection.gamesForTarget} (x${f(a.projection.multiplierForTarget, 2)})`);
  if (a.campaigns.length > 0) {
    lines.push('', '| campaign | wall h (mean wall) | wall h (core-s / workers x efficiency) |', '| --- | --- | --- |');
    for (const c of a.campaigns) lines.push(`| ${c.popSize} x ${c.generations} | ${f(c.wallHoursFromWall, 2)} | ${f(c.wallHoursFromCore, 2)} |`);
  }
  return lines.join('\n') + '\n';
}
