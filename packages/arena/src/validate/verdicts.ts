import { HELD_OUT_SCENARIOS } from '../tune/config';
import { checkNeutrality, type NeutralityDifference, type NeutralityGame } from '../tune/neutrality';
import { DEFAULT_RESAMPLES, pairedBootstrap, seedFrom, type PairedStats } from './stats';

/**
 * The acceptance verdicts V1-V6 of TUN-007, exactly as the requirement states them, and the overall decision. Pure: they
 * take the numbers (or the per-game outcomes) of a candidate and of the default vector on the same games; nothing here
 * plays a game or reads a file. A verdict is "pass", "fail" or "insufficient data": a verdict on fewer games than the
 * requirement names is never a pass.
 */

export type Verdict = 'pass' | 'fail' | 'insufficient data';

/** The thresholds of TUN-007. */
export const THRESHOLDS = {
  /** V1: at least this many games, a gain of at least `minGain` and a paired 95% interval above 0. */
  v1: { minGames: 1000, minGain: 0.05 },
  /** V2: at least this many games; the win rate may fall by at most `maxDrop`. */
  v2: { minGames: 500, maxDrop: 0.02 },
  /** V3: 20 games per canary (10 plain + 10 mirrored seeds); at most `maxLoss` fewer wins than the default. */
  v3: { games: 20, maxLoss: 2 },
  /** V4: at least this many games on the held-out scenarios; not worse than the default (no tolerance). */
  v4: { minGames: 200 },
  /** V5: at least this many games; the win rate may fall by `maxDrop`, the casualty VP may grow and the enemy broken units fall by `maxWorsen` (relative). */
  v5: { minGames: 500, maxDrop: 0.03, maxWorsen: 0.1 },
  /** V6: the requirement names no game count; the same 500 as V2 (an interpretation). The win rate may fall by `maxDrop`. */
  v6: { minGames: 500, maxDrop: 0.03 },
} as const;

/** Slack for comparisons against a threshold: a drop of exactly 0.02 over 500 games is 10/500 and must pass. */
export const EPS = 1e-9;

export type VId = 'V1' | 'V2' | 'V3' | 'V4' | 'V5' | 'V6';
/** The ids of the defender checks (DEF-005). */
export type WId = 'W1' | 'W2' | 'W3' | 'W4' | 'W5' | 'W6';

interface Base {
  id: VId | WId;
  verdict: Verdict;
  /** One line that says why, with the numbers. */
  reason: string;
  /** Games per arm (candidate games; the default plays the same ones). */
  games: number;
}

const f = (x: number, digits = 4): string => x.toFixed(digits);
const pct = (x: number): string => `${f(100 * x, 1)}%`;
const tooFew = (games: number, min: number): string => `${games} games, fewer than the ${min} required`;

export interface V1Result extends Base {
  gain: number;
  ciLo: number;
  ciHi: number;
}

/** V1: attacker vs the frozen default H2 defender: a gain of at least 0.05 with the paired 95% interval above 0 over at least 1000 games. */
export function verdictV1(s: Pick<PairedStats, 'n' | 'diff' | 'lo' | 'hi'>): V1Result {
  const t = THRESHOLDS.v1;
  const out = { id: 'V1' as const, games: s.n, gain: s.diff, ciLo: s.lo, ciHi: s.hi };
  if (s.n < t.minGames) return { ...out, verdict: 'insufficient data', reason: tooFew(s.n, t.minGames) };
  const problems: string[] = [];
  if (s.diff < t.minGain - EPS) problems.push(`gain ${f(s.diff)} is below ${t.minGain}`);
  if (!(s.lo > 0)) problems.push(`the paired 95% interval [${f(s.lo)}, ${f(s.hi)}] does not lie above 0`);
  return problems.length > 0
    ? { ...out, verdict: 'fail', reason: problems.join('; ') }
    : { ...out, verdict: 'pass', reason: `gain ${f(s.diff)}, interval [${f(s.lo)}, ${f(s.hi)}] above 0` };
}

export interface V2Result extends Base {
  diff: number;
  ciLo: number;
  ciHi: number;
}

