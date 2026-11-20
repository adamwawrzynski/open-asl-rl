import { describe, expect, it } from 'vitest';
import { HELD_OUT_SCENARIOS } from '../src/tune/config';
import { RATED_SCENARIOS } from '../src/validate/scenarios';
import { CANARIES, arm, evidence } from './fixtures/validation-evidence';
import type { PairedStats } from '../src/validate/stats';
import {
  evaluateCandidate,
  overallVerdict,
  verdictV1,
  verdictV2,
  verdictV3,
  verdictV4,
  verdictV5,
  verdictV6,
  type CanaryRow,
} from '../src/validate/verdicts';

const stats = (n: number, diff: number, lo = diff - 0.02, hi = diff + 0.02): PairedStats => ({ n, candRate: 0.5 + diff, defRate: 0.5, diff, lo, hi, resamples: 2000, level: 0.95 });

describe('V1: attacker vs the default H2 defender', () => {
  it('[TUN-007] a gain of exactly 0.05 with a lower bound above 0 over 1000 games passes', () => {
    expect(verdictV1(stats(1000, 0.05, 0.02)).verdict).toBe('pass');
  });
  it('[TUN-007] a gain just below 0.05 fails', () => {
    expect(verdictV1(stats(1000, 0.0499, 0.02)).verdict).toBe('fail');
  });
  it('[TUN-007] a lower bound of exactly 0 fails, one just above passes', () => {
    expect(verdictV1(stats(1000, 0.06, 0)).verdict).toBe('fail');
    expect(verdictV1(stats(1000, 0.06, 1e-6)).verdict).toBe('pass');
  });
  it('[TUN-007] 999 games are insufficient data, never a pass (even with a big gain)', () => {
    const r = verdictV1(stats(999, 0.2, 0.1));
    expect(r.verdict).toBe('insufficient data');
    expect(r.reason).toMatch(/999/);
  });
  it('[TUN-007] 1000 games is enough', () => {
    expect(verdictV1(stats(1000, 0.2, 0.1)).verdict).toBe('pass');
  });
});

describe('V2: attacker vs pass', () => {
  it('[TUN-007] a drop of exactly 0.02 passes, just more fails', () => {
    expect(verdictV2(stats(500, -0.02)).verdict).toBe('pass');
    expect(verdictV2(stats(500, -0.0201)).verdict).toBe('fail');
  });
  it('[TUN-007] a gain or no change passes', () => {
    expect(verdictV2(stats(500, 0)).verdict).toBe('pass');
    expect(verdictV2(stats(500, 0.1)).verdict).toBe('pass');
  });
  it('[TUN-007] 499 games are insufficient data', () => {
    expect(verdictV2(stats(499, 0)).verdict).toBe('insufficient data');
  });
});

const row = (scenario: string, candWins: number, defWins = 20, games = 20): CanaryRow => ({ scenario, games, candWins, defWins });

describe('V3: canary scenarios', () => {
  it('[TUN-007] losing exactly 2 wins against the default passes, losing 3 fails', () => {
    expect(verdictV3([row('a', 18), row('b', 20)], ['a', 'b']).verdict).toBe('pass');
    const r = verdictV3([row('a', 17), row('b', 20)], ['a', 'b']);
    expect(r.verdict).toBe('fail');
    expect(r.reason).toMatch(/a/);
  });
  it('[TUN-007] the comparison is against the default on the same seeds, not against 20', () => {
    // the default itself won only 15; the candidate 13 is 2 fewer: fine, 12 is 3 fewer: not
    expect(verdictV3([row('a', 13, 15)], ['a']).verdict).toBe('pass');
    expect(verdictV3([row('a', 12, 15)], ['a']).verdict).toBe('fail');
  });
  it('[TUN-007] a candidate that wins more than the default passes', () => {
    expect(verdictV3([row('a', 20, 17)], ['a']).verdict).toBe('pass');
  });
  it('[TUN-007] a canary with fewer than 20 games, or without any, is insufficient data', () => {
    expect(verdictV3([row('a', 20, 20, 19)], ['a']).verdict).toBe('insufficient data');
    expect(verdictV3([row('a', 20)], ['a', 'b']).verdict).toBe('insufficient data');
  });
  it('[TUN-007] a failing canary outweighs one that lacks data', () => {
    expect(verdictV3([row('a', 10, 20), row('b', 20, 20, 10)], ['a', 'b']).verdict).toBe('fail');
  });
  it('[TUN-007] no canary scenarios at all is insufficient data', () => {
    expect(verdictV3([], []).verdict).toBe('insufficient data');
  });
});

