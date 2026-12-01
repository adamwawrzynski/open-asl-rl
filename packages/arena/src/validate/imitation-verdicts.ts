import type { TeacherKind } from './imitation-plan';
import { INSUFFICIENT_MESSAGE, armRow, type ArmRow, type SearchGame } from './search-verdicts';
import { DEFAULT_RESAMPLES, pairedClusterBootstrap, seedFrom, type ClusterStats } from './stats';
import { EPS, type Overall } from './verdicts';
import { bit, clustersOf, match, seedNumber, type ClusterStatsFn } from './value-verdicts';

export type { ClusterStatsFn };

/**
 * The checks PC1-PC7 of IME-004, the verdict with its precedence and the delivery eligibility of IME-005. Pure: they take the
 * per-game outcomes of the student, of the default Heuristic 2 and of the teacher on the same games; nothing here plays a game or
 * reads a file. Every comparison is paired by (scenario, seed, mirror) and its interval is the paired CLUSTER bootstrap of
 * `stats.ts` (a cluster is one (scenario, seed): the plain and the mirrored game together), the same arithmetic as the value
 * validation (VEX-005) and the search validation.
 */

/** The thresholds of IME-004 and the gain of IME-005. */
export const IMITATION_THRESHOLDS = {
  /** PC1: attacker vs the default H2 defender: the lower bound of (student - default H2) is above `minLower`. */
  pc1: { minLower: -0.05 },
  /** PC2: when the teacher's gain over the default H2 is at least `minTeacherGain` with its interval above 0, (student - H2) / (teacher - H2) is at least `minShare`. */
  pc2: { minTeacherGain: 0.05, minShare: 0.5 },
  /** PC3: the student's median core-seconds per game is at most `maxRatio` of the teacher's (a search teacher) or of the default H2's (a Heuristic 2 variant teacher). */
  pc3: { search: { maxRatio: 0.25 }, heuristic2: { maxRatio: 2 } },
  /** PC4: attacker vs `pass`: the lower bound of (student - default H2 attacker) is above `minLower`. */
  pc4: { minLower: -0.02 },
  /** PC5: defender vs the default H2 attacker: the lower bound of (student - default H2 defender) is above `minLower`. */
  pc5: { minLower: -0.05 },
  /** PC7: on the first `games` canary games of ATT, at most `maxLoss` wins fewer than the default H2, pooled over the games. */
  pc7: { games: 20, maxLoss: 2 },
  /** IME-005: delivery needs a gain over the default H2 attacker of at least `minGain` with the lower bound above 0. */
  gain: { minGain: 0.05 },
} as const;

/** The games of the arms of the group ATT: the attacker seat against the default H2 defender. */
export interface ImitationAttGames {
  student: SearchGame[];
  h2: SearchGame[];
  teacher: SearchGame[];
}
/** The same games played by the student and by the default Heuristic 2 (of the same seat). */
export interface ImitationArmPair {
  student: SearchGame[];
  h2: SearchGame[];
}

/** What the games of the STUDENT arm counted besides their outcomes (PC6). */
export interface StudentIntegrity {
  /** Actions the engine rejected (the engine diagnostics `dispatchErrors`) in the student's games. */
  engineRejections: number;
  /** Decisions the student handed to Heuristic 2 (`searchStats.fallbacks` of the student seat). */
  fallbacks: number;
  /** Errors the student swallowed (`searchStats.swallowedErrors` of its seat, plus the engine's `outcomeThrows`): a scorer failure counts here, NOT in `fallbacks`. */
  swallowedErrors: number;
}

/**
 * What the acceptance run gives, per game (a failed game is `win: false, failed: true`; a capped game `win: false, capped: true`;
 * the core-seconds are `record.ms / 1000`). The games of an arm are keyed by (scenario, seed, mirror) and match across arms.
 */
export interface ImitationEvidence {
  att: ImitationAttGames;
  pass: ImitationArmPair;
  def: ImitationArmPair;
  /** The canary scenarios among the 14 (PC7). */
  canaries: readonly string[];
  /** PC3's rule depends on it. */
  teacherKind: TeacherKind;
  integrity: StudentIntegrity;
}