/** V2: attacker vs `pass` is not lower than the default by more than 0.02 over at least 500 games. */
export function verdictV2(s: Pick<PairedStats, 'n' | 'diff' | 'lo' | 'hi'>): V2Result {
  const t = THRESHOLDS.v2;
  const out = { id: 'V2' as const, games: s.n, diff: s.diff, ciLo: s.lo, ciHi: s.hi };
  if (s.n < t.minGames) return { ...out, verdict: 'insufficient data', reason: tooFew(s.n, t.minGames) };
  return s.diff < -t.maxDrop - EPS
    ? { ...out, verdict: 'fail', reason: `the win rate is ${f(-s.diff)} below the default, more than ${t.maxDrop}` }
    : { ...out, verdict: 'pass', reason: `difference ${f(s.diff)} (a drop of at most ${t.maxDrop} is allowed)` };
}

/** The wins of the candidate and of the default on the same games of one scenario. */
export interface CanaryRow {
  scenario: string;
  games: number;
  candWins: number;
  defWins: number;
}

export interface CanaryResultRow extends CanaryRow {
  /** Wins the candidate has fewer than the default (negative: more). */
  loss: number;
  verdict: Verdict;
}

export interface V3Result extends Base {
  rows: CanaryResultRow[];
}

/**
 * V3: on each canary scenario, 20 games on the same seeds, the candidate wins at most 2 fewer than the default. A canary
 * with fewer than 20 games, or a listed canary without any row, is insufficient data; a failing canary outweighs it.
 */
export function verdictV3(rows: readonly CanaryRow[], expected: readonly string[]): V3Result {
  const t = THRESHOLDS.v3;
  const byScenario = new Map(rows.map((r) => [r.scenario, r]));
  const out: CanaryResultRow[] = [];
  const missing: string[] = [];
  for (const scenario of expected) {
    const r = byScenario.get(scenario);
    if (r === undefined) {
      missing.push(scenario);
      continue;
    }
    const loss = r.defWins - r.candWins;
    out.push({ ...r, loss, verdict: r.games < t.games ? 'insufficient data' : loss > t.maxLoss ? 'fail' : 'pass' });
  }
  const games = out.reduce((s, r) => s + r.games, 0);
  const failed = out.filter((r) => r.verdict === 'fail');
  const short = out.filter((r) => r.verdict === 'insufficient data');
  const base = { id: 'V3' as const, games, rows: out };
  if (failed.length > 0) {
    return { ...base, verdict: 'fail', reason: failed.map((r) => `${r.scenario}: ${r.candWins} wins against ${r.defWins} of the default (${r.loss} fewer, at most ${t.maxLoss} allowed)`).join('; ') };
  }
  if (expected.length === 0) return { ...base, verdict: 'insufficient data', reason: 'no canary scenarios were given' };
  if (missing.length > 0 || short.length > 0) {
    const parts = [...(missing.length > 0 ? [`no games for ${missing.join(', ')}`] : []), ...(short.length > 0 ? [`fewer than ${t.games} games for ${short.map((r) => r.scenario).join(', ')}`] : [])];
    return { ...base, verdict: 'insufficient data', reason: parts.join('; ') };
  }
  return { ...base, verdict: 'pass', reason: `${out.length} canaries, none with more than ${t.maxLoss} wins fewer than the default` };
}

export interface V4Result extends Base {
  diff: number;
  ciLo: number;
  ciHi: number;
  rows: CanaryRow[];
}

/** V4: on the held-out scenarios (at least 200 games, every one of them present) the candidate is not worse than the default. */
export function verdictV4(s: Pick<PairedStats, 'n' | 'diff' | 'lo' | 'hi'>, rows: readonly CanaryRow[], required: readonly string[] = HELD_OUT_SCENARIOS): V4Result {
  const t = THRESHOLDS.v4;
  const out = { id: 'V4' as const, games: s.n, diff: s.diff, ciLo: s.lo, ciHi: s.hi, rows: [...rows] };
  const absent = required.filter((id) => !rows.some((r) => r.scenario === id && r.games > 0));
  if (s.n < t.minGames) return { ...out, verdict: 'insufficient data', reason: tooFew(s.n, t.minGames) };
  if (absent.length > 0) return { ...out, verdict: 'insufficient data', reason: `no games for the held-out scenario(s) ${absent.join(', ')}` };
  return s.diff < -EPS
    ? { ...out, verdict: 'fail', reason: `the win rate is ${f(-s.diff)} below the default` }
    : { ...out, verdict: 'pass', reason: `difference ${f(s.diff)}, not below the default` };
}