const heldRows = (candWins: number, defWins: number): CanaryRow[] => HELD_OUT_SCENARIOS.map((scenario) => ({ scenario, games: 50, candWins, defWins }));

describe('V4: held-out scenarios', () => {
  it('[TUN-007] not worse than the default: equal passes, a hair below fails', () => {
    expect(verdictV4(stats(200, 0), heldRows(30, 30)).verdict).toBe('pass');
    expect(verdictV4(stats(200, 0.005), heldRows(31, 30)).verdict).toBe('pass');
    expect(verdictV4(stats(200, -0.005), heldRows(30, 31)).verdict).toBe('fail');
  });
  it('[TUN-007] 199 games are insufficient data', () => {
    expect(verdictV4(stats(199, 0.1), heldRows(30, 30)).verdict).toBe('insufficient data');
  });
  it('[TUN-007] a held-out scenario without games is insufficient data', () => {
    expect(verdictV4(stats(200, 0.1), heldRows(30, 30).slice(1)).verdict).toBe('insufficient data');
  });
});

const cmp = (cand: number, def: number) => ({ cand, def, measuredCand: 500, measuredDef: 500 });

describe('V5: the tuned bot as defender', () => {
  const ok = (over: Partial<{ winDiff: number; n: number; own: ReturnType<typeof cmp>; enemy: ReturnType<typeof cmp> }> = {}) =>
    verdictV5(stats(over.n ?? 500, over.winDiff ?? 0), over.own ?? cmp(10, 10), over.enemy ?? cmp(2, 2));
  it('[TUN-007] a win-rate loss of exactly 0.03 passes, just more fails', () => {
    expect(ok({ winDiff: -0.03 }).verdict).toBe('pass');
    expect(ok({ winDiff: -0.0301 }).verdict).toBe('fail');
  });
  it('[TUN-007] own casualty VP may grow by exactly 10%, not more', () => {
    expect(ok({ own: cmp(11, 10) }).verdict).toBe('pass');
    expect(ok({ own: cmp(11.01, 10) }).verdict).toBe('fail');
    expect(ok({ own: cmp(5, 10) }).verdict).toBe('pass');
  });
  it('[TUN-007] enemy broken units may fall by exactly 10%, not more', () => {
    expect(ok({ enemy: cmp(1.8, 2) }).verdict).toBe('pass');
    expect(ok({ enemy: cmp(1.79, 2) }).verdict).toBe('fail');
    expect(ok({ enemy: cmp(3, 2) }).verdict).toBe('pass');
  });
  it('[TUN-007] a default of 0 casualty VP allows no casualty VP, a default of 0 broken units allows anything', () => {
    expect(ok({ own: cmp(0, 0) }).verdict).toBe('pass');
    expect(ok({ own: cmp(0.1, 0) }).verdict).toBe('fail');
    expect(ok({ enemy: cmp(0, 0) }).verdict).toBe('pass');
  });
  it('[TUN-007] 499 games, or an arm without any measured game, are insufficient data', () => {
    expect(ok({ n: 499 }).verdict).toBe('insufficient data');
    expect(ok({ own: { cand: 0, def: 0, measuredCand: 0, measuredDef: 500 } }).verdict).toBe('insufficient data');
  });
  it('[TUN-007] each failing part is named in the reason', () => {
    const r = ok({ winDiff: -0.05, own: cmp(20, 10), enemy: cmp(1, 2) });
    expect(r.verdict).toBe('fail');
    expect(r.reason).toMatch(/win rate/);
    expect(r.reason).toMatch(/casualty VP/);
    expect(r.reason).toMatch(/broken/);
  });
});

