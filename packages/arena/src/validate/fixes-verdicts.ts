import { FIX_FLAGS, type FixFlag } from './fixes-plan';
import { RATED_SCENARIOS } from './scenarios';
import { DEFAULT_RESAMPLES, pairedBootstrap, seedFrom, type PairedStats } from './stats';
import { EPS, type CanaryRow, type GameOutcome, type Overall, type Verdict } from './verdicts';

/**
 * The checks F1-F5 of FIX-008 and the decision (the full candidate, then flag by flag). Pure: they take the per-game outcomes
 * of a candidate and of the default `heuristic2` on the same games; nothing here plays a game or reads a file. A check is
 * "pass", "fail" or "insufficient data": a verdict on fewer games than the requirement names is never a pass. Every
 * comparison is paired by (scenario, seed, mirror) and its interval is a paired percentile bootstrap (`stats.ts`).
 */

/** The thresholds of FIX-008. */
export const FIX_THRESHOLDS = {
  /** F1: attacker vs pass, 1000 games: the pooled win rate not lower than the default's; the gain pooled over `trio` (3 x 40 games) with its paired 95% interval above 0. */
  f1: { minGames: 1000, trio: ['sk-s31', 'lma-4', 'sk-s33'], trioGames: 120 },
  /** F2: attacker vs the default H2 defender, 1000 games: the lower bound of the paired gain above `minLower`. */
  f2: { minGames: 1000, minLower: -0.02 },
  /** F3: defender vs the default H2 attacker and vs R1, 500 games each: the lower bound of the reduction of the attacker's win rate above `minLower`; in `scenario` (both arms, 40 games) the attacker wins less often against the candidate. */
  f3: { minGames: 500, minLower: -0.02, scenario: 'lma-6', scenarioGames: 40 },
  /** F4: vs random on each seat, 500 games: the candidate's win rate falls by at most `maxDrop`; zero swallowed errors, no capped game. */
  f4: { minGames: 500, maxDrop: 0.03 },
  /** F5: per rated scenario, 40 games vs pass: at most `maxLoss` wins fewer than the default. */
  f5: { games: 40, maxLoss: 3 },
} as const;

/**
 * The scenarios each flag's fix targets (FIX-008, fixed before any validation game): in the flag-by-flag stage the two
 * target-specific clauses (F1: the gain in sk-s31, lma-4, sk-s33; F3: lower in lma-6) apply to a single flag only there. A flag
 * with no scenario in a clause is not required to pass it ("not applicable", never a pass). The full candidate keeps every clause.
 */
export const FIX_TARGETS: Readonly<Record<FixFlag, { f1: readonly string[]; f3: readonly string[] }>> = {
  fixLosFp: { f1: ['sk-s31'], f3: [] },
  fixVehicleInTarget: { f1: ['lma-4', 'sk-s33'], f3: [] },
  fixClearPosture: { f1: [], f3: ['lma-6'] },
  fixCcAttack: { f1: [], f3: ['lma-6'] },
  fixOwnMeleeFire: { f1: [], f3: [] },
  fixSmallArmsVsVehicles: { f1: [], f3: [] },
};

/** What one game gave. `win`: the candidate's seat won. `oppWin`: the opponent's seat won (F3 judges the attacker's wins against the candidate). */
export interface FixGame extends GameOutcome {
  oppWin: boolean;
}

/** The same games of an arm played by the candidate and by the default. */
export interface FixArmPair {
  cand: FixGame[];
  def: FixGame[];
}

export interface FixesEvidence {
  /** The candidate as attacker vs pass (F1, F5). */
  f1: FixArmPair;
  /** The candidate as attacker vs the default H2 defender (F2). */
  f2: FixArmPair;
  /** The candidate as defender vs the default H2 attacker (F3). */
  f3h2: FixArmPair;
  /** The candidate as defender vs the R1 attacker (F3). */
  f3r1: FixArmPair;
  /** vs random: the attacker seat (F4). */
  f4att: FixArmPair;
  /** vs random: the defender seat (F4). */
  f4def: FixArmPair;
  /** Errors Heuristic 2 swallowed in the candidate's games (all arms): F4 requires zero. */
  swallowedErrors: number;
  /** Candidate games that hit the step cap (all arms): F4 requires none, and a capped candidate game rejects. */
  cappedGames: number;
  /** Games of the DEFAULT without a record (failed, crashed, watchdog-killed). */
  defaultFailed: number;
  /** Games of the default that hit the step cap. */
  defaultCapped: number;
  /** Games of the candidate without a record. */
  candidateFailed: number;
}

