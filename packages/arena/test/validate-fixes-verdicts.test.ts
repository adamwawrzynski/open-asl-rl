import { describe, expect, it } from 'vitest';
import { FIX_FLAGS, type FixFlag } from '../src/validate/fixes-plan';
import { FIX_THRESHOLDS, decideFixes, evaluateFixesCandidate, type FixesEvidence, type FixesVerdict } from '../src/validate/fixes-verdicts';
import { RATED_SCENARIOS } from '../src/validate/scenarios';
import { TRIO, fixArm, passingEvidence, tie, type Rule } from './fixtures/fixes-evidence';

const opts = { seed: 'fixv|test', resamples: 400 };
const evaluate = (over: Partial<FixesEvidence> = {}): FixesVerdict => evaluateFixesCandidate(passingEvidence(over), opts);

const f3Base: Rule = (s, i) => (s === 'lma-6' && i < 10 ? [false, true] : tie(s, i));
const trioGain: Rule = (s, i) => (TRIO.includes(s) && i < 8 ? [true, false] : tie(s, i));

/** `base` with the first `n` games of `scenario` replaced by `[cand, def]`. */
const override =
  (base: Rule, scenario: string, n: number, result: readonly [boolean, boolean]): Rule =>
  (s, i) =>
    s === scenario && i < n ? result : base(s, i);

describe('the pre-registered thresholds', () => {
  it('[FIX-008] are the numbers of the requirement', () => {
    expect(FIX_THRESHOLDS.f1.minGames).toBe(1000);
    expect([...FIX_THRESHOLDS.f1.trio]).toEqual(['sk-s31', 'lma-4', 'sk-s33']);
    expect(FIX_THRESHOLDS.f2).toMatchObject({ minGames: 1000, minLower: -0.02 });
    expect(FIX_THRESHOLDS.f3).toMatchObject({ minGames: 500, minLower: -0.02, scenario: 'lma-6' });
    expect(FIX_THRESHOLDS.f4).toMatchObject({ minGames: 500, maxDrop: 0.03 });
    expect(FIX_THRESHOLDS.f5).toMatchObject({ games: 40, maxLoss: 3 });
  });
});

describe('an accepted candidate', () => {
  it('[FIX-008] passes F1 to F5 and is accepted, with complete games', () => {
    const v = evaluate();
    expect([v.f1.verdict, v.f2.verdict, v.f3.verdict, v.f4.verdict, v.f5.verdict]).toEqual(['pass', 'pass', 'pass', 'pass', 'pass']);
    expect(v.verdict).toBe('accepted');
    expect(v.accepted).toBe(true);
    expect(v.completeness.complete).toBe(true);
    expect(v.f1.games).toBe(1000);
    expect(v.f2.games).toBe(1000);
    expect(v.f3.arms.map((a) => a.games)).toEqual([500, 500]);
    expect(v.f4.seats.map((a) => a.games)).toEqual([500, 500]);
  });
});