describe('V6: attacker vs random', () => {
  it('[TUN-007] a drop of exactly 0.03 passes, just more fails', () => {
    expect(verdictV6(stats(500, -0.03), { swallowedErrors: 0, capped: 0 }).verdict).toBe('pass');
    expect(verdictV6(stats(500, -0.0301), { swallowedErrors: 0, capped: 0 }).verdict).toBe('fail');
  });
  it('[TUN-007] one swallowed error or one capped game fails', () => {
    expect(verdictV6(stats(500, 0), { swallowedErrors: 1, capped: 0 }).verdict).toBe('fail');
    expect(verdictV6(stats(500, 0), { swallowedErrors: 0, capped: 1 }).verdict).toBe('fail');
  });
  it('[TUN-007] 499 games are insufficient data, but an error still fails', () => {
    expect(verdictV6(stats(499, 0), { swallowedErrors: 0, capped: 0 }).verdict).toBe('insufficient data');
    expect(verdictV6(stats(499, 0), { swallowedErrors: 2, capped: 0 }).verdict).toBe('fail');
  });
});

describe('overall verdict', () => {
  it('[TUN-007] accepted only when all six pass', () => {
    expect(overallVerdict(['pass', 'pass', 'pass', 'pass', 'pass', 'pass'])).toBe('accepted');
  });
  it('[TUN-007] one fail rejects, even with insufficient data elsewhere', () => {
    expect(overallVerdict(['pass', 'pass', 'fail', 'pass', 'pass', 'pass'])).toBe('rejected');
    expect(overallVerdict(['pass', 'insufficient data', 'fail', 'pass', 'pass', 'pass'])).toBe('rejected');
  });
  it('[TUN-007] insufficient data without a fail is "insufficient data", not accepted', () => {
    expect(overallVerdict(['pass', 'insufficient data', 'pass', 'pass', 'pass', 'pass'])).toBe('insufficient data');
  });
});

// --- synthetic evidence: from per-game outcomes to the verdicts -------------------------------------------------------