// ---- helpers

const f = (x: number, digits = 4): string => (Number.isFinite(x) ? x.toFixed(digits) : 'n/a');
/** Two decimals without a negative zero. */
const f2 = (x: number): string => {
  const v = Number(x.toFixed(2));
  return (v === 0 ? 0 : v).toFixed(2);
};

interface Base {
  verdict: 'pass' | 'fail';
  /** One line that says why, with the numbers. */
  reason: string;
}

const defaultStats: ClusterStatsFn = (clusters, name, o) => pairedClusterBootstrap(clusters, { seed: seedFrom(o.seed, name), resamples: o.resamples });

// ---- PC1, PC4, PC5: lower bound of a paired cluster interval

export interface IntervalCheck extends Base {
  /** Games over all clusters (each arm plays them all). */
  games: number;
  clusters: number;
  /** The student's pooled win rate minus the default H2's. */
  diff: number;
  ciLo: number;
  ciHi: number;
}
export type Pc1Result = IntervalCheck & { id: 'PC1' };
export type Pc4Result = IntervalCheck & { id: 'PC4' };
export type Pc5Result = IntervalCheck & { id: 'PC5' };

function lowerBound<I extends 'PC1' | 'PC4' | 'PC5'>(id: I, s: ClusterStats, minLower: number, what: string): IntervalCheck & { id: I } {
  const out = { id, games: s.n, clusters: s.clusters, diff: s.diff, ciLo: s.lo, ciHi: s.hi };
  const pass = s.lo > minLower + EPS;
  return {
    ...out,
    verdict: pass ? 'pass' : 'fail',
    reason: pass
      ? `${what}: difference ${f(s.diff)}, lower bound ${f(s.lo)} above ${minLower}`
      : `${what}: the lower bound ${f(s.lo)} of the paired cluster 95% interval [${f(s.lo)}, ${f(s.hi)}] (difference ${f(s.diff)}) is not above ${minLower}`,
  };
}

/** PC1 (strength): the lower bound of (student - default H2) over the ATT games, paired cluster interval, is above -0.05 (exactly -0.05 fails). */
export const checkPC1 = (s: ClusterStats): Pc1Result => lowerBound('PC1', s, IMITATION_THRESHOLDS.pc1.minLower, 'student - default H2 attacker, attacker vs the default H2 defender');
/** PC4 (`pass`): the lower bound of (student - default H2 attacker) over the pass games is above -0.02. */
export const checkPC4 = (s: ClusterStats): Pc4Result => lowerBound('PC4', s, IMITATION_THRESHOLDS.pc4.minLower, 'student - default H2 attacker, attacker vs pass');
/** PC5 (defender): the lower bound of (student - default H2 defender) over the defender games is above -0.05. */
export const checkPC5 = (s: ClusterStats): Pc5Result => lowerBound('PC5', s, IMITATION_THRESHOLDS.pc5.minLower, 'student - default H2 defender, defender vs the default H2 attacker');

// ---- PC2

export interface Gain {
  gain: number;
  lo: number;
  hi: number;
}

export interface Pc2Result {
  id: 'PC2';
  /** `not applicable` when the teacher's gain is under 0.05 or its interval does not exceed 0. */
  verdict: 'pass' | 'fail' | 'not applicable';
  /** `(student - H2) / (teacher - H2)` (point estimates); null when not applicable. */
  share: number | null;
  studentGain: number;
  teacherGain: number;
  teacherLo: number;
  reason: string;
}

/**
 * PC2 (teacher gap): when the teacher's gain over the default H2 is at least 0.05 with its paired interval above 0, the student must
 * close at least half of it by point estimate (exactly half passes); otherwise it is `not applicable` and the reason says why.
 */