describe('F1: the attacker seat against pass', () => {
  it('[FIX-008] the pooled win rate lower than the default (no tolerance) fails, even when the trio gains', () => {
    // 40 games lost in sk-s7 and lma-2 against the +24 of the trio: pooled -0.016
    const rule = override(override(trioGain, 'sk-s7', 20, [false, true]), 'lma-2', 20, [false, true]);
    const v = evaluate({ f1: fixArm({ seeds: 20, rule }) });
    expect(v.f1.pooled.gain).toBeLessThan(0);
    expect(v.f1.verdict).toBe('fail');
    expect(v.f1.reason).toMatch(/pooled win rate/);
    expect(v.verdict).toBe('rejected');
  });

  it('[FIX-008] an equal pooled win rate is not lower: it passes the pooled part', () => {
    const rule = override(override(trioGain, 'lma-2', 20, [false, true]), 'sk-s7', 4, [false, true]); // -24 against the +24
    const v = evaluate({ f1: fixArm({ seeds: 20, rule }) });
    expect(v.f1.pooled.gain).toBeCloseTo(0, 12);
    expect(v.f1.reason).not.toMatch(/pooled win rate/);
    expect(v.f1.verdict).toBe('pass');
  });

  it('[FIX-008] the paired interval pooled over sk-s31, lma-4 and sk-s33 must lie above 0: no gain there fails and names the three', () => {
    const v = evaluate({ f1: fixArm({ seeds: 20, rule: tie }) });
    expect(v.f1.trio.games).toBe(120);
    expect(v.f1.trio.gain).toBe(0);
    expect(v.f1.verdict).toBe('fail');
    expect(v.f1.reason).toMatch(/sk-s31, lma-4, sk-s33/);
    expect(v.f1.reason).toMatch(/above 0/);
  });

  it('[FIX-008] one extra win of 120 in the three is not enough (the interval reaches 0), 24 are', () => {
    const one = evaluate({ f1: fixArm({ seeds: 20, rule: override(tie, 'sk-s31', 1, [true, false]) }) });
    expect(one.f1.trio.gain).toBeCloseTo(1 / 120, 12);
    expect(one.f1.trio.lo).toBeLessThanOrEqual(0);
    expect(one.f1.verdict).toBe('fail');
    const many = evaluate();
    expect(many.f1.trio.gain).toBeCloseTo(24 / 120, 12);
    expect(many.f1.trio.lo).toBeGreaterThan(0);
  });

  it('[FIX-008] the rows give the wins of the candidate and the default in each of the three scenarios', () => {
    const v = evaluate();
    expect(v.f1.trio.rows.map((r) => [r.scenario, r.games, r.candWins - r.defWins])).toEqual(TRIO.map((s) => [s, 40, 8]));
  });

  it('[FIX-008] fewer than 1000 games, or no game in one of the three scenarios, is insufficient data', () => {
    expect(evaluate({ f1: fixArm({ seeds: 10, rule: tie }) }).f1.verdict).toBe('insufficient data');
    // 24 scenarios x 42 games = 1008 games, but none in sk-s33
    const withoutOne = fixArm({ seeds: 21, rule: trioGain, scenarios: RATED_SCENARIOS.filter((s) => s !== 'sk-s33') });
    const v = evaluate({ f1: withoutOne });
    expect(v.f1.games).toBe(1008);
    expect(v.f1.verdict).toBe('insufficient data');
    expect(v.f1.reason).toContain('sk-s33');
  });
});

describe('F2: the attacker seat against the default H2 defender', () => {
  it('[FIX-008] a paired gain whose lower bound is above -0.02 passes, also with a small drop', () => {
    const v = evaluate({ f2: fixArm({ seeds: 20, rule: override(tie, 'sk-s7', 8, [false, true]) }) }); // 8 of 1000 lost
    expect(v.f2.gain).toBeCloseTo(-0.008, 12);
    expect(v.f2.ciLo).toBeGreaterThan(-0.02);
    expect(v.f2.verdict).toBe('pass');
  });

  it('[FIX-008] a lower bound at or below -0.02 fails', () => {
    const rule = override(override(tie, 'sk-s7', 40, [false, true]), 'lma-2', 8, [false, true]); // -0.048
    const v = evaluate({ f2: fixArm({ seeds: 20, rule }) });
    expect(v.f2.ciLo).toBeLessThanOrEqual(-0.02);
    expect(v.f2.verdict).toBe('fail');
    expect(v.f2.reason).toMatch(/-0\.02/);
    expect(v.verdict).toBe('rejected');
  });

  it('[FIX-008] fewer than 1000 games is insufficient data', () => {
    expect(evaluate({ f2: fixArm({ seeds: 10, rule: tie }) }).f2.verdict).toBe('insufficient data');
  });
});