const f = (x: number, digits = 4): string => x.toFixed(digits);
const tooFew = (games: number, min: number): string => `${games} games, fewer than the ${min} required`;
const bit = (b: boolean): number => (b ? 1 : 0);
const idOf = (g: GameOutcome): string => `${g.scenario}|${g.seed}|${g.mirror ? 'mirror' : 'plain'}`;

type Matched = { cand: FixGame; def: FixGame };

/** The matched games of an arm: for each candidate game the default's game of the same (scenario, seed, mirror). */
function match(arm: FixArmPair, name: string): Matched[] {
  const defById = new Map(arm.def.map((g) => [idOf(g), g]));
  if (defById.size !== arm.def.length || new Set(arm.cand.map(idOf)).size !== arm.cand.length) throw new Error(`${name}: a (scenario, seed, mirror) appears twice in an arm`);
  if (arm.cand.length !== arm.def.length) throw new Error(`${name}: the candidate and the default games differ (${arm.cand.length} against ${arm.def.length}); every game needs its pair`);
  return arm.cand.map((c) => {
    const d = defById.get(idOf(c));
    if (d === undefined) throw new Error(`${name}: unmatched game ${idOf(c)}: the default has no game on it`);
    return { cand: c, def: d };
  });
}

type Stats = Pick<PairedStats, 'n' | 'diff' | 'lo' | 'hi'>;
const NO_STATS: Stats = { n: 0, diff: 0, lo: 0, hi: 0 };

interface Options {
  seed: string;
  resamples: number;
}

/** The paired bootstrap of `pairs` ([first, second]: the difference is first - second); no pair gives an empty result. */
function stats(pairs: readonly (readonly [number, number])[], name: string, o: Options): Stats {
  return pairs.length === 0 ? NO_STATS : pairedBootstrap(pairs, { seed: seedFrom(o.seed, name), resamples: o.resamples });
}

/** `fail` outweighs `insufficient data`, which outweighs `pass`. */
function combine(verdicts: readonly Verdict[]): Verdict {
  return verdicts.includes('fail') ? 'fail' : verdicts.includes('insufficient data') ? 'insufficient data' : 'pass';
}

const rowsOf = (matched: readonly Matched[]): CanaryRow[] => {
  const rows = new Map<string, CanaryRow>();
  for (const m of matched) {
    const r = rows.get(m.cand.scenario) ?? { scenario: m.cand.scenario, games: 0, candWins: 0, defWins: 0 };
    r.games++;
    r.candWins += bit(m.cand.win);
    r.defWins += bit(m.def.win);
    rows.set(m.cand.scenario, r);
  }
  return [...rows.values()];
};

interface Base {
  verdict: Verdict;
  /** One line that says why, with the numbers. */
  reason: string;
}

// ---- F1

export interface F1Result extends Base {
  id: 'F1';
  /** Games of the arm. */
  games: number;
  /** All 25 scenarios. */
  pooled: { gain: number; ciLo: number; ciHi: number };
  /** The target clause: the scenarios sk-s31, lma-4 and sk-s33 pooled (a single flag: only the scenarios it targets). */
  trio: {
    /** The scenarios the clause is judged on: the three, those the flag targets, or none. */
    scenarios: string[];
    /** False: the flag has no target in this clause, so it is not required to pass it. */
    applicable: boolean;
    /** Why the clause is not applicable. */
    note?: string;
    games: number;
    gain: number;
    lo: number;
    hi: number;
    rows: CanaryRow[];
  };
}