/** A per-game measure of the tuned defender and of the default defender, averaged over the games that were measured. */
export interface MetricComparison {
  cand: number;
  def: number;
  measuredCand: number;
  measuredDef: number;
}

export interface V5Result extends Base {
  diff: number;
  ciLo: number;
  ciHi: number;
  /** Casualty VP the defender lost per game (lower is better). */
  ownCvp: MetricComparison;
  /** Enemy (attacker) units broken at the end of the game (higher is better for the defender). */
  enemyBroken: MetricComparison;
}

/**
 * V5: the tuned bot as defender against the default H2 attacker, at least 500 games: it loses at most 0.03 win rate
 * against the default defender, its own casualty VP per game is at most 10% higher and the enemy broken units per game
 * at most 10% lower. An arm without a measured game is insufficient data.
 */
export function verdictV5(s: Pick<PairedStats, 'n' | 'diff' | 'lo' | 'hi'>, own: MetricComparison, enemyBroken: MetricComparison): V5Result {
  const t = THRESHOLDS.v5;
  const out = { id: 'V5' as const, games: s.n, diff: s.diff, ciLo: s.lo, ciHi: s.hi, ownCvp: own, enemyBroken };
  if (s.n < t.minGames) return { ...out, verdict: 'insufficient data', reason: tooFew(s.n, t.minGames) };
  const unmeasured = [own, enemyBroken].some((m) => m.measuredCand === 0 || m.measuredDef === 0);
  if (unmeasured) return { ...out, verdict: 'insufficient data', reason: 'no game with a casualty and broken-unit measure in one of the arms' };
  const problems: string[] = [];
  if (s.diff < -t.maxDrop - EPS) problems.push(`the defender win rate is ${f(-s.diff)} below the default, more than ${t.maxDrop}`);
  if (own.cand > own.def * (1 + t.maxWorsen) + EPS) problems.push(`own casualty VP ${f(own.cand, 3)} per game is more than ${pct(t.maxWorsen)} above the default ${f(own.def, 3)}`);
  if (enemyBroken.cand < enemyBroken.def * (1 - t.maxWorsen) - EPS) problems.push(`enemy broken units ${f(enemyBroken.cand, 3)} per game are more than ${pct(t.maxWorsen)} below the default ${f(enemyBroken.def, 3)}`);
  return problems.length > 0
    ? { ...out, verdict: 'fail', reason: problems.join('; ') }
    : { ...out, verdict: 'pass', reason: `defender win rate ${f(s.diff)} against the default, casualty VP ${f(own.cand, 3)} vs ${f(own.def, 3)}, enemy broken ${f(enemyBroken.cand, 3)} vs ${f(enemyBroken.def, 3)}` };
}

export interface V6Result extends Base {
  diff: number;
  ciLo: number;
  ciHi: number;
  swallowedErrors: number;
  capped: number;
}

/**
 * V6: attacker vs `random` is not lower than the default by more than 0.03, with zero swallowed errors and no capped game.
 * A swallowed error or a capped game is a fail even when the games are too few to judge the win rate.
 */
export function verdictV6(s: Pick<PairedStats, 'n' | 'diff' | 'lo' | 'hi'>, integrity: { swallowedErrors: number; capped: number }): V6Result {
  const t = THRESHOLDS.v6;
  const out = { id: 'V6' as const, games: s.n, diff: s.diff, ciLo: s.lo, ciHi: s.hi, swallowedErrors: integrity.swallowedErrors, capped: integrity.capped };
  const problems: string[] = [];
  if (integrity.swallowedErrors > 0) problems.push(`${integrity.swallowedErrors} swallowed error(s)`);
  if (integrity.capped > 0) problems.push(`${integrity.capped} capped game(s)`);
  if (problems.length > 0) return { ...out, verdict: 'fail', reason: problems.join('; ') };
  if (s.n < t.minGames) return { ...out, verdict: 'insufficient data', reason: tooFew(s.n, t.minGames) };
  return s.diff < -t.maxDrop - EPS
    ? { ...out, verdict: 'fail', reason: `the win rate is ${f(-s.diff)} below the default, more than ${t.maxDrop}` }
    : { ...out, verdict: 'pass', reason: `difference ${f(s.diff)}, no swallowed error, no capped game` };
}

