import { describe, expect, it } from 'vitest';
import { HELD_OUT_SCENARIOS } from '../src/tune/config';
import { RATED_SCENARIOS } from '../src/validate/scenarios';
import type { PairedStats } from '../src/validate/stats';
import {
  DEFENDER_THRESHOLDS,
  evaluateDefenderCandidate,
  verdictW1,
  verdictW5,
  type ArmPair,
  type CandidateEvidence,
  type GameOutcome,
  type MetricComparison,
} from '../src/validate/verdicts';
import { arm } from './fixtures/validation-evidence';

const stats = (n: number, diff: number, lo = diff - 0.02, hi = diff + 0.02): PairedStats => ({ n, candRate: 0.5 + diff, defRate: 0.5, diff, lo, hi, resamples: 2000, level: 0.95 });
const cvp = (cand: number, def: number, measuredCand = 1000, measuredDef = 1000): MetricComparison => ({ cand, def, measuredCand, measuredDef });

describe('W1: defender vs the default H2 attacker', () => {
  it('DEF-005: a gain of exactly 0.03 with a lower bound above 0 over 1000 games passes; 0.0299 fails', () => {
    expect(verdictW1(stats(1000, 0.03, 0.01), cvp(10, 10)).verdict).toBe('pass');
    const r = verdictW1(stats(1000, 0.0299, 0.01), cvp(10, 10));
    expect(r.verdict).toBe('fail');
    expect(r.reason).toMatch(/0\.03/);
  });

  it('DEF-005: a gain of 0.04 is not enough when the paired interval reaches 0 (lower bound 0 fails, just above passes)', () => {
    expect(verdictW1(stats(1000, 0.04, 0), cvp(10, 10)).verdict).toBe('fail');
    expect(verdictW1(stats(1000, 0.04, 1e-6), cvp(10, 10)).verdict).toBe('pass');
  });

  it('DEF-005: 999 games are insufficient data, never a pass', () => {
    const r = verdictW1(stats(999, 0.2, 0.1), cvp(10, 10));
    expect(r.verdict).toBe('insufficient data');
    expect(r.reason).toMatch(/999/);
    expect(r.id).toBe('W1');
  });

  it('DEF-005: the defender casualty VP may worsen by exactly 10% and not more', () => {
    expect(verdictW1(stats(1000, 0.05, 0.02), cvp(11, 10)).verdict).toBe('pass');
    const r = verdictW1(stats(1000, 0.05, 0.02), cvp(11.01, 10));
    expect(r.verdict).toBe('fail');
    expect(r.reason).toMatch(/casualty VP/);
    expect(verdictW1(stats(1000, 0.05, 0.02), cvp(5, 10)).verdict).toBe('pass'); // fewer casualties is fine
  });

  it('DEF-005: without a measured game in one of the arms the casualty VP cannot be judged: insufficient data', () => {
    expect(verdictW1(stats(1000, 0.05, 0.02), cvp(10, 10, 0, 1000)).verdict).toBe('insufficient data');
    expect(verdictW1(stats(1000, 0.05, 0.02), cvp(10, 10, 1000, 0)).verdict).toBe('insufficient data');
  });

  it('DEF-005: a gain below the threshold and a casualty problem are both named', () => {
    const r = verdictW1(stats(1000, 0.01, 0.0), cvp(12, 10));
    expect(r.verdict).toBe('fail');
    expect(r.reason).toMatch(/gain/);
    expect(r.reason).toMatch(/casualty VP/);
  });
});

// --- W5: neutrality ---------------------------------------------------------------------------------------------------

const g = (scenario: string, seed: string, winner: string | null, steps: number, over: Partial<GameOutcome> = {}): GameOutcome => ({ scenario, seed, mirror: false, win: winner === 'am', capped: false, failed: false, winner, steps, ...over });
/** 25 scenarios x 10 plain seeds with the same winner and step count on both sides. */
function neutralPair(): ArmPair {
  const cand: GameOutcome[] = [];
  const def: GameOutcome[] = [];
  RATED_SCENARIOS.forEach((s, i) => {
    for (let k = 0; k < 10; k++) {
      cand.push(g(s, `valb-${k}`, (i + k) % 3 === 0 ? 'ge' : 'am', 100 + i + k));
      def.push(g(s, `valb-${k}`, (i + k) % 3 === 0 ? 'ge' : 'am', 100 + i + k));
    }
  });
  return { cand, def };
}