/**
 * F1: the attacker seat against `pass`, 1000 games: the pooled win rate is not lower than the default's (no tolerance), and
 * the paired gain pooled over sk-s31, lma-4 and sk-s33 (120 games) has its 95% interval above 0. The per-scenario wins of the
 * three are listed in the rows; the requirement's interval is the pooled one, so a flag that helps two of the three can pass it.
 */
function checkF1(arm: FixArmPair, o: Options, flag?: FixFlag): F1Result {
  const t = FIX_THRESHOLDS.f1;
  const scenarios: readonly string[] = flag === undefined ? t.trio : FIX_TARGETS[flag].f1;
  const applicable = scenarios.length > 0;
  const perScenario = t.trioGames / t.trio.length;
  const matched = match(arm, 'F1');
  const all = stats(matched.map((m) => [bit(m.cand.win), bit(m.def.win)] as const), 'F1-pooled', o);
  const inTrio = matched.filter((m) => scenarios.includes(m.cand.scenario));
  const trio = applicable ? stats(inTrio.map((m) => [bit(m.cand.win), bit(m.def.win)] as const), 'F1-trio', o) : NO_STATS;
  const rows = rowsOf(inTrio).sort((a, b) => scenarios.indexOf(a.scenario) - scenarios.indexOf(b.scenario));
  const note = applicable ? undefined : `the target clause (gain in ${t.trio.join(', ')}) is not applicable for ${flag}: its fix targets none of them`;
  const out = {
    id: 'F1' as const,
    games: all.n,
    pooled: { gain: all.diff, ciLo: all.lo, ciHi: all.hi },
    trio: { scenarios: [...scenarios], applicable, ...(note !== undefined ? { note } : {}), games: trio.n, gain: trio.diff, lo: trio.lo, hi: trio.hi, rows },
  };
  const label = scenarios.join(', ');
  if (all.n < t.minGames) return { ...out, verdict: 'insufficient data', reason: tooFew(all.n, t.minGames) };
  const short = scenarios.filter((s) => (rows.find((r) => r.scenario === s)?.games ?? 0) < perScenario);
  if (short.length > 0) {
    return { ...out, verdict: 'insufficient data', reason: `fewer than ${perScenario} games for ${short.join(', ')} (${trio.n} of ${perScenario * scenarios.length} games in ${label})` };
  }
  const problems: string[] = [];
  if (all.diff < -EPS) problems.push(`the pooled win rate is ${f(-all.diff)} below the default's`);
  if (applicable && !(trio.lo > 0)) problems.push(`the paired 95% interval [${f(trio.lo)}, ${f(trio.hi)}] of the gain pooled over ${label} does not lie above 0 (gain ${f(trio.diff)})`);
  if (problems.length > 0) return { ...out, verdict: 'fail', reason: problems.join('; ') };
  return {
    ...out,
    verdict: 'pass',
    reason: applicable ? `pooled gain ${f(all.diff)}; gain ${f(trio.diff)} pooled over ${label}, interval [${f(trio.lo)}, ${f(trio.hi)}] above 0` : `pooled gain ${f(all.diff)}; ${note}`,
  };
}

// ---- F2

export interface F2Result extends Base {
  id: 'F2';
  games: number;
  gain: number;
  ciLo: number;
  ciHi: number;
}

/** F2: the attacker seat against the default H2 defender, 1000 games: the lower bound of the paired 95% interval of the gain is above -0.02. */
function checkF2(arm: FixArmPair, o: Options): F2Result {
  const t = FIX_THRESHOLDS.f2;
  const s = stats(match(arm, 'F2').map((m) => [bit(m.cand.win), bit(m.def.win)] as const), 'F2', o);
  const out = { id: 'F2' as const, games: s.n, gain: s.diff, ciLo: s.lo, ciHi: s.hi };
  if (s.n < t.minGames) return { ...out, verdict: 'insufficient data', reason: tooFew(s.n, t.minGames) };
  return s.lo > t.minLower + EPS
    ? { ...out, verdict: 'pass', reason: `gain ${f(s.diff)}, lower bound ${f(s.lo)} above ${t.minLower}` }
    : { ...out, verdict: 'fail', reason: `the lower bound ${f(s.lo)} of the paired 95% interval [${f(s.lo)}, ${f(s.hi)}] (gain ${f(s.diff)}) is not above ${t.minLower}` };
}