export type Overall = 'accepted' | 'rejected' | 'insufficient data';

/** Accepted only when all six verdicts pass; any fail rejects; otherwise (a missing verdict) there is not enough data. */
export function overallVerdict(verdicts: readonly Verdict[]): Overall {
  if (verdicts.some((v) => v === 'fail')) return 'rejected';
  if (verdicts.length === 6 && verdicts.every((v) => v === 'pass')) return 'accepted';
  return 'insufficient data';
}

// ---------------------------------------------------------------------------------------------------------------------
// From per-game outcomes to the verdicts

/** What one game gave. A failed game (no record) has `win: false` and `failed: true`; a capped one `win: false`, `capped: true`. */
export interface GameOutcome {
  scenario: string;
  seed: string;
  mirror: boolean;
  win: boolean;
  capped: boolean;
  failed: boolean;
  /** V5 (attacker mode) and W1 (defender mode): measures read from the replayed final state; absent for a failed game. */
  measures?: { ownCvpLost: number; enemyBrokenEnd: number };
  /** W5 only: the winning side (null: draw, capped or failed) and the number of actions, which the neutrality check compares. */
  winner?: string | null;
  steps?: number;
}

/** The same games of an arm played by the candidate and by the default vector. */
export interface ArmPair {
  cand: GameOutcome[];
  def: GameOutcome[];
}

export interface CandidateEvidence {
  v1: ArmPair;
  v2: ArmPair;
  v3: ArmPair;
  v4: ArmPair;
  v5: ArmPair;
  v6: ArmPair;
  /** The canary scenarios V3 is judged on. */
  canaries: readonly string[];
  /** Errors Heuristic 2 swallowed in the candidate's games (all arms): V6 requires zero. */
  swallowedErrors: number;
  /** Candidate games that hit the step cap (all arms): V6 requires none. */
  cappedGames: number;
  /** Games of the DEFAULT without a record (failed, crashed, watchdog-killed). They are non-wins on the baseline side of every pair. */
  defaultFailed: number;
  /** Games of the default that hit the step cap. */
  defaultCapped: number;
  /** Games of the candidate without a record. */
  candidateFailed: number;
}

/** Whether every game of the default and of the candidate ended with a record and no cap; acceptance needs it. */
export interface Completeness {
  complete: boolean;
  defaultFailed: number;
  defaultCapped: number;
  candidateFailed: number;
  reason: string;
}

export interface EvaluateOptions {
  /** Text the bootstrap seeds are derived from (with the arm name), so every candidate and arm has its own reproducible generator. */
  seed: string;
  resamples?: number;
}

export interface CandidateVerdict {
  v1: V1Result;
  v2: V2Result;
  v3: V3Result;
  v4: V4Result;
  v5: V5Result;
  v6: V6Result;
  completeness: Completeness;
  verdict: Overall;
  accepted: boolean;
}

const idOf = (g: GameOutcome): string => `${g.scenario}|${g.seed}|${g.mirror ? 'mirror' : 'plain'}`;

/** The matched games of an arm: for each candidate game the default's game of the same (scenario, seed, mirror). */
function match(arm: ArmPair, name: string): { cand: GameOutcome; def: GameOutcome }[] {
  const defById = new Map(arm.def.map((g) => [idOf(g), g]));
  if (defById.size !== arm.def.length || new Set(arm.cand.map(idOf)).size !== arm.cand.length) throw new Error(`${name}: a (scenario, seed, mirror) appears twice in an arm`);
  if (arm.cand.length !== arm.def.length) throw new Error(`${name}: the candidate and the default games differ (${arm.cand.length} against ${arm.def.length}); every game needs its pair`);
  return arm.cand.map((c) => {
    const d = defById.get(idOf(c));
    if (d === undefined) throw new Error(`${name}: unmatched game ${idOf(c)}: the default has no game on it`);
    return { cand: c, def: d };
  });
}