describe('W5: attacker-seat neutrality', () => {
  it('DEF-005: identical winner and action count on all 250 games passes', () => {
    const r = verdictW5(neutralPair());
    expect(r.verdict).toBe('pass');
    expect(r.games).toBe(250);
    expect(r.id).toBe('W5');
  });

  it('DEF-005: any difference fails, and the reason names scenario and seed', () => {
    const p = neutralPair();
    p.cand[7] = { ...p.cand[7]!, steps: p.cand[7]!.steps! + 1 };
    const r = verdictW5(p);
    expect(r.verdict).toBe('fail');
    expect(r.reason).toContain(p.cand[7]!.scenario);
    expect(r.reason).toContain(p.cand[7]!.seed);
    expect(r.differences).toHaveLength(1);
  });

  it('DEF-005: a different winner fails too', () => {
    const p = neutralPair();
    p.cand[0] = { ...p.cand[0]!, winner: p.cand[0]!.winner === 'am' ? 'ge' : 'am' };
    expect(verdictW5(p).verdict).toBe('fail');
  });

  it('DEF-005: fewer than 250 games are insufficient data; a failed game is insufficient data; a difference outweighs both', () => {
    const p = neutralPair();
    const short = { cand: p.cand.slice(1), def: p.def.slice(1) };
    expect(verdictW5(short).verdict).toBe('insufficient data');
    const failedGame = neutralPair();
    failedGame.cand[3] = { ...failedGame.cand[3]!, failed: true, win: false, winner: null, steps: 0 };
    failedGame.def[3] = { ...failedGame.def[3]!, failed: true, win: false, winner: null, steps: 0 };
    expect(verdictW5(failedGame).verdict).toBe('insufficient data');
    failedGame.cand[5] = { ...failedGame.cand[5]!, steps: 1 };
    expect(verdictW5(failedGame).verdict).toBe('fail');
  });

  it('DEF-005: a game the base left capped cannot be compared: insufficient data, while a capped candidate game against a finished base game is a difference', () => {
    const p = neutralPair();
    p.def[4] = { ...p.def[4]!, capped: true, winner: null, steps: 3000, win: false };
    p.cand[4] = { ...p.cand[4]!, winner: 'am', steps: 150 };
    expect(verdictW5(p).verdict).toBe('insufficient data');
    const q = neutralPair();
    q.cand[4] = { ...q.cand[4]!, capped: true, winner: null, steps: 3000, win: false };
    expect(verdictW5(q).verdict).toBe('fail');
  });

  it('DEF-005: a game listed twice in an arm is refused', () => {
    const p = neutralPair();
    p.cand.push(p.cand[0]!);
    expect(() => verdictW5(p)).toThrow(/twice/);
  });
});

// --- the six checks together ------------------------------------------------------------------------------------------

const CANARIES = ['demo-gun-line', 'lma-10', 'lma-7'];

/** A candidate that gains 0.04 over 1000 W1 games and is otherwise equal to the base (stub results, no game is played). */
function evidence(over: Partial<CandidateEvidence> = {}): CandidateEvidence {
  return {
    v1: arm({ scenarios: RATED_SCENARIOS, seeds: 20, up: 60, down: 20, measures: { cand: [10, 2], def: [10, 2] } }),
    v2: arm({ scenarios: RATED_SCENARIOS, seeds: 10, up: 10, down: 10 }),
    v3: arm({ scenarios: CANARIES, seeds: 10, lose: {} }),
    v4: arm({ scenarios: HELD_OUT_SCENARIOS, seeds: 25, up: 10, down: 10 }),
    v5: neutralPair(),
    v6: arm({ scenarios: RATED_SCENARIOS, seeds: 10, up: 10, down: 10 }),
    canaries: CANARIES,
    swallowedErrors: 0,
    defaultFailed: 0,
    defaultCapped: 0,
    candidateFailed: 0,
    cappedGames: 0,
    ...over,
  };
}