// ---- F3

export interface F3Arm extends Base {
  /** The attacker the candidate defends against: `heuristic2` or `heuristic` (R1). */
  opponent: string;
  games: number;
  /** Attacker win rate against the default minus against the candidate (positive: the candidate concedes less). */
  reduction: number;
  ciLo: number;
  ciHi: number;
}

export interface F3Result extends Base {
  id: 'F3';
  arms: F3Arm[];
  /** lma-6, both arms together: the attacker's wins against the candidate and against the default. */
  lma6: {
    /** False: the flag does not target lma-6, so it is not required to pass the clause. */
    applicable: boolean;
    /** Why the clause is not applicable. */
    note?: string;
    games: number;
    candAttackerWins: number;
    defAttackerWins: number;
  };
}

function f3Arm(arm: FixArmPair, opponent: string, name: string, o: Options): { arm: F3Arm; matched: Matched[] } {
  const t = FIX_THRESHOLDS.f3;
  const matched = match(arm, name);
  // [default, candidate]: the difference is the reduction of the attacker's win rate
  const s = stats(matched.map((m) => [bit(m.def.oppWin), bit(m.cand.oppWin)] as const), name, o);
  const out = { opponent, games: s.n, reduction: s.diff, ciLo: s.lo, ciHi: s.hi };
  if (s.n < t.minGames) return { matched, arm: { ...out, verdict: 'insufficient data', reason: `against ${opponent}: ${tooFew(s.n, t.minGames)}` } };
  return {
    matched,
    arm:
      s.lo > t.minLower + EPS
        ? { ...out, verdict: 'pass', reason: `against ${opponent}: the attacker's win rate falls by ${f(s.diff)}, lower bound ${f(s.lo)} above ${t.minLower}` }
        : { ...out, verdict: 'fail', reason: `against ${opponent}: the attacker wins ${f(-s.diff)} more often against the candidate; the lower bound ${f(s.lo)} of the reduction is not above ${t.minLower}` },
  };
}

/**
 * F3: the candidate as defender against the default H2 attacker and against R1, 500 games each: the attacker's win rate
 * against the candidate is not higher than against the default (the lower bound of the paired reduction is above -0.02), and in lma-6
 * (both arms together, 40 games) the attacker wins strictly less often against the candidate.
 */
function checkF3(h2: FixArmPair, r1: FixArmPair, o: Options, flag?: FixFlag): F3Result {
  const t = FIX_THRESHOLDS.f3;
  const a = f3Arm(h2, 'heuristic2', 'F3a', o);
  const b = f3Arm(r1, 'heuristic', 'F3b', o);
  const six = [...a.matched, ...b.matched].filter((m) => m.cand.scenario === t.scenario);
  const applicable = flag === undefined || FIX_TARGETS[flag].f3.includes(t.scenario);
  const note = applicable ? undefined : `${t.scenario}: the clause is not applicable for ${flag}: its fix does not target ${t.scenario}`;
  const lma6 = { applicable, ...(note !== undefined ? { note } : {}), games: six.length, candAttackerWins: six.filter((m) => m.cand.oppWin).length, defAttackerWins: six.filter((m) => m.def.oppWin).length };
  let sixVerdict: Verdict;
  let sixReason: string;
  if (!applicable) {
    sixVerdict = 'pass'; // not judged: left out of the combination below
    sixReason = note!;
  } else if (lma6.games < t.scenarioGames) {
    sixVerdict = 'insufficient data';
    sixReason = `${t.scenario}: ${lma6.games} games, fewer than the ${t.scenarioGames} required`;
  } else if (lma6.candAttackerWins < lma6.defAttackerWins) {
    sixVerdict = 'pass';
    sixReason = `${t.scenario}: the attacker wins ${lma6.candAttackerWins} of ${lma6.games} against the candidate, ${lma6.defAttackerWins} against the default (lower)`;
  } else {
    sixVerdict = 'fail';
    sixReason = `${t.scenario}: the attacker wins ${lma6.candAttackerWins} of ${lma6.games} against the candidate, ${lma6.defAttackerWins} against the default (not lower)`;
  }
  const verdict = combine([a.arm.verdict, b.arm.verdict, ...(applicable ? [sixVerdict] : [])]);
  const reasons = [a.arm, b.arm].map((x) => x.reason).concat(sixReason);
  return { id: 'F3', arms: [a.arm, b.arm], lma6, verdict, reason: reasons.join('; ') };
}