describe('F3: the defender seat against the default H2 attacker and against R1', () => {
  it('[FIX-008] the attacker winning no more often against the candidate than against the default passes; lma-6 lower is named in the numbers', () => {
    const v = evaluate();
    expect(v.f3.arms.map((a) => a.opponent)).toEqual(['heuristic2', 'heuristic']);
    for (const a of v.f3.arms) expect(a.reduction).toBeGreaterThanOrEqual(0);
    expect(v.f3.lma6).toMatchObject({ games: 40, candAttackerWins: 10, defAttackerWins: 30 });
    expect(v.f3.verdict).toBe('pass');
  });

  it('[FIX-008] the attacker winning more often against the candidate (lower bound of the reduction not above -0.02) fails, in either arm', () => {
    const worse = override(override(f3Base, 'sk-s7', 20, [true, false]), 'lma-2', 20, [true, false]); // the attacker wins 40 more games against the candidate
    const h2 = evaluate({ f3h2: fixArm({ seeds: 10, rule: worse, defender: true }) });
    expect(h2.f3.arms[0]!.ciLo).toBeLessThanOrEqual(-0.02);
    expect(h2.f3.verdict).toBe('fail');
    expect(h2.f3.reason).toMatch(/heuristic2/);
    const r1 = evaluate({ f3r1: fixArm({ seeds: 10, rule: worse, defender: true }) });
    expect(r1.f3.verdict).toBe('fail');
    expect(r1.f3.reason).toMatch(/heuristic\b/);
  });

  it('[FIX-008] in lma-6 the attacker must win less often against the candidate: equal is a fail, more is a fail', () => {
    const equal = evaluate({ f3h2: fixArm({ seeds: 10, rule: tie, defender: true }), f3r1: fixArm({ seeds: 10, rule: tie, defender: true }) });
    expect(equal.f3.lma6.candAttackerWins).toBe(equal.f3.lma6.defAttackerWins);
    expect(equal.f3.verdict).toBe('fail');
    expect(equal.f3.reason).toMatch(/lma-6/);
    const more = evaluate({
      f3h2: fixArm({ seeds: 10, rule: override(tie, 'lma-6', 4, [true, false]), defender: true }),
      f3r1: fixArm({ seeds: 10, rule: override(tie, 'lma-6', 4, [true, false]), defender: true }),
    });
    expect(more.f3.lma6.candAttackerWins).toBeGreaterThan(more.f3.lma6.defAttackerWins);
    expect(more.f3.verdict).toBe('fail');
  });

  it('[FIX-008] fewer than 500 games in an arm is insufficient data', () => {
    expect(evaluate({ f3r1: fixArm({ seeds: 5, rule: tie, defender: true }) }).f3.verdict).toBe('insufficient data');
  });
});

describe('F4: against random on both seats', () => {
  /** The candidate loses `n` games of sk-s7 that the default wins, in an attacker-seat arm of 500 games: a drop of n / 500. */
  const drop = (n: number) => evaluate({ f4att: fixArm({ seeds: 10, rule: override(tie, 'sk-s7', n, [false, true]) }) }).f4.seats[0]!;

  it('[FIX-008] a drop of exactly 0.03 (15 of 500) passes, one game more fails', () => {
    expect(drop(15).games).toBe(500);
    expect(drop(15).drop).toBeCloseTo(0.03, 12);
    expect(drop(15).verdict).toBe('pass');
    expect(drop(16).drop).toBeCloseTo(0.032, 12);
    expect(drop(16).verdict).toBe('fail');
  });

  it('[FIX-008] each seat is judged on its own: a drop of 0.04 on the defender seat fails with the attacker seat equal', () => {
    const rule = override(override(tie, 'sk-s7', 20, [true, false]), 'lma-2', 20, [true, false]); // the attacker wins against the candidate: the candidate defender loses 40 games the default won
    const v = evaluate({ f4def: fixArm({ seeds: 10, rule, defender: true }) });
    expect(v.f4.seats[0]!.verdict).toBe('pass');
    expect(v.f4.seats[1]!.drop).toBeCloseTo(0.08, 12);
    expect(v.f4.seats[1]!.verdict).toBe('fail');
    expect(v.f4.verdict).toBe('fail');
    expect(v.verdict).toBe('rejected');
  });

  it('[FIX-008] a swallowed error fails F4 whatever the win rate', () => {
    const v = evaluate({ swallowedErrors: 1 });
    expect(v.f4.verdict).toBe('fail');
    expect(v.f4.reason).toMatch(/1 swallowed error/);
    expect(v.verdict).toBe('rejected');
  });

  it('[FIX-008] a capped game of the candidate fails F4', () => {
    const v = evaluate({ cappedGames: 1 });
    expect(v.f4.verdict).toBe('fail');
    expect(v.f4.reason).toMatch(/1 capped game/);
  });

  it('[FIX-008] fewer than 500 games on a seat is insufficient data', () => {
    expect(evaluate({ f4def: fixArm({ seeds: 5, rule: tie, defender: true }) }).f4.verdict).toBe('insufficient data');
  });
});