export function checkPC2(student: Gain, teacher: Gain): Pc2Result {
  const t = IMITATION_THRESHOLDS.pc2;
  const out = { id: 'PC2' as const, studentGain: student.gain, teacherGain: teacher.gain, teacherLo: teacher.lo };
  if (teacher.gain < t.minTeacherGain - EPS) {
    return { ...out, verdict: 'not applicable', share: null, reason: `not applicable: the teacher's gain over the default Heuristic 2 is ${f(teacher.gain)}, under ${t.minTeacherGain}: there is no gap to close` };
  }
  if (!(teacher.lo > 0)) {
    return { ...out, verdict: 'not applicable', share: null, reason: `not applicable: the teacher's gain ${f(teacher.gain)} is at least ${t.minTeacherGain} but its paired interval [${f(teacher.lo)}, ${f(teacher.hi)}] does not exceed 0: the gap is not established` };
  }
  const share = student.gain / teacher.gain;
  const pass = share >= t.minShare - EPS;
  return {
    ...out,
    share,
    verdict: pass ? 'pass' : 'fail',
    reason: pass
      ? `the student closes ${f(share)} of the teacher's gain (student ${f(student.gain)}, teacher ${f(teacher.gain)}), at least ${t.minShare}`
      : `the student closes ${f(share)} of the teacher's gain (student ${f(student.gain)}, teacher ${f(teacher.gain)}), less than ${t.minShare}`,
  };
}

// ---- PC3

export interface Pc3Result extends Base {
  id: 'PC3';
  /** The student's median core-seconds per game over its ATT games (NaN: none). */
  studentMedian: number;
  referenceMedian: number;
  /** `student / reference`. */
  ratio: number;
  maxRatio: number;
  /** `teacher` for a search teacher, `default Heuristic 2` for a Heuristic 2 variant teacher. */
  reference: 'teacher' | 'default Heuristic 2';
}

/**
 * PC3 (cost): the student's median core-seconds per game is at most 0.25 of the teacher's when the teacher is a search bot, and at
 * most 2 times the default Heuristic 2's when the teacher is a Heuristic 2 variant (exactly the limit passes); an unknown median fails.
 */
export function checkPC3(studentMedian: number, referenceMedian: number, kind: TeacherKind): Pc3Result {
  const max = kind === 'search' ? IMITATION_THRESHOLDS.pc3.search.maxRatio : IMITATION_THRESHOLDS.pc3.heuristic2.maxRatio;
  const reference = kind === 'search' ? ('teacher' as const) : ('default Heuristic 2' as const);
  const ratio = referenceMedian === 0 ? (studentMedian === 0 ? 0 : Number.POSITIVE_INFINITY) : studentMedian / referenceMedian;
  const out = { id: 'PC3' as const, studentMedian, referenceMedian, ratio, maxRatio: max, reference };
  if (Number.isNaN(studentMedian) || Number.isNaN(referenceMedian)) {
    return { ...out, ratio: Number.NaN, verdict: 'fail', reason: `a median of core-seconds per game is unknown (student ${f(studentMedian)}, ${reference} ${f(referenceMedian)}): no game of an arm has a cost` };
  }
  return studentMedian <= max * referenceMedian + EPS
    ? { ...out, verdict: 'pass', reason: `median core-seconds ${f(studentMedian)} against the ${reference}'s ${f(referenceMedian)}: ${f(ratio)} of it, at most ${max}` }
    : { ...out, verdict: 'fail', reason: `median core-seconds ${f(studentMedian)} against the ${reference}'s ${f(referenceMedian)}: ${f(ratio)} of it, more than ${max}` };
}

// ---- PC6

export interface Pc6Result extends Base {
  id: 'PC6';
  /** Games of the student arm without a record (failed, crashed or timed out). */
  failedGames: number;
  /** Games of the student arm that hit the step cap. */
  cappedGames: number;
  engineRejections: number;
  fallbacks: number;
  swallowedErrors: number;
}