// ---- F4

export interface F4Seat extends Base {
  seat: 'attacker' | 'defender';
  games: number;
  /** Win rate of the candidate minus the default's. */
  diff: number;
  /** `-diff`: positive when the candidate wins less often. */
  drop: number;
  ciLo: number;
  ciHi: number;
}

export interface F4Result extends Base {
  id: 'F4';
  seats: F4Seat[];
  swallowedErrors: number;
  capped: number;
}

function f4Seat(arm: FixArmPair, seat: F4Seat['seat'], name: string, o: Options): F4Seat {
  const t = FIX_THRESHOLDS.f4;
  const s = stats(match(arm, name).map((m) => [bit(m.cand.win), bit(m.def.win)] as const), name, o);
  const out = { seat, games: s.n, diff: s.diff, drop: -s.diff, ciLo: s.lo, ciHi: s.hi };
  if (s.n < t.minGames) return { ...out, verdict: 'insufficient data', reason: `${seat} seat: ${tooFew(s.n, t.minGames)}` };
  return s.diff < -t.maxDrop - EPS
    ? { ...out, verdict: 'fail', reason: `${seat} seat: the win rate is ${f(-s.diff)} below the default, more than ${t.maxDrop}` }
    : { ...out, verdict: 'pass', reason: `${seat} seat: difference ${f(s.diff)} (a drop of at most ${t.maxDrop} is allowed)` };
}

/**
 * F4: against `random` on both seats, 500 games each: the win rate falls by at most 0.03 on each seat, with zero swallowed
 * errors and no capped game. A swallowed error or a capped game of the candidate is a fail even when the games are too few
 * to judge the win rate.
 */
function checkF4(att: FixArmPair, def: FixArmPair, integrity: { swallowedErrors: number; capped: number }, o: Options): F4Result {
  const seats = [f4Seat(att, 'attacker', 'F4a', o), f4Seat(def, 'defender', 'F4b', o)];
  const problems: string[] = [];
  if (integrity.swallowedErrors > 0) problems.push(`${integrity.swallowedErrors} swallowed error(s)`);
  if (integrity.capped > 0) problems.push(`${integrity.capped} capped game(s)`);
  const verdict = problems.length > 0 ? 'fail' : combine(seats.map((x) => x.verdict));
  const reason = [...problems, ...seats.map((x) => x.reason)].join('; ');
  return { id: 'F4', seats, swallowedErrors: integrity.swallowedErrors, capped: integrity.capped, verdict, reason };
}

// ---- F5

export interface F5Row extends CanaryRow {
  /** Wins the candidate has fewer than the default (negative: more). */
  loss: number;
  verdict: Verdict;
}

export interface F5Result extends Base {
  id: 'F5';
  rows: F5Row[];
  /** The scenarios that regress, by name. */
  failedScenarios: string[];
}

/**
 * F5 (canaries): in each of the 25 rated scenarios the candidate's attacker-vs-pass wins (the 40 games of F1) are not lower
 * than the default's by more than 3. A scenario with fewer than 40 games, or without any, is insufficient data; a failing
 * scenario outweighs it and is named.
 */