const bit = (b: boolean): number => (b ? 1 : 0);

function paired(arm: ArmPair, name: string, o: EvaluateOptions): { stats: PairedStats; rows: CanaryRow[]; matched: { cand: GameOutcome; def: GameOutcome }[] } {
  const matched = match(arm, name);
  const stats = pairedBootstrap(
    matched.map((m) => [bit(m.cand.win), bit(m.def.win)] as const),
    { seed: seedFrom(o.seed, name), resamples: o.resamples ?? DEFAULT_RESAMPLES },
  );
  const rows = new Map<string, CanaryRow>();
  for (const m of matched) {
    const r = rows.get(m.cand.scenario) ?? { scenario: m.cand.scenario, games: 0, candWins: 0, defWins: 0 };
    r.games++;
    r.candWins += bit(m.cand.win);
    r.defWins += bit(m.def.win);
    rows.set(m.cand.scenario, r);
  }
  return { stats, rows: [...rows.values()], matched };
}

function metric(matched: { cand: GameOutcome; def: GameOutcome }[], pick: (m: NonNullable<GameOutcome['measures']>) => number): MetricComparison {
  const mean = (games: GameOutcome[]): { mean: number; n: number } => {
    const values = games.flatMap((g) => (g.measures ? [pick(g.measures)] : []));
    return { mean: values.length === 0 ? 0 : values.reduce((s, v) => s + v, 0) / values.length, n: values.length };
  };
  const c = mean(matched.map((m) => m.cand));
  const d = mean(matched.map((m) => m.def));
  return { cand: c.mean, def: d.mean, measuredCand: c.n, measuredDef: d.n };
}

function completenessOf(e: Pick<CandidateEvidence, 'defaultFailed' | 'defaultCapped' | 'candidateFailed'>): Completeness {
  const incomplete = e.defaultFailed + e.defaultCapped + e.candidateFailed;
  return {
    complete: incomplete === 0,
    defaultFailed: e.defaultFailed,
    defaultCapped: e.defaultCapped,
    candidateFailed: e.candidateFailed,
    reason:
      incomplete === 0
        ? 'every game of the default and of the candidate ended with a record and no cap'
        : `insufficient data (rerun the same --out): ${e.defaultFailed} failed and ${e.defaultCapped} capped game(s) of the default, ${e.candidateFailed} failed game(s) of the candidate; a failed or capped game of the default is a non-win on the baseline side and would favour acceptance`,
  };
}

/**
 * All six verdicts of one candidate from per-game outcomes. Failed and capped games are in the arms as non-wins, so they
 * stay in the denominators. The bootstrap of each arm is seeded from `opts.seed` and the arm's name.
 */
export function evaluateCandidate(e: CandidateEvidence, opts: EvaluateOptions): CandidateVerdict {
  const a1 = paired(e.v1, 'V1', opts);
  const a2 = paired(e.v2, 'V2', opts);
  const a3 = paired(e.v3, 'V3', opts);
  const a4 = paired(e.v4, 'V4', opts);
  const a5 = paired(e.v5, 'V5', opts);
  const a6 = paired(e.v6, 'V6', opts);
  const v1 = verdictV1(a1.stats);
  const v2 = verdictV2(a2.stats);
  const v3 = verdictV3(a3.rows, e.canaries);
  const v4 = verdictV4(a4.stats, a4.rows);
  const v5 = verdictV5(a5.stats, metric(a5.matched, (m) => m.ownCvpLost), metric(a5.matched, (m) => m.enemyBrokenEnd));
  const v6 = verdictV6(a6.stats, { swallowedErrors: e.swallowedErrors, capped: e.cappedGames });
  const completeness = completenessOf(e);
  const checked = overallVerdict([v1, v2, v3, v4, v5, v6].map((v) => v.verdict));
  // A reject stays a reject (a missing baseline game only favours acceptance); acceptance needs complete games.
  const verdict: Overall = checked === 'accepted' && !completeness.complete ? 'insufficient data' : checked;
  return { v1, v2, v3, v4, v5, v6, completeness, verdict, accepted: verdict === 'accepted' };
}