const studentGames = (e: ImitationEvidence): SearchGame[] => [...e.att.student, ...e.pass.student, ...e.def.student];
const comparatorGames = (e: ImitationEvidence): SearchGame[] => [...e.att.h2, ...e.att.teacher, ...e.pass.h2, ...e.def.h2];
const allGames = (e: ImitationEvidence): SearchGame[] => [...studentGames(e), ...comparatorGames(e)];

/** PC6 (integrity, student arm): zero engine rejections, zero fall-backs, zero swallowed errors, zero failed games and zero games capped at the step limit. */
export function checkPC6(e: ImitationEvidence): Pc6Result {
  const own = studentGames(e);
  const failedGames = own.filter((g) => g.failed).length;
  const cappedGames = own.filter((g) => g.capped).length;
  const { engineRejections, fallbacks, swallowedErrors } = e.integrity;
  const problems: string[] = [];
  if (failedGames > 0) problems.push(`${failedGames} failed, crashed or timed-out game(s) of the student`);
  if (cappedGames > 0) problems.push(`${cappedGames} game(s) of the student capped at the step limit`);
  if (engineRejections > 0) problems.push(`${engineRejections} engine rejection(s) of an action`);
  if (fallbacks > 0) problems.push(`${fallbacks} fall-back decision(s) to Heuristic 2 inside the 14 scenarios`);
  if (swallowedErrors > 0) problems.push(`${swallowedErrors} swallowed error(s)`);
  const base = { id: 'PC6' as const, failedGames, cappedGames, engineRejections, fallbacks, swallowedErrors };
  return problems.length > 0
    ? { ...base, verdict: 'fail', reason: problems.join('; ') }
    : { ...base, verdict: 'pass', reason: `${own.length} student games: no failed, capped or rejected game, no fall-back, no swallowed error` };
}

// ---- PC7

export interface Pc7Row {
  scenario: string;
  /** Selected games of the scenario. */
  games: number;
  studentWins: number;
  defaultWins: number;
}
export interface Pc7Result extends Base {
  id: 'PC7';
  /** The selected games, at most 20. */
  games: number;
  studentWins: number;
  defaultWins: number;
  /** Wins the student has fewer than the default H2 (negative: more). */
  loss: number;
  /** The selected games by scenario. */
  rows: Pc7Row[];
}

/**
 * PC7 (canaries): the canary games of ATT (the canary scenarios among the 14, as for VC4 of the value validation) are ordered by
 * seed number, plain before mirrored, then by scenario; the first 20 are the games of the check. The student must win at most 2
 * fewer of them than the default H2 on the same games, POOLED over the 20 (not per scenario; 2 fewer passes, 3 fewer fails). Fewer
 * than 20 canary games fail (a verdict never passes on less than it names). An empty list of canaries is a pass that says so.
 */
export function checkPC7(student: readonly SearchGame[], h2: readonly SearchGame[], canaries: readonly string[]): Pc7Result {
  const t = IMITATION_THRESHOLDS.pc7;
  const matched = match(student, h2, 'PC7');
  const selected = matched
    .filter((m) => canaries.includes(m.first.scenario))
    .sort((a, b) => seedNumber(a.first.seed) - seedNumber(b.first.seed) || bit(a.first.mirror) - bit(b.first.mirror) || canaries.indexOf(a.first.scenario) - canaries.indexOf(b.first.scenario))
    .slice(0, t.games);
  const studentWins = selected.filter((m) => m.first.win).length;
  const defaultWins = selected.filter((m) => m.second.win).length;
  const loss = defaultWins - studentWins;
  const rows: Pc7Row[] = canaries
    .map((scenario) => {
      const own = selected.filter((m) => m.first.scenario === scenario);
      return { scenario, games: own.length, studentWins: own.filter((m) => m.first.win).length, defaultWins: own.filter((m) => m.second.win).length };
    })
    .filter((r) => r.games > 0);
  const base = { id: 'PC7' as const, games: selected.length, studentWins, defaultWins, loss, rows };
  if (canaries.length === 0) return { ...base, verdict: 'pass', reason: 'no canary scenario among the 14 (the check holds vacuously)' };
  if (selected.length < t.games) return { ...base, verdict: 'fail', reason: `only ${selected.length} canary games in ATT, fewer than ${t.games}` };
  return loss > t.maxLoss
    ? { ...base, verdict: 'fail', reason: `the student wins ${studentWins} of the ${selected.length} canary games against ${defaultWins} of the default Heuristic 2 (${loss} fewer, at most ${t.maxLoss} allowed)` }
    : { ...base, verdict: 'pass', reason: `the student wins ${studentWins} of the ${selected.length} canary games against ${defaultWins} of the default Heuristic 2 (${loss} fewer, at most ${t.maxLoss} allowed)` };
}