function checkF5(arm: FixArmPair): F5Result {
  const t = FIX_THRESHOLDS.f5;
  const byScenario = new Map(rowsOf(match(arm, 'F5')).map((r) => [r.scenario, r]));
  const rows: F5Row[] = [];
  const missing: string[] = [];
  for (const scenario of RATED_SCENARIOS) {
    const r = byScenario.get(scenario);
    if (r === undefined) {
      missing.push(scenario);
      continue;
    }
    const loss = r.defWins - r.candWins;
    rows.push({ ...r, loss, verdict: r.games < t.games ? 'insufficient data' : loss > t.maxLoss ? 'fail' : 'pass' });
  }
  const failed = rows.filter((r) => r.verdict === 'fail');
  const short = rows.filter((r) => r.verdict === 'insufficient data');
  const base = { id: 'F5' as const, rows, failedScenarios: failed.map((r) => r.scenario) };
  if (failed.length > 0) {
    return { ...base, verdict: 'fail', reason: failed.map((r) => `${r.scenario}: ${r.candWins} wins of ${r.games} against ${r.defWins} of the default (${r.loss} fewer, at most ${t.maxLoss} allowed)`).join('; ') };
  }
  if (missing.length > 0 || short.length > 0) {
    const parts = [...(missing.length > 0 ? [`no games for ${missing.join(', ')}`] : []), ...(short.length > 0 ? [`fewer than ${t.games} games for ${short.map((r) => r.scenario).join(', ')}`] : [])];
    return { ...base, verdict: 'insufficient data', reason: parts.join('; ') };
  }
  return { ...base, verdict: 'pass', reason: `${rows.length} scenarios, none with more than ${t.maxLoss} wins fewer than the default` };
}

// ---- the candidate

/** Whether every game of the default and of the candidate ended with a record and no cap; acceptance needs it. */
export interface FixCompleteness {
  complete: boolean;
  defaultFailed: number;
  defaultCapped: number;
  candidateFailed: number;
  reason: string;
}

export const INSUFFICIENT_MESSAGE = 'insufficient data (rerun the same --out)';

export interface FixesVerdict {
  f1: F1Result;
  f2: F2Result;
  f3: F3Result;
  f4: F4Result;
  f5: F5Result;
  completeness: FixCompleteness;
  verdict: Overall;
  accepted: boolean;
  /** `accepted`, `rejected` or `insufficient data (rerun the same --out)`. */
  message: string;
}

export interface FixesEvaluateOptions {
  /** Text the bootstrap seeds are derived from (with the check's name), so every candidate and check has its own reproducible generator. */
  seed: string;
  resamples?: number;
  /** The flag alone that the candidate is (flag-by-flag stage): the target clauses apply only in its target scenarios. Absent: the full candidate. */
  flag?: FixFlag;
}

/**
 * All five checks of one candidate from per-game outcomes. Failed and capped games are in the arms as non-wins, so they
 * stay in the denominators. Precedence of the verdict (FIX-008): (1) a capped game of the candidate is "rejected" (it also
 * fails F4); (2) otherwise any failed game of the candidate or of the default, or any capped game of the default, is
 * "insufficient data (rerun the same --out)" whatever the checks say (such a game is a non-win that can turn a check either
 * way: a capped default game lowers the attacker's wins against the default in F3, a failed candidate game can push F5 or
 * F2 past their limits); (3) otherwise the checks decide: any failed check rejects, all five passing accepts, fewer games
 * than the requirement names is insufficient data. With `opts.flag` the two target clauses (F1 trio, F3 lma-6) follow
 * `FIX_TARGETS`; every other check is unchanged.
 */