// ---------------------------------------------------------------------------------------------------------------------
// The defender acceptance verdicts W1-W6 (DEF-005)
//
// The six arm slots of the evidence (`v1`..`v6`) are, in defender mode, W1..W6: `v1` the defender against the default H2
// attacker (with the casualty VP measures), `v2` against the stronger attacker, `v3` the canaries, `v4` the held-out
// scenarios, `v5` the attacker-seat neutrality games, `v6` against `random`. The base is the default heuristic2 vector,
// the `default` side of every pair.

/** The thresholds of DEF-005. W2, W3, W4 and W6 are the Stage A checks V2, V3, V4 and V6 with their own ids; they share their numbers. */
export const DEFENDER_THRESHOLDS = {
  /** W1: at least this many games, a gain of at least `minGain` with a paired 95% interval above 0, the casualty VP at most `maxCvpWorsen` (relative) higher. */
  w1: { minGames: 1000, minGain: 0.03, maxCvpWorsen: 0.1 },
  w2: THRESHOLDS.v2,
  w3: THRESHOLDS.v3,
  w4: THRESHOLDS.v4,
  /** W5: at least this many attacker-seat games (10 plain seeds on each of the 25 rated scenarios), every one with the base's winner and action count. */
  w5: { minGames: 250 },
  w6: THRESHOLDS.v6,
} as const;

type Relabel<T extends { id: string }, I extends string> = Omit<T, 'id'> & { id: I };

export interface W1Result extends Base {
  id: 'W1';
  gain: number;
  ciLo: number;
  ciHi: number;
  /** Casualty VP the defender lost per game (lower is better). */
  ownCvp: MetricComparison;
}

/**
 * W1: the defender against the default H2 attacker: a gain of at least 0.03 with the paired 95% interval above 0 over at
 * least 1000 games, and the defender's own casualty VP per game at most 10% above the base's. An arm without a measured
 * game is insufficient data.
 */
export function verdictW1(s: Pick<PairedStats, 'n' | 'diff' | 'lo' | 'hi'>, ownCvp: MetricComparison): W1Result {
  const t = DEFENDER_THRESHOLDS.w1;
  const out = { id: 'W1' as const, games: s.n, gain: s.diff, ciLo: s.lo, ciHi: s.hi, ownCvp };
  if (s.n < t.minGames) return { ...out, verdict: 'insufficient data', reason: tooFew(s.n, t.minGames) };
  if (ownCvp.measuredCand === 0 || ownCvp.measuredDef === 0) return { ...out, verdict: 'insufficient data', reason: 'no game with a casualty measure in one of the arms' };
  const problems: string[] = [];
  if (s.diff < t.minGain - EPS) problems.push(`gain ${f(s.diff)} is below ${t.minGain}`);
  if (!(s.lo > 0)) problems.push(`the paired 95% interval [${f(s.lo)}, ${f(s.hi)}] does not lie above 0`);
  if (ownCvp.cand > ownCvp.def * (1 + t.maxCvpWorsen) + EPS) problems.push(`own casualty VP ${f(ownCvp.cand, 3)} per game is more than ${pct(t.maxCvpWorsen)} above the base ${f(ownCvp.def, 3)}`);
  return problems.length > 0
    ? { ...out, verdict: 'fail', reason: problems.join('; ') }
    : { ...out, verdict: 'pass', reason: `gain ${f(s.diff)}, interval [${f(s.lo)}, ${f(s.hi)}] above 0, casualty VP ${f(ownCvp.cand, 3)} vs ${f(ownCvp.def, 3)}` };
}

export interface W5Result extends Base {
  id: 'W5';
  /** Games in which the vector and the base differ in winner or action count (scenario and seed named). */
  differences: NeutralityDifference[];
}

const neutralityGameOf = (g: GameOutcome): NeutralityGame => ({ scenarioId: g.scenario, seed: g.seed, mirror: g.mirror, winner: g.winner ?? null, actions: g.steps ?? 0 });