describe('F5: the canaries, per scenario', () => {
  const lose = (scenario: string, n: number): Rule => (s, i) => (TRIO.includes(s) && i < 8 ? [true, false] : s === scenario && i < n ? [false, true] : tie(s, i));

  it('[FIX-008] 3 wins fewer than the default of 40 in a scenario passes', () => {
    const v = evaluate({ f1: fixArm({ seeds: 20, rule: lose('lma-2', 3) }) });
    expect(v.f5.rows.find((r) => r.scenario === 'lma-2')).toMatchObject({ games: 40, loss: 3, verdict: 'pass' });
    expect(v.f5.verdict).toBe('pass');
    expect(v.verdict).toBe('accepted');
  });

  it('[FIX-008] 4 wins fewer of 40 in one scenario fails F5, names the scenario and rejects the candidate', () => {
    const v = evaluate({ f1: fixArm({ seeds: 20, rule: lose('lma-2', 4) }) });
    expect(v.f5.rows.find((r) => r.scenario === 'lma-2')).toMatchObject({ loss: 4, verdict: 'fail' });
    expect(v.f5.verdict).toBe('fail');
    expect(v.f5.reason).toContain('lma-2');
    expect(v.f5.reason).not.toContain('sk-s7');
    expect(v.f5.failedScenarios).toEqual(['lma-2']);
    expect(v.verdict).toBe('rejected');
    expect(v.accepted).toBe(false);
  });

  it('[FIX-008] has a row for each of the 25 rated scenarios; a scenario without 40 games is insufficient data', () => {
    expect(evaluate().f5.rows).toHaveLength(25);
    const rule: Rule = tie;
    const short = fixArm({ seeds: 20, rule });
    short.cand = short.cand.filter((g) => !(g.scenario === 'sk-s7' && g.seed === 'fixv-0'));
    short.def = short.def.filter((g) => !(g.scenario === 'sk-s7' && g.seed === 'fixv-0'));
    const v = evaluate({ f1: short });
    expect(v.f5.verdict).toBe('insufficient data');
    expect(v.f5.reason).toContain('sk-s7');
  });
});

describe('failed and capped games', () => {
  it('[FIX-008] a failed game of the candidate makes an otherwise accepted candidate "insufficient data (rerun the same --out)"', () => {
    const v = evaluate({ candidateFailed: 1 });
    expect(v.verdict).toBe('insufficient data');
    expect(v.accepted).toBe(false);
    expect(v.message).toBe('insufficient data (rerun the same --out)');
    expect(v.completeness.reason).toMatch(/rerun the same --out/);
  });

  it('[FIX-008] a failed game of the default is insufficient data, never accepted', () => {
    const v = evaluate({ defaultFailed: 1 });
    expect(v.verdict).toBe('insufficient data');
    expect(v.message).toBe('insufficient data (rerun the same --out)');
  });

  it('[FIX-008] a capped game of the default is insufficient data, never accepted', () => {
    const v = evaluate({ defaultCapped: 1 });
    expect(v.verdict).toBe('insufficient data');
    expect(v.message).toBe('insufficient data (rerun the same --out)');
    expect(v.completeness.defaultCapped).toBe(1);
  });

  it('[FIX-008] a capped game of the candidate itself is "rejected", not insufficient data', () => {
    const v = evaluate({ cappedGames: 1 });
    expect(v.verdict).toBe('rejected');
    expect(v.message).toBe('rejected');
    expect(v.accepted).toBe(false);
  });

  it('[FIX-008] a check that failed stays a reject when games are also missing (a missing baseline game only favours acceptance)', () => {
    const v = evaluate({ f2: fixArm({ seeds: 20, rule: (s, i) => (s === 'sk-s7' ? [false, true] : tie(s, i)) }), candidateFailed: 3 });
    expect(v.f2.verdict).toBe('fail');
    expect(v.verdict).toBe('rejected');
  });

  it('[FIX-008] fewer games than the requirement names are never a pass: the verdict is insufficient data', () => {
    const v = evaluate({ f2: fixArm({ seeds: 10, rule: tie }) });
    expect(v.verdict).toBe('insufficient data');
    expect(v.message).toBe('insufficient data (rerun the same --out)');
  });
});