// ---- the decision

export interface ImitationCompleteness {
  complete: boolean;
  /** Games without a record in any arm. */
  failedGames: number;
  studentFailed: number;
  studentCapped: number;
  /** Capped games of the default H2 and of the teacher (a comparator's capped game is treated as a failed one). */
  comparatorCapped: number;
  reason: string;
}

export interface GainSummary {
  games: number;
  clusters: number;
  /** The arm's win rate minus the default H2 attacker's over the ATT games. */
  gain: number;
  ciLo: number;
  ciHi: number;
  armRate: number;
  h2Rate: number;
}

export interface ImitationDecision {
  pc1: Pc1Result;
  pc2: Pc2Result;
  pc3: Pc3Result;
  pc4: Pc4Result;
  pc5: Pc5Result;
  pc6: Pc6Result;
  pc7: Pc7Result;
  completeness: ImitationCompleteness;
  verdict: Overall;
  accepted: boolean;
  /** `accepted`, `rejected` or `insufficient data (rerun the same --out)`. */
  message: string;
  /** `accepted`, `no accepted improvement` or `insufficient data (rerun the same --out)`: the line of the report; the full spec of the accepted student is added by the caller. */
  summary: string;
  /** Always computed: the student's win-rate gain over the default H2 attacker in the ATT games (IME-004 PC1, IME-005). */
  gainOverH2: GainSummary;
  /** The teacher's gain over the default H2 attacker in the same games (PC2). */
  teacherGain: GainSummary;
  /** IME-005: accepted, gain at least 0.05 and the interval's lower bound above 0. */
  deliveryEligible: boolean;
  /** Why the student is or is not eligible for delivery. */
  deliveryNote: string;
  /** Win rate, median and p90 core-seconds per game of every arm, keyed `<group>.<arm>`. */
  arms: Record<string, ArmRow>;
}

export interface ImitationDecideOptions {
  /** Text the bootstrap seeds are derived from (with the check's name). */
  seed?: string;
  /** Default 2000. */
  resamples?: number;
  /** Test hook: replaces the bootstrap. */
  stats?: ClusterStatsFn;
}

export const DEFAULT_IMITATION_SEED = 'r5acc|imitation';

const gainOf = (s: ClusterStats): GainSummary => ({ games: s.n, clusters: s.clusters, gain: s.diff, ciLo: s.lo, ciHi: s.hi, armRate: s.aRate, h2Rate: s.bRate });

/**
 * All seven checks from per-game outcomes. Failed and capped games are in the arms as non-wins, so they stay in the denominators.
 * Precedence of the verdict (as VEX-005): (1) a capped game of the student is "rejected"; (2) otherwise any failed, crashed or
 * timed-out game of any arm, or a capped game of a comparator arm (the default H2, the teacher), is "insufficient data (rerun the
 * same --out)" whatever the checks say (PC6 fails too for a student game: it is never accepted); (3) otherwise any failed check
 * (a swallowed error, a fall-back or an engine rejection included) is "rejected" and all passing, PC2 passing or not applicable, is
 * "accepted". The gain over the default H2 attacker and the delivery eligibility (IME-005) are computed whatever the verdict.
 */