export function evaluateFixesCandidate(e: FixesEvidence, opts: FixesEvaluateOptions): FixesVerdict {
  const o: Options = { seed: opts.seed, resamples: opts.resamples ?? DEFAULT_RESAMPLES };
  const f1 = checkF1(e.f1, o, opts.flag);
  const f2 = checkF2(e.f2, o);
  const f3 = checkF3(e.f3h2, e.f3r1, o, opts.flag);
  const f4 = checkF4(e.f4att, e.f4def, { swallowedErrors: e.swallowedErrors, capped: e.cappedGames }, o);
  const f5 = checkF5(e.f1);
  const incomplete = e.defaultFailed + e.defaultCapped + e.candidateFailed;
  const completeness: FixCompleteness = {
    complete: incomplete === 0,
    defaultFailed: e.defaultFailed,
    defaultCapped: e.defaultCapped,
    candidateFailed: e.candidateFailed,
    reason:
      incomplete === 0
        ? 'every game of the default and of the candidate ended with a record and no cap'
        : `${INSUFFICIENT_MESSAGE}: ${e.defaultFailed} failed and ${e.defaultCapped} capped game(s) of the default, ${e.candidateFailed} failed game(s) of the candidate; a failed or capped game of the default is a non-win on the baseline side and would favour acceptance`,
  };
  const verdicts = [f1, f2, f3, f4, f5].map((c) => c.verdict);
  const checked: Overall = verdicts.includes('fail') ? 'rejected' : verdicts.every((v) => v === 'pass') ? 'accepted' : 'insufficient data';
  const verdict: Overall = e.cappedGames > 0 ? 'rejected' : !completeness.complete ? 'insufficient data' : checked;
  return { f1, f2, f3, f4, f5, completeness, verdict, accepted: verdict === 'accepted', message: verdict === 'insufficient data' ? INSUFFICIENT_MESSAGE : verdict };
}

// ---------------------------------------------------------------------------------------------------------------------
// The decision: the full candidate, then flag by flag

export type FixOutcome = 'accepted' | 'fallback needed' | 'accepted subset' | 'no accepted improvement' | 'insufficient data';

export interface FixesDecision {
  /** True when the full candidate was rejected and the single-flag variants have not been judged yet. */
  fallbackNeeded: boolean;
  outcome: FixOutcome;
  /** The flags of `heuristic2-f1`: all six, or the subset that passed alone; empty otherwise. */
  acceptedFlags: FixFlag[];
  /** One line: what the validation concluded. */
  summary: string;
}

/**
 * The result of the validation. An accepted full candidate is the result (all six flags). A rejected one needs the
 * flag-by-flag fallback: each flag alone is judged with the same checks; the flags that pass become `heuristic2-f1`, none
 * is "no accepted improvement". An insufficient result (full or any single flag) never starts the fallback and never
 * concludes: "insufficient data (rerun the same --out)".
 */
export function decideFixes(full: FixesVerdict, singles?: Readonly<Record<FixFlag, FixesVerdict>>): FixesDecision {
  if (full.verdict === 'accepted') {
    return { fallbackNeeded: false, outcome: 'accepted', acceptedFlags: [...FIX_FLAGS], summary: 'accepted: the full candidate (all six flags at 1) becomes heuristic2-f1' };
  }
  if (full.verdict === 'insufficient data') return { fallbackNeeded: false, outcome: 'insufficient data', acceptedFlags: [], summary: INSUFFICIENT_MESSAGE };
  if (singles === undefined) return { fallbackNeeded: true, outcome: 'fallback needed', acceptedFlags: [], summary: 'the full candidate is rejected: each flag is validated alone' };
  const acceptedFlags = FIX_FLAGS.filter((flag) => singles[flag].verdict === 'accepted');
  const open = FIX_FLAGS.filter((flag) => singles[flag].verdict === 'insufficient data');
  if (open.length > 0) {
    const soFar = acceptedFlags.length > 0 ? `; accepted alone so far: ${acceptedFlags.join(', ')}` : '';
    return { fallbackNeeded: false, outcome: 'insufficient data', acceptedFlags, summary: `${INSUFFICIENT_MESSAGE}: ${open.join(', ')}${soFar}` };
  }
  if (acceptedFlags.length === 0) return { fallbackNeeded: false, outcome: 'no accepted improvement', acceptedFlags, summary: 'no accepted improvement' };
  return { fallbackNeeded: false, outcome: 'accepted subset', acceptedFlags, summary: `accepted subset: ${acceptedFlags.join(', ')} (each passed alone) becomes heuristic2-f1` };
}