describe('the pairing', () => {
  it('[FIX-008] a game that the default did not play (or a game listed twice) is refused rather than compared', () => {
    const ev = passingEvidence();
    ev.f2.def = ev.f2.def.slice(1);
    expect(() => evaluateFixesCandidate(ev, opts)).toThrow(/f2|F2/);
    const twice = passingEvidence();
    twice.f1.cand = [twice.f1.cand[0]!, ...twice.f1.cand.slice(0, -1)];
    expect(() => evaluateFixesCandidate(twice, opts)).toThrow(/twice|unmatched/);
  });

  it('[FIX-008] is reproducible: the same evidence and seed give the same intervals', () => {
    const a = evaluate();
    const b = evaluate();
    expect([a.f1.trio.lo, a.f2.ciLo]).toEqual([b.f1.trio.lo, b.f2.ciLo]);
  });
});

describe('the decision, with the flag-by-flag fallback', () => {
  const accepted = evaluate();
  const rejected = evaluate({ swallowedErrors: 1 });
  const insufficient = evaluate({ candidateFailed: 1 });
  const flags = (verdicts: Partial<Record<FixFlag, FixesVerdict>>): Record<FixFlag, FixesVerdict> =>
    Object.fromEntries(FIX_FLAGS.map((f) => [f, verdicts[f] ?? rejected])) as Record<FixFlag, FixesVerdict>;

  it('[FIX-008] an accepted full candidate is the result: all six flags, no fallback', () => {
    const d = decideFixes(accepted);
    expect(d).toMatchObject({ fallbackNeeded: false, outcome: 'accepted' });
    expect(d.acceptedFlags).toEqual([...FIX_FLAGS]);
    expect(d.summary).toMatch(/heuristic2-f1/);
  });

  it('[FIX-008] a rejected full candidate needs the flag-by-flag fallback, which is not decided yet', () => {
    const d = decideFixes(rejected);
    expect(d.fallbackNeeded).toBe(true);
    expect(d.outcome).toBe('fallback needed');
  });

  it('[FIX-008] an insufficient full candidate does NOT start the fallback: rerun the same --out', () => {
    const d = decideFixes(insufficient);
    expect(d.fallbackNeeded).toBe(false);
    expect(d.outcome).toBe('insufficient data');
    expect(d.summary).toBe('insufficient data (rerun the same --out)');
  });

  it('[FIX-008] the accepted subset is the flags that passed alone, in the order of the requirements', () => {
    const d = decideFixes(rejected, flags({ fixClearPosture: accepted, fixLosFp: accepted }));
    expect(d.fallbackNeeded).toBe(false);
    expect(d.outcome).toBe('accepted subset');
    expect(d.acceptedFlags).toEqual(['fixLosFp', 'fixClearPosture']);
    expect(d.summary).toMatch(/fixLosFp, fixClearPosture/);
    expect(d.summary).toMatch(/heuristic2-f1/);
  });

  it('[FIX-008] no flag accepted alone is "no accepted improvement"', () => {
    const d = decideFixes(rejected, flags({}));
    expect(d.outcome).toBe('no accepted improvement');
    expect(d.acceptedFlags).toEqual([]);
    expect(d.summary).toBe('no accepted improvement');
  });

  it('[FIX-008] a flag with insufficient data leaves the result open, even next to an accepted flag', () => {
    const d = decideFixes(rejected, flags({ fixLosFp: accepted, fixCcAttack: insufficient }));
    expect(d.outcome).toBe('insufficient data');
    expect(d.summary).toMatch(/rerun the same --out/);
    expect(d.summary).toContain('fixCcAttack');
    expect(d.acceptedFlags).toEqual(['fixLosFp']);
  });
});