describe('DEF-005 thresholds', () => {
  it('DEF-005: the thresholds are those of the requirement', () => {
    expect(DEFENDER_THRESHOLDS.w1).toEqual({ minGames: 1000, minGain: 0.03, maxCvpWorsen: 0.1 });
    expect(DEFENDER_THRESHOLDS.w2).toEqual({ minGames: 500, maxDrop: 0.02 });
    expect(DEFENDER_THRESHOLDS.w3).toEqual({ games: 20, maxLoss: 2 });
    expect(DEFENDER_THRESHOLDS.w4).toEqual({ minGames: 200 });
    expect(DEFENDER_THRESHOLDS.w5).toEqual({ minGames: 250 });
    expect(DEFENDER_THRESHOLDS.w6).toEqual({ minGames: 500, maxDrop: 0.03 });
  });
});

describe('evaluateDefenderCandidate', () => {
  const opts = { seed: 'valb|cand' };

  it('DEF-005: Accept: a vector that passes W1 to W6 is accepted', () => {
    const r = evaluateDefenderCandidate(evidence(), opts);
    expect([r.w1, r.w2, r.w3, r.w4, r.w5, r.w6].map((v) => v.verdict)).toEqual(['pass', 'pass', 'pass', 'pass', 'pass', 'pass']);
    expect(r.w1.gain).toBeCloseTo(0.04, 12);
    expect(r.w1.ciLo).toBeGreaterThan(0);
    expect(r.verdict).toBe('accepted');
    expect(r.accepted).toBe(true);
    expect(r.completeness.complete).toBe(true);
  });

  it('DEF-005: Reject on a canary: a gain of 0.04 on W1 but 4 of 20 wins lost on a defender canary is rejected', () => {
    const r = evaluateDefenderCandidate(evidence({ v3: arm({ scenarios: CANARIES, seeds: 10, lose: { 'lma-10': 4 } }) }), opts);
    expect(r.w1.verdict).toBe('pass');
    expect(r.w3.verdict).toBe('fail');
    expect(r.w3.rows.find((x) => x.scenario === 'lma-10')).toMatchObject({ candWins: 16, defWins: 20, verdict: 'fail' });
    expect(r.verdict).toBe('rejected');
    expect(r.accepted).toBe(false);
  });

  it('DEF-005: losing exactly 2 of 20 on a canary is still accepted', () => {
    expect(evaluateDefenderCandidate(evidence({ v3: arm({ scenarios: CANARIES, seeds: 10, lose: { 'lma-10': 2 } }) }), opts).accepted).toBe(true);
  });

  it('DEF-005: W2 may be 0.02 below the base and not more; W6 0.03', () => {
    // 500 games: 10 base-only wins = -0.02 passes, 11 = -0.022 fails
    expect(evaluateDefenderCandidate(evidence({ v2: arm({ scenarios: RATED_SCENARIOS, seeds: 10, up: 0, down: 10 }) }), opts).w2.verdict).toBe('pass');
    expect(evaluateDefenderCandidate(evidence({ v2: arm({ scenarios: RATED_SCENARIOS, seeds: 10, up: 0, down: 11 }) }), opts).w2.verdict).toBe('fail');
    expect(evaluateDefenderCandidate(evidence({ v6: arm({ scenarios: RATED_SCENARIOS, seeds: 10, up: 0, down: 15 }) }), opts).w6.verdict).toBe('pass');
    const r = evaluateDefenderCandidate(evidence({ v6: arm({ scenarios: RATED_SCENARIOS, seeds: 10, up: 0, down: 16 }) }), opts);
    expect(r.w6.verdict).toBe('fail');
    expect(r.verdict).toBe('rejected');
  });

  it('DEF-005: W4 (held-out, 200 games) not worse than the base; one base-only win fails it', () => {
    const r = evaluateDefenderCandidate(evidence({ v4: arm({ scenarios: HELD_OUT_SCENARIOS, seeds: 25, up: 0, down: 1 }) }), opts);
    expect(r.w4.verdict).toBe('fail');
    expect(r.w4.id).toBe('W4');
    expect(r.w4.games).toBe(200);
  });

  it('DEF-005: a neutrality difference in W5 rejects the vector', () => {
    const v5 = neutralPair();
    v5.cand[10] = { ...v5.cand[10]!, steps: 1 };
    const r = evaluateDefenderCandidate(evidence({ v5 }), opts);
    expect(r.w5.verdict).toBe('fail');
    expect(r.verdict).toBe('rejected');
  });

  it('DEF-005: swallowed errors or a capped candidate game reject through W6', () => {
    expect(evaluateDefenderCandidate(evidence({ swallowedErrors: 1 }), opts).w6.verdict).toBe('fail');
    expect(evaluateDefenderCandidate(evidence({ cappedGames: 1 }), opts).accepted).toBe(false);
  });

  it('DEF-005: Insufficient data: a capped game of the base withholds acceptance, whatever W1-W6 say', () => {
    const r = evaluateDefenderCandidate(evidence({ defaultCapped: 1 }), opts);
    expect([r.w1, r.w2, r.w3, r.w4, r.w5, r.w6].every((v) => v.verdict === 'pass')).toBe(true);
    expect(r.verdict).toBe('insufficient data');
    expect(r.accepted).toBe(false);
    expect(r.completeness).toMatchObject({ complete: false, defaultCapped: 1 });
    expect(r.completeness.reason).toMatch(/insufficient data \(rerun the same --out\)/);
  });

  it('DEF-005: a failed game of the base or of the candidate also withholds acceptance; a reject stays a reject', () => {
    expect(evaluateDefenderCandidate(evidence({ defaultFailed: 1 }), opts).verdict).toBe('insufficient data');
    expect(evaluateDefenderCandidate(evidence({ candidateFailed: 2 }), opts).verdict).toBe('insufficient data');
    const bad = evaluateDefenderCandidate(evidence({ defaultFailed: 3, v3: arm({ scenarios: CANARIES, seeds: 10, lose: { 'lma-10': 4 } }) }), opts);
    expect(bad.verdict).toBe('rejected');
  });

  it('DEF-005: the casualty VP of W1 can reject a vector that gains', () => {
    const r = evaluateDefenderCandidate(evidence({ v1: arm({ scenarios: RATED_SCENARIOS, seeds: 20, up: 60, down: 20, measures: { cand: [12, 2], def: [10, 2] } }) }), opts);
    expect(r.w1.verdict).toBe('fail');
    expect(r.w1.ownCvp).toMatchObject({ cand: 12, def: 10 });
    expect(r.verdict).toBe('rejected');
  });

  it('DEF-005: too few games on W1 is insufficient data; a gain of 0.0299 fails on the threshold', () => {
    expect(evaluateDefenderCandidate(evidence({ v1: arm({ scenarios: RATED_SCENARIOS, seeds: 10, up: 30, down: 10, measures: { cand: [10, 2], def: [10, 2] } }) }), opts).verdict).toBe('insufficient data');
    // 1000 games, 70 candidate-only and 40 base-only wins = +0.03 passes; 69 / 40 = +0.029 fails
    const at = (up: number, down: number) => evaluateDefenderCandidate(evidence({ v1: arm({ scenarios: RATED_SCENARIOS, seeds: 20, up, down, measures: { cand: [10, 2], def: [10, 2] } }) }), opts).w1;
    expect(at(70, 40).verdict).toBe('pass');
    expect(at(69, 40).verdict).toBe('fail');
  });

  it('DEF-005: the bootstrap is seeded: the same seed gives the same interval', () => {
    const a = evaluateDefenderCandidate(evidence(), opts);
    const b = evaluateDefenderCandidate(evidence(), opts);
    expect([a.w1.ciLo, a.w1.ciHi]).toEqual([b.w1.ciLo, b.w1.ciHi]);
  });
});