/**
 * W5: attacker-seat neutrality (DEF-004): the vector and the base play the attacker seat on the same games and every
 * game has the same winner and action count. Any difference fails and is named; a failed game (no record), a game the
 * base left capped, or fewer than 250 games leave the check unproven (insufficient data) unless a difference was already found.
 */
export function verdictW5(pair: ArmPair): W5Result {
  const t = DEFENDER_THRESHOLDS.w5;
  // A game without a record, or one the base could not finish (capped), cannot be compared: unproven, not a difference.
  const failedIds = new Set([...pair.cand, ...pair.def].filter((g) => g.failed).map(idOf));
  const baseCapped = pair.def.filter((g) => g.capped && !g.failed).map(idOf);
  for (const id of baseCapped) failedIds.add(id);
  const played = (games: GameOutcome[]): NeutralityGame[] => games.filter((g) => !failedIds.has(idOf(g))).map(neutralityGameOf);
  const r = checkNeutrality(played(pair.cand), played(pair.def));
  const out = { id: 'W5' as const, games: pair.cand.length, differences: r.differences };
  if (r.differences.length > 0) {
    const shown = r.differences.slice(0, 5).map((d) => `${d.scenarioId} seed ${d.seed}${d.mirror ? ' (mirrored)' : ''}: ${d.fields.join(' and ')}`);
    const more = r.differences.length > shown.length ? ` and ${r.differences.length - shown.length} more` : '';
    return { ...out, verdict: 'fail', reason: `${r.differences.length} game(s) differ from the base: ${shown.join('; ')}${more}` };
  }
  if (failedIds.size > 0) return { ...out, verdict: 'insufficient data', reason: `${failedIds.size} game(s) without a record in one of the arms or capped in the base` };
  if (pair.cand.length < t.minGames) return { ...out, verdict: 'insufficient data', reason: tooFew(pair.cand.length, t.minGames) };
  return { ...out, verdict: 'pass', reason: `${r.games} attacker-seat games with the winner and action count of the base` };
}

export interface DefenderVerdict {
  w1: W1Result;
  w2: Relabel<V2Result, 'W2'>;
  w3: Relabel<V3Result, 'W3'>;
  w4: Relabel<V4Result, 'W4'>;
  w5: W5Result;
  w6: Relabel<V6Result, 'W6'>;
  completeness: Completeness;
  verdict: Overall;
  accepted: boolean;
}

/**
 * All six defender verdicts of one candidate from per-game outcomes (the arm slots `v1`..`v6` of the evidence are W1..W6).
 * Acceptance needs W1-W6 to pass and every game of the base and of the candidate to have ended with a record and no cap;
 * a reject stays a reject.
 */
export function evaluateDefenderCandidate(e: CandidateEvidence, opts: EvaluateOptions): DefenderVerdict {
  const a1 = paired(e.v1, 'W1', opts);
  const a2 = paired(e.v2, 'W2', opts);
  const a3 = paired(e.v3, 'W3', opts);
  const a4 = paired(e.v4, 'W4', opts);
  const a6 = paired(e.v6, 'W6', opts);
  const w1 = verdictW1(a1.stats, metric(a1.matched, (m) => m.ownCvpLost));
  const w2 = { ...verdictV2(a2.stats), id: 'W2' as const };
  const w3 = { ...verdictV3(a3.rows, e.canaries), id: 'W3' as const };
  const w4 = { ...verdictV4(a4.stats, a4.rows), id: 'W4' as const };
  const w5 = verdictW5(e.v5);
  const w6 = { ...verdictV6(a6.stats, { swallowedErrors: e.swallowedErrors, capped: e.cappedGames }), id: 'W6' as const };
  const completeness = completenessOf(e);
  const checked = overallVerdict([w1, w2, w3, w4, w5, w6].map((v) => v.verdict));
  const verdict: Overall = checked === 'accepted' && !completeness.complete ? 'insufficient data' : checked;
  return { w1, w2, w3, w4, w5, w6, completeness, verdict, accepted: verdict === 'accepted' };
}