export function decideImitation(e: ImitationEvidence, opts: ImitationDecideOptions = {}): ImitationDecision {
  const o = { seed: opts.seed ?? DEFAULT_IMITATION_SEED, resamples: opts.resamples ?? DEFAULT_RESAMPLES };
  const stats = opts.stats ?? defaultStats;
  const s1 = stats(clustersOf(match(e.att.student, e.att.h2, 'PC1')), 'PC1', o);
  const tg = stats(clustersOf(match(e.att.teacher, e.att.h2, 'teacher gain')), 'teacher', o);
  const pc1 = checkPC1(s1);
  const pc2 = checkPC2({ gain: s1.diff, lo: s1.lo, hi: s1.hi }, { gain: tg.diff, lo: tg.lo, hi: tg.hi });
  const pc3 = checkPC3(armRow(e.att.student).median, armRow(e.teacherKind === 'search' ? e.att.teacher : e.att.h2).median, e.teacherKind);
  const pc4 = checkPC4(stats(clustersOf(match(e.pass.student, e.pass.h2, 'PC4')), 'PC4', o));
  const pc5 = checkPC5(stats(clustersOf(match(e.def.student, e.def.h2, 'PC5')), 'PC5', o));
  const pc6 = checkPC6(e);
  const pc7 = checkPC7(e.att.student, e.att.h2, e.canaries);
  const gainOverH2 = gainOf(s1);
  const teacherGain = gainOf(tg);

  const studentFailed = studentGames(e).filter((g) => g.failed).length;
  const studentCapped = studentGames(e).filter((g) => g.capped).length;
  const failedGames = allGames(e).filter((g) => g.failed).length;
  const comparatorCapped = comparatorGames(e).filter((g) => g.capped).length;
  const incomplete = failedGames + comparatorCapped;
  const completeness: ImitationCompleteness = {
    complete: incomplete === 0,
    failedGames,
    studentFailed,
    studentCapped,
    comparatorCapped,
    reason:
      incomplete === 0
        ? 'every game of every arm ended with a record, and no game of a comparator arm hit the step cap'
        : `${INSUFFICIENT_MESSAGE}: ${failedGames} failed, crashed or timed-out game(s) over all arms (${studentFailed} of the student), ${comparatorCapped} capped game(s) of a comparator arm; a failed or capped game of a comparator is a non-win on the baseline side and would favour acceptance`,
  };

  const checks = [pc1, pc2, pc3, pc4, pc5, pc6, pc7];
  const checked: Overall = checks.some((c) => c.verdict === 'fail') ? 'rejected' : 'accepted';
  const verdict: Overall = studentCapped > 0 ? 'rejected' : !completeness.complete ? 'insufficient data' : checked;

  const accepted = verdict === 'accepted';
  const gainText = `gain ${f2(gainOverH2.gain)} [${f2(gainOverH2.ciLo)}, ${f2(gainOverH2.ciHi)}]`;
  const better = gainOverH2.gain >= IMITATION_THRESHOLDS.gain.minGain - EPS && gainOverH2.ciLo > 0;
  const deliveryEligible = accepted && better;
  const deliveryNote = !accepted ? 'not accepted' : better ? `accepted and better than plain Heuristic 2: ${gainText}` : `accepted but not better than plain Heuristic 2: ${gainText}; the student is cheaper but not stronger`;

  const arms: Record<string, ArmRow> = {
    'att.student': armRow(e.att.student),
    'att.h2': armRow(e.att.h2),
    'att.teacher': armRow(e.att.teacher),
    'pass.student': armRow(e.pass.student),
    'pass.h2': armRow(e.pass.h2),
    'def.student': armRow(e.def.student),
    'def.h2': armRow(e.def.h2),
  };
  return {
    pc1,
    pc2,
    pc3,
    pc4,
    pc5,
    pc6,
    pc7,
    completeness,
    verdict,
    accepted,
    message: verdict === 'insufficient data' ? INSUFFICIENT_MESSAGE : verdict,
    summary: verdict === 'accepted' ? 'accepted' : verdict === 'insufficient data' ? INSUFFICIENT_MESSAGE : 'no accepted improvement',
    gainOverH2,
    teacherGain,
    deliveryEligible,
    deliveryNote,
    arms,
  };
}