describe('evaluateCandidate on synthetic results', () => {
  it('[TUN-007] Accept: a candidate that passes V1 to V6 is accepted', () => {
    const r = evaluateCandidate(evidence(), { seed: 'cand-1' });
    expect(r.v1.games).toBe(1000);
    expect(r.v1.gain).toBeCloseTo(0.06, 12);
    expect(r.v1.ciLo).toBeGreaterThan(0);
    expect(r.v3.rows.map((x) => x.games)).toEqual([20, 20, 20]);
    expect([r.v1, r.v2, r.v3, r.v4, r.v5, r.v6].map((v) => v.verdict)).toEqual(['pass', 'pass', 'pass', 'pass', 'pass', 'pass']);
    expect(r.verdict).toBe('accepted');
    expect(r.accepted).toBe(true);
  });

  it('[TUN-007] Reject on a canary: +0.06 on V1 but 4 of 20 wins lost on a canary scenario', () => {
    const r = evaluateCandidate(evidence({ v3: arm({ scenarios: CANARIES, seeds: 10, lose: { 'lma-2': 4 } }) }), { seed: 'cand-1' });
    expect(r.v1.verdict).toBe('pass');
    expect(r.v3.verdict).toBe('fail');
    expect(r.v3.rows.find((x) => x.scenario === 'lma-2')).toMatchObject({ candWins: 16, defWins: 20, verdict: 'fail' });
    expect(r.verdict).toBe('rejected');
    expect(r.accepted).toBe(false);
  });

  it('[TUN-007] losing exactly 2 of 20 on a canary is still accepted', () => {
    const r = evaluateCandidate(evidence({ v3: arm({ scenarios: CANARIES, seeds: 10, lose: { 'lma-2': 2 } }) }), { seed: 'cand-1' });
    expect(r.v3.verdict).toBe('pass');
    expect(r.accepted).toBe(true);
  });

  it('[TUN-007] too few games anywhere is "insufficient data", not accepted', () => {
    const r = evaluateCandidate(evidence({ v1: arm({ scenarios: RATED_SCENARIOS, seeds: 10, up: 40, down: 10 }) }), { seed: 'cand-1' });
    expect(r.v1.verdict).toBe('insufficient data');
    expect(r.verdict).toBe('insufficient data');
    expect(r.accepted).toBe(false);
  });

  it('[TUN-007] a gain of 0.05 whose paired interval reaches below 0 is rejected on V1 (noise)', () => {
    // 500 games only the candidate wins, 450 only the default: +0.05, but SE about 0.031, so the lower bound is about -0.01
    const noisy = evaluateCandidate(evidence({ v1: arm({ scenarios: RATED_SCENARIOS, seeds: 20, up: 500, down: 450 }) }), { seed: 'cand-1' });
    expect(noisy.v1.gain).toBeCloseTo(0.05, 12);
    expect(noisy.v1.ciLo).toBeLessThan(0);
    expect(noisy.v1.verdict).toBe('fail');
    expect(noisy.accepted).toBe(false);
  });

  it('[TUN-007] a failed or capped game counts as a non-win and stays in the denominator', () => {
    const e = evidence();
    e.v2.cand[0] = { ...e.v2.cand[0]!, win: false, failed: true };
    const r = evaluateCandidate(e, { seed: 'cand-1' });
    expect(r.v2.games).toBe(500);
  });

  it('[TUN-007] swallowed errors or capped games anywhere reject through V6', () => {
    expect(evaluateCandidate(evidence({ swallowedErrors: 1 }), { seed: 's' }).v6.verdict).toBe('fail');
    expect(evaluateCandidate(evidence({ cappedGames: 1 }), { seed: 's' }).accepted).toBe(false);
  });

  it('[TUN-007] a failed game of the DEFAULT withholds acceptance: "insufficient data (rerun the same --out)"', () => {
    const r = evaluateCandidate(evidence({ defaultFailed: 1 }), { seed: 'x' });
    expect(r.v1.verdict).toBe('pass');
    expect(r.verdict).toBe('insufficient data');
    expect(r.accepted).toBe(false);
    expect(r.completeness).toMatchObject({ complete: false, defaultFailed: 1, defaultCapped: 0, candidateFailed: 0 });
    expect(r.completeness.reason).toMatch(/rerun the same --out/);
  });

  it('[TUN-007] a capped game of the default, or a failed game of the candidate, also withholds acceptance', () => {
    expect(evaluateCandidate(evidence({ defaultCapped: 1 }), { seed: 'x' }).verdict).toBe('insufficient data');
    const r = evaluateCandidate(evidence({ candidateFailed: 2 }), { seed: 'x' });
    expect(r.verdict).toBe('insufficient data');
    expect(r.accepted).toBe(false);
    expect(r.completeness.candidateFailed).toBe(2);
  });

  it('[TUN-007] complete games leave the verdict alone, and a reject stays a reject', () => {
    expect(evaluateCandidate(evidence(), { seed: 'x' }).completeness).toMatchObject({ complete: true });
    const bad = evaluateCandidate(evidence({ defaultFailed: 3, v3: arm({ scenarios: CANARIES, seeds: 10, lose: { 'lma-2': 4 } }) }), { seed: 'x' });
    expect(bad.verdict).toBe('rejected');
  });

  it('[TUN-007] the bootstrap is seeded: the same seed gives the same intervals', () => {
    const a = evaluateCandidate(evidence(), { seed: 'x' });
    const b = evaluateCandidate(evidence(), { seed: 'x' });
    expect([a.v1.ciLo, a.v1.ciHi]).toEqual([b.v1.ciLo, b.v1.ciHi]);
  });

  it('[TUN-007] unmatched games between the candidate and the default are refused', () => {
    const e = evidence();
    e.v2.def.pop();
    expect(() => evaluateCandidate(e, { seed: 'x' })).toThrow(/unmatched|differ/);
  });

  it('[TUN-007] V5 reads the mean casualty VP and broken units of the measured games', () => {
    const e = evidence({ v5: arm({ scenarios: RATED_SCENARIOS, seeds: 10, up: 10, down: 10, measures: { cand: [12, 2], def: [10, 2] } }) });
    const r = evaluateCandidate(e, { seed: 'x' });
    expect(r.v5.verdict).toBe('fail');
    expect(r.v5.ownCvp).toMatchObject({ cand: 12, def: 10 });
  });
});
